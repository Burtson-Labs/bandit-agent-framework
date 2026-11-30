/**
 * Local learned skills: `~/.bandit/skills/<name>/SKILL.md`, read-only.
 *
 * For offline and local-only users, and for skills copied in from
 * agentskills.io, Hermes Agent or Claude. The agent can search and read
 * them through the same `skills_search` / `skills_use` tools as cloud
 * skills; nothing here writes, runs scripts bundled beside a SKILL.md, or
 * follows links out of the folder.
 *
 * The filesystem is injected (`LocalSkillsFs`), so agent-core stays free of
 * `node:fs` and a browser host can supply its own (or none).
 */

import { parseSkillMd } from './skillMd';
import type { SkillDraft, SkillForUse, SkillSearchHit } from './types';

export interface LocalSkillsFs {
  /** Names of the entries (folders or files) directly under `dir`; [] when it does not exist. */
  listDir(dir: string): Promise<string[]>;
  /** File text, or null when it does not exist or cannot be read. */
  readFile(path: string): Promise<string | null>;
}

export interface LocalSkill extends SkillDraft {
  id: string;
  version?: number;
  path: string;
  body: string;
  extraBody: string;
  warnings: string[];
}

/** Largest SKILL.md read; anything longer is skipped (a skill is a page, not a book). */
export const LOCAL_SKILL_MAX_BYTES = 256 * 1024;
/** Most skills read from the folder. */
export const LOCAL_SKILL_MAX_COUNT = 500;

function join(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${name}`;
}

/** Read every `<dir>/<name>/SKILL.md` (and `<dir>/<name>.md`). Never throws. */
export async function loadLocalSkills(dir: string, fs: LocalSkillsFs): Promise<LocalSkill[]> {
  let entries: string[] = [];
  try {
    entries = await fs.listDir(dir);
  } catch {
    return [];
  }
  const out: LocalSkill[] = [];
  const seen = new Set<string>();
  for (const entry of entries.sort().slice(0, LOCAL_SKILL_MAX_COUNT)) {
    if (entry.startsWith('.') || entry.includes('/') || entry.includes('\\') || entry === '..') {continue;}
    const candidates = entry.toLowerCase().endsWith('.md') ? [join(dir, entry)] : [join(join(dir, entry), 'SKILL.md'), join(join(dir, entry), 'skill.md')];
    let text: string | null = null;
    let path = '';
    for (const c of candidates) {
      try {
        text = await fs.readFile(c);
      } catch {
        text = null;
      }
      if (text !== null) {
        path = c;
        break;
      }
    }
    if (text === null || text.length > LOCAL_SKILL_MAX_BYTES) {continue;}
    const parsed = parseSkillMd(text);
    const fallbackName = entry.replace(/\.md$/i, '');
    const name = parsed.draft.name || fallbackName;
    if (seen.has(name)) {continue;}
    seen.add(name);
    out.push({
      ...parsed.draft,
      name,
      id: `local:${name}`,
      version: parsed.version,
      path,
      body: parsed.body,
      extraBody: parsed.extraBody,
      warnings: parsed.warnings,
    });
  }
  return out;
}

function tokens(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
}

/** Simple keyword score over name, title, description, tags and goal. */
export function scoreLocalSkill(skill: LocalSkill, query: string): number {
  const q = tokens(query);
  if (q.length === 0) {return 0;}
  const weighted: Array<[string, number]> = [
    [skill.name.replace(/[-_.]/g, ' '), 3],
    [skill.title ?? '', 3],
    [(skill.tags ?? []).join(' '), 2],
    [skill.description ?? '', 2],
    [skill.goal ?? '', 1],
    [(skill.steps ?? []).join(' '), 0.5],
  ];
  let score = 0;
  for (const term of q) {
    for (const [field, w] of weighted) {
      if (tokens(field).some((t) => t === term || (term.length > 3 && t.startsWith(term)))) {score += w;}
    }
  }
  return score / q.length;
}

export function searchLocalSkills(skills: LocalSkill[], query: string, limit = 5): SkillSearchHit[] {
  return skills
    .map((s) => ({ s, score: scoreLocalSkill(s, query) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ s, score }) => ({
      id: s.id,
      name: s.name,
      title: s.title,
      description: s.description,
      version: s.version,
      score: Math.round(score * 100) / 100,
      origin: 'local' as const,
    }));
}

export function localSkillForUse(skill: LocalSkill): SkillForUse {
  const mapped = (skill.steps?.length ?? 0) > 0;
  return {
    id: skill.id,
    name: skill.name,
    title: skill.title,
    version: skill.version,
    goal: skill.goal,
    description: skill.description,
    inputs: skill.inputs,
    steps: skill.steps,
    tools: skill.tools,
    gotchas: skill.gotchas,
    verification: skill.verification,
    origin: 'local',
    // A SKILL.md whose sections did not map still has useful prose.
    body: mapped ? (skill.extraBody || undefined) : skill.body,
  };
}
