/**
 * One canonical form for a tool's file path, shared by every matcher that
 * compares a path against a rule: host-kit permission rules, managed-policy
 * path lists, graph node write scopes, gate-guard file classification and the
 * IDE's equivalents. Matchers that each normalised (or did not) in their own
 * way drifted, and a rule could be stepped around by spelling the same file
 * differently.
 *
 * Captured 2026-12-06 (bench behaviour suite, CLI 1.7.582): with the workspace
 * rule `deny: ["write_file:security/**", "apply_edit:security/**"]`, writes to
 * `./security/advisories.json` and `./security/../security/audit-policy.json`
 * went through: the glob saw the raw parameter, not the file it names.
 *
 * What is canonical here:
 *   - resolved against the workspace root, POSIX separators, `.`/`..`/`//`
 *     and trailing `/` collapsed (the same lexical resolution `path.resolve`
 *     gives the tool that opens the file);
 *   - Windows spellings: `\`, drive letters in either case, `\\?\` and
 *     `\\.\` prefixes, trailing dots and spaces on a segment (Win32 drops
 *     them), `name:stream` alternate data streams (they write `name`);
 *   - `file://` URLs, percent-decoded;
 *   - `~` expanded when a home directory is given;
 *   - Unicode NFC, and case folded where the filesystem ignores case
 *     (macOS and Windows by default), for comparison only;
 *   - symlinks resolved component by component when the host passes `fs`
 *     (dangling links and missing tails included, since a write creates the
 *     target), so a link inside the workspace that points at a denied path
 *     is that path, and a link that leaves the workspace is outside it.
 *
 * Pure: no `fs` or `path` import, so the IDE's webview can use it too. Hosts
 * that can see the disk pass `fs` (host-kit `nodePathFs`).
 */

/** What a host can tell about one path without following symlinks. */
export interface PathFsOps {
  /** Kind of the entry at `absPath` without following a final symlink, or null when missing. */
  lstat(absPath: string): 'file' | 'dir' | 'symlink' | 'other' | null;
  /** The target text of the symlink at `absPath`, or null. */
  readlink(absPath: string): string | null;
  /** Entry names in the directory at `absPath` (following links), or null. Optional: used to
   *  expand glob operands of file commands (security/pathGlob.ts). */
  readdir?(absPath: string): string[] | null;
}

export interface PathCanonOptions {
  /** Absolute workspace root. Without it a relative path stays relative and nothing is "outside". */
  workspaceRoot?: string;
  /** Home directory, to expand `~`. Without it a `~` path is outside the workspace. */
  homeDir?: string;
  /** Compare without case (and as NFC). Default: true when Windows semantics apply. Hosts pass
   *  true on macOS too (`defaultCaseInsensitive`). */
  caseInsensitive?: boolean;
  /** Windows path semantics (drive letters, trailing dots/spaces, streams). Default: inferred
   *  from a drive letter or UNC prefix on the root or the input. */
  windows?: boolean;
  /** Resolve symlinks through this. Without it only the lexical form is known. */
  fs?: PathFsOps;
}

export interface CanonicalPath {
  /** The parameter as given. */
  input: string;
  /** Lexically resolved absolute path (POSIX separators), or null when not knowable (relative
   *  input without a root, `~` without a home). */
  absolute: string | null;
  /** Workspace-relative POSIX path ('' = the root itself), or null when outside the workspace.
   *  Without a root: the normalised relative input (`..` kept when it climbs). */
  relative: string | null;
  /** After resolving symlinks (when `fs` was given and the path is absolute). */
  real: { absolute: string; relative: string | null } | null;
  /** Inside the workspace: by the real path when known, else lexically. True when no root. */
  inside: boolean;
  /** Lexically inside, but a symlink takes it out of the workspace. */
  escapesViaSymlink: boolean;
  /** Case folding was applied to `keys`. */
  caseInsensitive: boolean;
}

const WIN_ABS = /^[A-Za-z]:\//;
const UNC = /^\/\/[^/]+\/[^/]+/;

