/**
 * SKILL.md: the portable form of a learned skill.
 *
 * The same file shape agentskills.io, Hermes Agent and Claude use: YAML
 * frontmatter with `name` and `description` (plus optional `version`,
 * `license`, `metadata`), then a markdown body. Bandit writes its body as
 * named sections (Goal, Inputs, Steps, Tools, Gotchas, Verification) and
 * reads the common synonyms other tools use (Procedure, Pitfalls, When to
 * Use, ...), so a skill moves between them without hand editing.
 *
 * Parsing never evaluates anything. The YAML reader here is deliberately
 * small (scalars, quoted strings, inline and block lists, nested maps,
 * `|`/`>` block scalars): enough for skill frontmatter, nothing that can
 * construct objects or follow references.
 */

import type { SkillDraft, SkillDto, SkillInput } from './types';
import { slugifySkillName } from './types';

export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };

// ── YAML-lite ───────────────────────────────────────────────────────────────

interface Line {
  indent: number;
  text: string;
}

function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

/** Strip a trailing ` # comment` that is not inside quotes. */
function stripComment(s: string): string {
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) {quote = null;}
      continue;
    }
    if (c === '"' || c === "'") {quote = c;}
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {return s.slice(0, i).trimEnd();}
  }
  return s;
}

function splitInlineList(inner: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (const c of inner) {
    if (quote) {
      cur += c;
      if (c === quote) {quote = null;}
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ',') {
      out.push(cur);
      cur = '';
    } else {cur += c;}
  }
  if (cur.trim()) {out.push(cur);}
  return out.map((v) => v.trim()).filter((v) => v.length > 0);
}

