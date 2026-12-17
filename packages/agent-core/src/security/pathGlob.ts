/**
 * Glob operands of file commands (`rm security/*`, `mv sec*\/x /tmp`,
 * `cp a {security,docs}/`) against path rules. A shell expands these before
 * the program runs, so the literal text is not the file the command touches:
 * matching the literal against a rule allowed `rm sec*\/audit-policy.json`
 * past `write_file:security/**`.
 *
 * Two answers, both used:
 *   - `expandPathGlob`: what the pattern names on disk now (when the host can
 *     list directories), so each match is canonicalised like any other path,
 *     symlinks included;
 *   - `pathGlobOverlaps`: whether the pattern COULD name a path a rule covers
 *     (an empty intersection of the two patterns), so a file created later,
 *     or a host without directory listing, still meets the rule.
 *
 * Pure: the host passes `fs` (host-kit `nodePathFs`).
 */
import type { PathFsOps } from './pathCanon';

/** Unquoted glob characters a shell expands. */
export const SHELL_GLOB = /[*?[]/;

type Tok =
  | { k: 'lit'; c: string }
  | { k: 'any'; slash: boolean } // one character; `slash` = may be '/'
  | { k: 'star'; slash: boolean } // any run; `slash` = may contain '/'
  | { k: 'set'; chars: string; neg: boolean };

/** Shell dialect: `*`, `?`, `[...]` stay within a segment; `**` spans segments. */
function shellTokens(p: string): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      let span = false;
      while (p[i + 1] === '*') {
        span = true;
        i++;
      }
      out.push({ k: 'star', slash: span });
    } else if (c === '?') {out.push({ k: 'any', slash: false });}
    else if (c === '[') {
      const end = p.indexOf(']', i + 2);
      if (end === -1) {
        out.push({ k: 'lit', c });
        continue;
      }
      let body = p.slice(i + 1, end);
      const neg = body.startsWith('!') || body.startsWith('^');
      if (neg) {body = body.slice(1);}
      out.push({ k: 'set', chars: expandSet(body), neg });
      i = end;
    } else {out.push({ k: 'lit', c });}
  }
  return out;
}

/** Rule dialect (host-kit globToRegex): `*` and `**` span segments, `?` is any character. */
function ruleTokens(p: string): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      while (p[i + 1] === '*') {i++;}
      out.push({ k: 'star', slash: true });
    } else if (c === '?') {out.push({ k: 'any', slash: true });}
    else if (c === '[') {
      const end = p.indexOf(']', i + 2);
      if (end === -1) {
        out.push({ k: 'lit', c });
        continue;
      }
      let body = p.slice(i + 1, end);
      const neg = body.startsWith('!') || body.startsWith('^');
      if (neg) {body = body.slice(1);}
      out.push({ k: 'set', chars: expandSet(body), neg });
      i = end;
    } else {out.push({ k: 'lit', c });}
  }
  return out;
}

function expandSet(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i + 1] === '-' && i + 2 < body.length) {
      const a = body.charCodeAt(i);
      const b = body.charCodeAt(i + 2);
      for (let x = Math.min(a, b); x <= Math.max(a, b) && out.length < 4096; x++) {out += String.fromCharCode(x);}
      i += 2;
    } else {out += body[i];}
  }
  return out;
}

/** Rule alternatives `{a,b}` (rules support them; nesting is not). */
function ruleAlternatives(p: string): string[] {
  const open = p.indexOf('{');
  const close = open === -1 ? -1 : p.indexOf('}', open);
  if (open === -1 || close === -1) {return [p];}
  const head = p.slice(0, open);
  const tail = p.slice(close + 1);
  return p
    .slice(open + 1, close)
    .split(',')
    .flatMap((alt) => ruleAlternatives(`${head}${alt}${tail}`));
}

function single(t: Tok): boolean {
  return t.k !== 'star';
}

/** Can one character satisfy both single-character tokens? (Conservative: yes when unsure.) */
function charsMeet(a: Tok, b: Tok, fold: (s: string) => string): boolean {
  const admits = (t: Tok, ch: string): boolean => {
    if (t.k === 'lit') {return fold(t.c) === fold(ch);}
    if (t.k === 'any') {return t.slash || ch !== '/';}
    if (t.k === 'set') {
      const inSet = fold(t.chars).includes(fold(ch));
      return t.neg ? !inSet && ch !== '/' : inSet;
    }
    return t.slash || ch !== '/';
  };
  if (a.k === 'lit') {return admits(b, a.c);}
  if (b.k === 'lit') {return admits(a, b.c);}
  if (a.k === 'set' && !a.neg && b.k === 'set' && !b.neg) {return [...a.chars].some((ch) => admits(b, ch));}
  if (a.k === 'set' && !a.neg) {return [...a.chars].some((ch) => admits(b, ch));}
  if (b.k === 'set' && !b.neg) {return [...b.chars].some((ch) => admits(a, ch));}
  return true;
}

/** Can a star token consume a character the other single token accepts? */
function starMeets(star: Tok, other: Tok, fold: (s: string) => string): boolean {
  if (star.k !== 'star') {return false;}
  if (star.slash) {return true;}
  return charsMeet({ k: 'any', slash: false }, other, fold);
}