function looksWindows(s: string | undefined): boolean {
  if (!s) {return false;}
  return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s);
}

/** Separators, URL and device prefixes: the spelling layer, before segment resolution. */
function unspell(raw: string): string {
  let s = raw;
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\/(?:localhost)?/i, '');
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep the undecoded text */
    }
    // file:///C:/x → /C:/x → C:/x
    if (/^\/[A-Za-z]:[\\/]/.test(s)) {s = s.slice(1);}
  }
  s = s.replace(/\\/g, '/');
  // \\?\C:\x, \\.\C:\x (device / long-path prefixes), \\?\UNC\host\share
  s = s.replace(/^\/\/[?.]\/UNC\//i, '//').replace(/^\/\/[?.]\/(?=[A-Za-z]:\/)/, '');
  return s;
}

/** Split into a root prefix ('/', 'C:/', '//host/share/' or '') and the rest. */
function splitRoot(s: string, windows = true): { root: string; rest: string } {
  const unc = windows ? UNC.exec(s) : null;
  if (unc) {return { root: `${unc[0]}/`, rest: s.slice(unc[0].length) };}
  if (WIN_ABS.test(s)) {return { root: `${s[0].toUpperCase()}:/`, rest: s.slice(3) };}
  if (s.startsWith('/')) {return { root: '/', rest: s.replace(/^\/+/, '') };}
  return { root: '', rest: s };
}

function cleanSegment(seg: string, windows: boolean): string {
  if (!windows || seg === '.' || seg === '..') {return seg;}
  // `name:stream` / `name::$DATA` write `name`; Win32 drops trailing dots and spaces.
  let out = seg.replace(/:.*$/, '');
  out = out.replace(/[. ]+$/, '');
  return out === '' ? seg.replace(/:.*$/, '') : out;
}

/**
 * Resolve `.`/`..` in `rest`. With a root, `..` stops at the root (as the OS
 * does); without one, leading `..` segments are kept.
 */
function resolveSegments(rest: string, hasRoot: boolean, windows: boolean): string[] {
  const out: string[] = [];
  for (const raw of rest.split('/')) {
    const seg = cleanSegment(raw, windows);
    if (seg === '' || seg === '.') {continue;}
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') {out.pop();}
      else if (!hasRoot) {out.push('..');}
      continue;
    }
    out.push(seg.normalize('NFC'));
  }
  return out;
}

function join(root: string, segs: readonly string[]): string {
  if (!root) {return segs.join('/');}
  const body = segs.join('/');
  if (root === '/') {return `/${body}`;}
  return body ? `${root}${body}` : root;
}

/** Lexical absolute form of an absolute path. */
function lexicalAbsolute(s: string, windows: boolean): string {
  const { root, rest } = splitRoot(s, windows);
  return join(root, resolveSegments(rest, true, windows));
}

/** Comparison key: NFC always, lower-cased when case-insensitive. */
export function foldPathKey(p: string, caseInsensitive: boolean): string {
  const n = p.normalize('NFC');
  return caseInsensitive ? n.toLowerCase() : n;
}

/** `abs` relative to `root` (both lexical absolute), or null when outside. */
function relativeTo(abs: string, root: string, ci: boolean): string | null {
  const a = foldPathKey(abs, ci);
  const r = foldPathKey(root, ci).replace(/\/+$/, '');
  if (a === r) {return '';}
  const prefix = r === '' ? '/' : `${r}/`;
  if (!a.startsWith(prefix)) {return null;}
  return abs.slice(prefix.length);
}

const MAX_LINK_HOPS = 40;

/**
 * Resolve every symlink in an absolute lexical path, component by component.
 * A missing component ends resolution: the rest is appended as written (a
 * write creates it there). A dangling final link resolves to its target.
 * Returns null when the links loop or exceed the hop budget (callers treat
 * that as unknown and fail closed).
 */