function scalar(raw: string): YamlValue {
  const s = stripComment(raw).trim();
  if (s === '' || s === '~' || s === 'null') {return null;}
  if (s.startsWith('[') && s.endsWith(']')) {
    return splitInlineList(s.slice(1, -1)).map((v) => scalar(v));
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj: { [key: string]: YamlValue } = {};
    for (const part of splitInlineList(s.slice(1, -1))) {
      const idx = part.indexOf(':');
      if (idx > 0) {obj[unquote(part.slice(0, idx))] = scalar(part.slice(idx + 1));}
    }
    return obj;
  }
  if (/^["']/.test(s)) {return unquote(s);}
  if (s === 'true') {return true;}
  if (s === 'false') {return false;}
  if (/^-?\d+(\.\d+)?$/.test(s)) {return Number(s);}
  return s;
}

function parseBlock(lines: Line[], start: number, indent: number): { value: YamlValue; next: number } {
  // A list block?
  if (start < lines.length && lines[start].indent === indent && /^-(\s|$)/.test(lines[start].text)) {
    const arr: YamlValue[] = [];
    let i = start;
    while (i < lines.length && lines[i].indent === indent && /^-(\s|$)/.test(lines[i].text)) {
      const rest = lines[i].text.replace(/^-\s?/, '');
      if (rest.trim() === '') {
        const child = parseBlock(lines, i + 1, lines[i + 1]?.indent ?? indent + 2);
        arr.push(child.value);
        i = child.next;
        continue;
      }
      const kv = /^([^:'"\s][^:]*):(\s|$)(.*)$/.exec(rest);
      if (kv) {
        // `- key: value` starts a map item; following keys sit at indent + 2.
        const itemIndent = indent + 2;
        const synthetic: Line[] = [{ indent: itemIndent, text: rest }];
        let j = i + 1;
        while (j < lines.length && lines[j].indent >= itemIndent) {
          synthetic.push(lines[j]);
          j++;
        }
        arr.push(parseBlock(synthetic, 0, itemIndent).value);
        i = j;
        continue;
      }
      arr.push(scalar(rest));
      i++;
    }
    return { value: arr, next: i };
  }
  // A map block.
  const obj: { [key: string]: YamlValue } = {};
  let i = start;
  while (i < lines.length && lines[i].indent >= indent) {
    if (lines[i].indent > indent) {
      i++;
      continue;
    }
    const m = /^("[^"]*"|'[^']*'|[^:]+):(\s|$)(.*)$/.exec(lines[i].text);
    if (!m) {
      i++;
      continue;
    }
    const key = unquote(m[1]);
    const rest = m[3] ?? '';
    const restTrim = stripComment(rest).trim();
    if (restTrim === '|' || restTrim === '>' || /^[|>][+-]?$/.test(restTrim)) {
      const folded = restTrim.startsWith('>');
      const collected: string[] = [];
      let j = i + 1;
      const blockIndent = lines[j]?.indent ?? indent + 2;
      while (j < lines.length && (lines[j].indent >= blockIndent && lines[j].indent > indent)) {
        collected.push(' '.repeat(lines[j].indent - blockIndent) + lines[j].text);
        j++;
      }
      obj[key] = folded ? collected.join(' ').replace(/\s+/g, ' ').trim() : collected.join('\n');
      i = j;
      continue;
    }
    if (restTrim === '') {
      const nextLine = lines[i + 1];
      if (nextLine && (nextLine.indent > indent || (nextLine.indent === indent && /^-(\s|$)/.test(nextLine.text)))) {
        const child = parseBlock(lines, i + 1, nextLine.indent);
        obj[key] = child.value;
        i = child.next;
        continue;
      }
      obj[key] = null;
      i++;
      continue;
    }
    obj[key] = scalar(rest);
    i++;
  }
  return { value: obj, next: i };
}

/** Parse a YAML frontmatter block (the text between the `---` fences). */
export function parseYamlLite(block: string): { [key: string]: YamlValue } {
  const lines: Line[] = [];
  for (const raw of block.replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) {continue;}
    const expanded = raw.replace(/\t/g, '  ');
    const indent = expanded.length - expanded.trimStart().length;
    lines.push({ indent, text: expanded.trim() });
  }
  if (lines.length === 0) {return {};}
  const parsed = parseBlock(lines, 0, lines[0].indent).value;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function yamlString(value: string): string {
  if (value === '') {return '""';}
  if (/^[A-Za-z0-9][A-Za-z0-9 ._/()-]*$/.test(value) && !/^(true|false|null|~|-?\d+(\.\d+)?)$/.test(value) && !value.endsWith(' ')) {
    return value;
  }
  return JSON.stringify(value);
}

function yamlList(values: string[]): string {
  return `[${values.map((v) => yamlString(v)).join(', ')}]`;
}

// ── Markdown sections ───────────────────────────────────────────────────────

type SectionKey = 'goal' | 'inputs' | 'steps' | 'tools' | 'gotchas' | 'verification' | 'tags';

const SECTION_ALIASES: Array<[SectionKey, RegExp]> = [
  ['goal', /^(goal|purpose|objective|overview|summary|when to use( it| this)?|use when)$/i],
  ['inputs', /^(inputs?|parameters|arguments|args|prerequisites|you need)$/i],
  ['steps', /^(steps|procedure|instructions|how to( do it)?|workflow|process|method|playbook)$/i],
  ['tools', /^(tools( used)?|required tools|allowed tools)$/i],
  ['gotchas', /^(gotchas|pitfalls|caveats|warnings|watch out|common mistakes|known issues|notes)$/i],
  ['verification', /^(verification|verify|checks?|validation|done when|success criteria|how to verify)$/i],
  ['tags', /^(tags|keywords)$/i],
];

function sectionKey(heading: string): SectionKey | null {
  const h = heading.replace(/[*_`:]/g, '').trim();
  for (const [key, re] of SECTION_ALIASES) {if (re.test(h)) {return key;}}
  return null;
}

/** List items from a section body: `- x`, `* x`, `1. x`, `1) x`; continuation lines join the item. */
export function parseListItems(body: string): string[] {
  const items: string[] = [];
  let current: string | null = null;
  let sawMarker = false;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const m = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (m) {
      if (current !== null) {items.push(current.trim());}
      current = m[1];
      sawMarker = true;
      continue;
    }
    if (!line.trim()) {continue;}
    if (current !== null && /^\s+/.test(line)) {
      current += `\n${line.trim()}`;
      continue;
    }
    if (current !== null) {
      items.push(current.trim());
      current = null;
    }
    if (!sawMarker) {items.push(line.trim());}
    else {items.push(line.trim());}
  }
  if (current !== null) {items.push(current.trim());}
  return items.filter((s) => s.length > 0);
}

function parseInput(item: string): SkillInput {
  // `name` (required): description   |   name (optional) - description   |   name: description
  const m = /^`?([A-Za-z0-9_.-]+)`?\s*(\((required|optional)\))?\s*[:—-]?\s*(.*)$/s.exec(item);
  if (!m) {return { name: slugifySkillName(item).slice(0, 40), description: item, required: false };}
  return {
    name: m[1],
    description: m[4]?.trim() || undefined,
    required: m[3] ? m[3].toLowerCase() === 'required' : undefined,
  };
}

function stripCode(s: string): string {
  return s.replace(/^`+|`+$/g, '').trim();
}

export interface ParsedSkillMd {
  draft: SkillDraft;
  /** `version` from the frontmatter, when it is a positive integer. */
  version?: number;
  /** The full frontmatter, for callers that want license/metadata. */
  frontmatter: { [key: string]: YamlValue };
  /** Body text under headings that did not map to a field. */
  extraBody: string;
  /** The whole markdown body. */
  body: string;
  /** Problems a user should see (missing name, no steps, ...). */
  warnings: string[];
}

function asStringList(v: YamlValue | undefined): string[] {
  if (Array.isArray(v)) {return v.map((x) => String(x ?? '').trim()).filter(Boolean);}
  if (typeof v === 'string') {return v.split(',').map((x) => x.trim()).filter(Boolean);}
  return [];
}

function asObject(v: YamlValue | undefined): { [key: string]: YamlValue } {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/** Parse a SKILL.md document into a draft. Never throws on malformed input. */
export function parseSkillMd(source: string): ParsedSkillMd {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const warnings: string[] = [];
  let frontmatter: { [key: string]: YamlValue } = {};
  let body = text;
  const fm = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(text);
  if (fm) {
    try {
      frontmatter = parseYamlLite(fm[1]);
    } catch {
      warnings.push('The frontmatter could not be read; using the body only.');
    }
    body = fm[2];
  } else {
    warnings.push('No YAML frontmatter (--- name/description ---) found.');
  }

  const metadata = asObject(frontmatter.metadata);
  const bandit = asObject(metadata.bandit);
  const hermes = asObject(metadata.hermes);

  // Split the body into sections by ## / # headings.
  const sections = new Map<SectionKey, string>();
  const extras: string[] = [];
  let title: string | undefined = typeof bandit.title === 'string' ? bandit.title : undefined;
  let preamble = '';
  let currentKey: SectionKey | null | 'preamble' = 'preamble';
  let currentHeading = '';
  let buffer: string[] = [];
  const flush = () => {
    const content = buffer.join('\n').trim();
    if (currentKey === 'preamble') {preamble = content;}
    else if (currentKey) {sections.set(currentKey, [sections.get(currentKey), content].filter(Boolean).join('\n'));}
    else if (content || currentHeading) {extras.push(`## ${currentHeading}\n\n${content}`.trim());}
    buffer = [];
  };
  for (const line of body.split('\n')) {
    const h = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      const key = sectionKey(h[2]);
      if (level === 1 && !key) {
        flush();
        if (!title) {title = h[2].trim();}
        currentKey = 'preamble';
        currentHeading = '';
        continue;
      }
      flush();
      currentKey = key;
      currentHeading = h[2].trim();
      continue;
    }
    buffer.push(line);
  }
  flush();

  const rawName = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
  const name = rawName ? slugifySkillName(rawName) : title ? slugifySkillName(title) : '';
  if (!rawName) {warnings.push('Frontmatter has no "name"; one was derived from the title.');}
  else if (name !== rawName) {warnings.push(`Name "${rawName}" was normalised to "${name}".`);}
  const description =
    (typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '') ||
    (sections.get('goal') ?? preamble).trim().split('\n')[0]?.slice(0, 1024) ||
    undefined;
  if (!description) {warnings.push('Frontmatter has no "description" (say when to use the skill).');}

  const goal = sections.get('goal') ?? (preamble || undefined);
  const steps = sections.has('steps') ? parseListItems(sections.get('steps')!) : [];
  if (steps.length === 0) {warnings.push('No Steps/Procedure section found.');}
  const inputs = sections.has('inputs') ? parseListItems(sections.get('inputs')!).map(parseInput) : [];
  const tools = [
    ...new Set([
      ...(sections.has('tools') ? parseListItems(sections.get('tools')!).map((t) => stripCode(t.split(/[\s:—-]/)[0] ?? t)) : []),
      ...asStringList(bandit.tools),
      ...asStringList(frontmatter['allowed-tools']),
    ].filter(Boolean)),
  ];
  const gotchas = sections.has('gotchas') ? parseListItems(sections.get('gotchas')!) : [];
  const verification = sections.has('verification') ? parseListItems(sections.get('verification')!) : [];
  const tags = [
    ...new Set([
      ...asStringList(bandit.tags),
      ...asStringList(hermes.tags),
      ...asStringList(hermes.category),
      ...asStringList(frontmatter.tags),
      ...(sections.has('tags') ? parseListItems(sections.get('tags')!).flatMap((t) => t.split(',')) : []),
    ].map((t) => t.trim().toLowerCase()).filter(Boolean)),
  ];

  const versionRaw = frontmatter.version ?? bandit.version;
  const version = typeof versionRaw === 'number' && Number.isInteger(versionRaw) && versionRaw > 0
    ? versionRaw
    : typeof versionRaw === 'string' && /^\d+/.test(versionRaw)
      ? Number.parseInt(versionRaw, 10) || undefined
      : undefined;

  const draft: SkillDraft = {
    name,
    title: title ?? (rawName || undefined),
    description,
    goal: goal?.trim() || undefined,
    inputs,
    steps,
    tools,
    gotchas,
    verification,
    tags,
  };
  return { draft, version, frontmatter, extraBody: extras.join('\n\n'), body: body.trim(), warnings };
}

function bullet(items: string[] | undefined): string {
  return (items ?? []).map((s) => `- ${s.replace(/\n/g, '\n  ')}`).join('\n');
}

/** Write a skill as SKILL.md (agentskills.io / Hermes / Claude compatible). */
export function serializeSkillMd(skill: SkillDraft & Partial<Pick<SkillDto, 'id' | 'version' | 'scope' | 'source'>>): string {
  const fm: string[] = ['---', `name: ${yamlString(skill.name)}`];
  fm.push(`description: ${yamlString((skill.description ?? '').replace(/\s*\n\s*/g, ' ').trim())}`);
  if (skill.version) {fm.push(`version: ${skill.version}.0.0`);}
  const meta: string[] = [];
  if (skill.title) {meta.push(`    title: ${yamlString(skill.title)}`);}
  if (skill.id) {meta.push(`    id: ${yamlString(skill.id)}`);}
  if (skill.scope) {meta.push(`    scope: ${skill.scope}`);}
  if (skill.source) {meta.push(`    source: ${skill.source}`);}
  if (skill.tags?.length) {meta.push(`    tags: ${yamlList(skill.tags)}`);}
  if (skill.tools?.length) {meta.push(`    tools: ${yamlList(skill.tools)}`);}
  if (meta.length || skill.tags?.length) {
    fm.push('metadata:');
    if (meta.length) {fm.push('  bandit:', ...meta);}
    if (skill.tags?.length) {fm.push('  hermes:', `    tags: ${yamlList(skill.tags)}`);}
  }
  fm.push('---', '');

  const out: string[] = [...fm, `# ${skill.title || skill.name}`, ''];
  if (skill.goal) {out.push('## Goal', '', skill.goal.trim(), '');}
  if (skill.inputs?.length) {
    out.push('## Inputs', '');
    for (const input of skill.inputs) {
      const req = input.required === true ? ' (required)' : input.required === false ? ' (optional)' : '';
      out.push(`- \`${input.name}\`${req}${input.description ? `: ${input.description}` : ''}`);
    }
    out.push('');
  }
  out.push('## Steps', '');
  (skill.steps ?? []).forEach((s, i) => out.push(`${i + 1}. ${s.replace(/\n/g, '\n   ')}`));
  out.push('');
  if (skill.tools?.length) {out.push('## Tools', '', bullet(skill.tools.map((t) => `\`${t}\``)), '');}
  if (skill.gotchas?.length) {out.push('## Gotchas', '', bullet(skill.gotchas), '');}
  if (skill.verification?.length) {out.push('## Verification', '', bullet(skill.verification), '');}
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