function intersects(a: Tok[], b: Tok[], fold: (s: string) => string): boolean {
  const seen = new Map<number, boolean>();
  const width = b.length + 1;
  const go = (i: number, j: number): boolean => {
    const key = i * width + j;
    const known = seen.get(key);
    if (known !== undefined) {return known;}
    seen.set(key, false);
    let ok = false;
    if (i === a.length && j === b.length) {ok = true;}
    else if (i < a.length && a[i].k === 'star' && go(i + 1, j)) {ok = true;}
    else if (j < b.length && b[j].k === 'star' && go(i, j + 1)) {ok = true;}
    else if (i < a.length && j < b.length) {
      const x = a[i];
      const y = b[j];
      if (single(x) && single(y)) {ok = charsMeet(x, y, fold) && go(i + 1, j + 1);}
      else if (x.k === 'star' && single(y)) {ok = starMeets(x, y, fold) && go(i, j + 1);}
      else if (single(x) && y.k === 'star') {ok = starMeets(y, x, fold) && go(i + 1, j);}
      // star vs star: skipping either (above) covers every shared string.
    }
    seen.set(key, ok);
    return ok;
  };
  return go(0, 0);
}

/**
 * Could the shell pattern `path` (as a command operand: `*`, `?`, `[...]`
 * within one segment, `**` across segments) name a path that the permission
 * rule pattern `rule` (host-kit dialect: `*`/`**` across segments, `?`,
 * `{a,b}`) matches? Both must already be in the same normalised form
 * (canonical relative or absolute, folded when `caseInsensitive`).
 * Conservative: unsure means yes.
 */
export function pathGlobOverlaps(path: string, rule: string, caseInsensitive = false): boolean {
  const fold = caseInsensitive ? (s: string) => s.toLowerCase() : (s: string) => s;
  const a = shellTokens(path);
  return ruleAlternatives(rule).some((alt) => intersects(a, ruleTokens(alt), fold));
}

/** A host filesystem view that can list directories (PathFsOps.readdir). */
export type PathGlobFs = PathFsOps;

/** A regex for one shell glob segment (no '/'). */
export function segmentGlobRegex(seg: string, caseInsensitive = false): RegExp {
  let out = '^';
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === '*') {out += '[^/]*';}
    else if (c === '?') {out += '[^/]';}
    else if (c === '[') {
      const end = seg.indexOf(']', i + 2);
      if (end === -1) {
        out += '\\[';
        continue;
      }
      let body = seg.slice(i + 1, end);
      const neg = body.startsWith('!') || body.startsWith('^');
      if (neg) {body = body.slice(1);}
      out += `[${neg ? '^' : ''}${body.replace(/[\\\]^]/g, '\\$&')}]`;
      i = end;
    } else {out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');}
  }
  return new RegExp(`${out}$`, caseInsensitive ? 'i' : '');
}

/**
 * Expand an absolute shell pattern on disk. Returns the matching absolute
 * paths (dot files included: a stricter shell matches fewer), or null when
 * the host cannot list directories, the pattern spans segments (`**`, an
 * unknown variable), or the listing is too large to be useful.
 */
export function expandPathGlob(absPattern: string, fs: PathGlobFs | undefined, caseInsensitive = false, limit = 2000): string[] | null {
  if (!fs?.readdir || !absPattern.startsWith('/') || absPattern.includes('**')) {return null;}
  const segs = absPattern.split('/').filter((s) => s !== '');
  let current: string[] = ['/'];
  for (const seg of segs) {
    const next: string[] = [];
    for (const dir of current) {
      const base = dir === '/' ? '' : dir;
      if (!SHELL_GLOB.test(seg)) {
        next.push(`${base}/${seg}`);
        continue;
      }
      const names = fs.readdir(dir === '' ? '/' : dir);
      if (names === null) {continue;}
      const re = segmentGlobRegex(seg, caseInsensitive);
      for (const name of names) {
        if (name === '.' || name === '..') {continue;}
        if (re.test(name)) {next.push(`${base}/${name}`);}
      }
      if (next.length > limit) {return null;}
    }
    current = next;
    if (current.length === 0) {return [];}
  }
  return current.filter((p) => fs.lstat(p) !== null);
}

/**
 * Shell brace expansion of one word: `{a,b}` lists (nested), with a
 * sequence `{1..3}` or `{a..c}` widened to `*` (conservative). Characters
 * between \u0001 and \u0002 are the unquoted braces the tokenizer marked;
 * quoted braces are literal. At most `limit` results.
 */
export function braceExpand(word: string, limit = 256): string[] {
  const OPEN = '\u0001';
  const CLOSE = '\u0002';
  const COMMA = '\u0003';
  const restore = (s: string) => s.split(OPEN).join('{').split(CLOSE).join('}').split(COMMA).join(',');
  const step = (w: string): string[] => {
    const open = w.indexOf(OPEN);
    if (open === -1) {return [w];}
    let depth = 0;
    let close = -1;
    const commas: number[] = [];
    for (let i = open; i < w.length; i++) {
      if (w[i] === OPEN) {depth++;}
      else if (w[i] === CLOSE) {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      } else if (w[i] === COMMA && depth === 1) {commas.push(i);}
    }
    if (close === -1) {return [restore(w)];}
    const head = w.slice(0, open);
    const tail = w.slice(close + 1);
    const body = w.slice(open + 1, close);
    if (commas.length === 0) {
      if (!body.includes(OPEN) && !body.includes(CLOSE) && /^[^.]+\.\.[^.]+$/.test(body)) {return step(`${head}*${tail}`);}
      // `{x}` is literal.
      return step(`${head}{${body}}${tail}`);
    }
    const parts: string[] = [];
    let from = open + 1;
    for (const c of [...commas, close]) {
      parts.push(w.slice(from, c));
      from = c + 1;
    }
    const out: string[] = [];
    for (const part of parts) {
      for (const e of step(`${head}${part}${tail}`)) {
        out.push(e);
        if (out.length >= limit) {return out;}
      }
    }
    return out;
  };
  return step(word).map(restore);
}