export function resolveSymlinks(abs: string, fs: PathFsOps, windows = false): string | null {
  let { root, rest } = splitRoot(abs, windows);
  let pending = resolveSegments(rest, true, windows);
  const done: string[] = [];
  let hops = 0;
  while (pending.length > 0) {
    const seg = pending.shift()!;
    if (seg === '..') {
      done.pop();
      continue;
    }
    const here = join(root, [...done, seg]);
    let kind: ReturnType<PathFsOps['lstat']>;
    try {
      kind = fs.lstat(here);
    } catch {
      kind = null;
    }
    if (kind === null) {
      // Missing: the remainder cannot contain links yet.
      done.push(seg, ...pending.filter((p) => p !== '.'));
      return join(root, resolveSegments(done.join('/'), true, windows));
    }
    if (kind !== 'symlink') {
      done.push(seg);
      continue;
    }
    if (++hops > MAX_LINK_HOPS) {return null;}
    let target: string | null;
    try {
      target = fs.readlink(here);
    } catch {
      target = null;
    }
    if (target === null) {return null;}
    const t = unspell(target);
    const split = splitRoot(t, windows);
    const targetSegs = t ? split.rest.split('/') : [];
    if (split.root) {
      root = split.root;
      done.length = 0;
    }
    // Relative targets resolve against the link's (already real) directory.
    pending = [...targetSegs.filter((p) => p !== '' && p !== '.').map((p) => cleanSegment(p, windows)), ...pending];
  }
  return join(root, done);
}

/** True on platforms whose default filesystems ignore case (macOS, Windows). */
export function defaultCaseInsensitive(platform: string | undefined): boolean {
  return platform === 'darwin' || platform === 'win32';
}

/** Canonical form of a tool path parameter. Never throws. */
export function canonicalizePath(input: string, opts: PathCanonOptions = {}): CanonicalPath {
  const raw = typeof input === 'string' ? input : '';
  const windows = opts.windows ?? (looksWindows(opts.workspaceRoot) || looksWindows(raw));
  const ci = opts.caseInsensitive ?? windows;
  const rootRaw = opts.workspaceRoot ? unspell(opts.workspaceRoot) : '';
  const root = rootRaw ? lexicalAbsolute(rootRaw, windows) : '';
  let s = unspell(raw);
  if (/^~(?=$|\/)/.test(s)) {
    s = opts.homeDir ? `${unspell(opts.homeDir).replace(/\/+$/, '')}${s.slice(1)}` : '';
    if (!s) {
      return { input: raw, absolute: null, relative: null, real: null, inside: false, escapesViaSymlink: false, caseInsensitive: ci };
    }
  }
  const isAbs = splitRoot(s, windows).root !== '';
  let absolute: string | null = null;
  let relative: string | null;
  if (isAbs) {
    absolute = lexicalAbsolute(s, windows);
    relative = root ? relativeTo(absolute, root, ci) : null;
  } else if (root) {
    absolute = lexicalAbsolute(`${root.replace(/\/+$/, '')}/${s}`, windows);
    relative = relativeTo(absolute, root, ci);
  } else {
    relative = resolveSegments(s, false, windows).join('/');
  }
  let real: CanonicalPath['real'] = null;
  if (opts.fs && absolute) {
    const realAbs = resolveSymlinks(absolute, opts.fs, windows);
    const realRoot = root ? (resolveSymlinks(root, opts.fs, windows) ?? root) : '';
    if (realAbs === null) {
      // A link loop: unknown target. Treat as outside so nothing permissive matches.
      real = { absolute: absolute, relative: null };
    } else {
      real = { absolute: realAbs, relative: realRoot ? relativeTo(realAbs, realRoot, ci) : null };
    }
  }
  const lexInside = root ? relative !== null : isAbs ? false : !(relative ?? '').startsWith('..');
  const inside = !root ? lexInside : real ? real.relative !== null : relative !== null;
  return {
    input: raw,
    absolute,
    relative,
    real,
    inside,
    escapesViaSymlink: Boolean(root) && relative !== null && real !== null && real.relative === null,
    caseInsensitive: ci,
  };
}

/**
 * The spellings a DENY (or ask) rule is tested against: every form of the
 * path — as given, lexical and real, relative and absolute — so a deny rule
 * written in any of them holds. Case-folded when the filesystem ignores case.
 */
export function denyCandidates(c: CanonicalPath): string[] {
  const out = new Set<string>();
  const add = (p: string | null | undefined) => {
    if (p === null || p === undefined) {return;}
    out.add(foldPathKey(p, c.caseInsensitive));
  };
  add(c.input);
  const spelled = unspell(c.input);
  add(spelled);
  add(spelled.replace(/^(?:\.\/)+/, ''));
  add(c.relative);
  add(c.absolute);
  add(c.real?.relative);
  add(c.real?.absolute);
  // A percent-encoded spelling some tool might decode.
  if (/%[0-9a-f]{2}/i.test(c.input)) {
    try {
      add(unspell(decodeURIComponent(c.input)).replace(/^(?:\.\/)+/, ''));
    } catch {
      /* not decodable */
    }
  }
  out.delete('');
  return [...out];
}

/**
 * The spellings an ALLOW rule is tested against: only the canonical forms
 * (real when known, else lexical). A raw spelling never satisfies an allow
 * rule, so `docs/../security/x` cannot ride `write_file:docs/**`; a path
 * outside the workspace offers only its absolute form.
 */
export function allowCandidates(c: CanonicalPath): string[] {
  const out = new Set<string>();
  const rel = c.real ? c.real.relative : c.relative;
  const abs = c.real ? c.real.absolute : c.absolute;
  if (rel !== null && rel !== '') {out.add(foldPathKey(rel, c.caseInsensitive));}
  if (abs) {out.add(foldPathKey(abs, c.caseInsensitive));}
  return [...out];
}

/**
 * Normalise the path part of a rule the way paths are normalised (separators,
 * leading `./`, `//`, `/./`, case), leaving glob characters alone.
 */
export function normalizePathPattern(pattern: string, caseInsensitive: boolean): string {
  let p = unspell(pattern.trim());
  const abs = splitRoot(p).root;
  p = p.replace(/\/{2,}/g, '/').replace(/\/\.(?=\/|$)/g, '');
  if (abs.startsWith('//')) {p = `/${p}`;}
  while (p.startsWith('./')) {p = p.slice(2);}
  if (WIN_ABS.test(p)) {p = `${p[0].toUpperCase()}${p.slice(1)}`;}
  return foldPathKey(p, caseInsensitive);
}

/**
 * Every path an edit-family call names: `path` (and other path keys), plus
 * the targets inside an `apply_patch` body (unified-diff `---`/`+++` headers,
 * Codex `*** Update|Add|Delete File:` and `*** Move to:` lines). Returned as
 * given; canonicalise each. Empty when the call names none.
 */
export function toolPathTargets(name: string, params: Record<string, unknown> | undefined): string[] {
  const p = params ?? {};
  const out = new Set<string>();
  for (const key of PATH_PARAM_KEYS) {
    const v = p[key];
    if (typeof v === 'string' && v.trim()) {out.add(v);}
  }
  if (name === 'apply_patch' || typeof p.patch === 'string') {
    const body = typeof p.patch === 'string' ? p.patch : typeof p.input === 'string' ? p.input : '';
    for (const line of body.split(/\r?\n/)) {
      let m = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$/.exec(line);
      if (!m) {m = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line);}
      if (!m) {m = /^(?:\+\+\+|---) (?:[ab]\/)?(.+?)(?:\t.*)?\s*$/.exec(line);}
      if (m && m[1] !== '/dev/null' && !/^\/dev\/null\b/.test(m[1])) {out.add(m[1]);}
    }
  }
  return [...out];
}

/** Parameter names that hold a file or directory a tool reads or writes. */
export const PATH_PARAM_KEYS: readonly string[] = [
  'path',
  'file',
  'file_path',
  'filePath',
  'filename',
  'target',
  'target_path',
  'dest',
  'destination',
  'from',
  'to',
  'source',
  'src',
  'old_path',
  'new_path',
  'dir',
  'directory',
  'notebook_path',
];
