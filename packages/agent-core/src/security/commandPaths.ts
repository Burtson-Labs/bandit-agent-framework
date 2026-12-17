/**
 * The files a shell command line writes, and the command line with those
 * paths in canonical form (security/pathCanon.ts), so a deny rule written
 * against a path also holds when the path is reached through a command:
 * `run_command:rm security/*` and `rm ./security/x`, `deniedCommands`
 * entries naming a file, and `write_file:security/**` against
 * `echo x > security/../security/x`.
 *
 * Deliberately conservative and protective only: the results are extra DENY
 * candidates, never a reason to allow. Unknown programs contribute their
 * redirection targets and nothing else. Pure: the host's `fs` (PathFsOps,
 * optional) resolves symlinks, tells folders from files and expands globs.
 */
import { canonicalizePath, type PathCanonOptions } from './pathCanon';
import { braceExpand, expandPathGlob } from './pathGlob';

type Token = { kind: 'word'; value: string; raw: string } | { kind: 'op'; value: string };

const OPS = ['&&', '||', ';;', '|&', '>>', '&>', '>|', '2>', ';', '|', '&', '>', '<'];

/** A small POSIX-ish tokenizer: quotes, backslash escapes, operators. */
export function tokenizeCommand(line: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    if (ch === '\n' || ch === '\r') {
      out.push({ kind: 'op', value: ';' });
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    // fd-prefixed redirection: 1> 2>> 2>&1
    const fd = /^(\d)?(>>|>\||>&|>|<)/.exec(line.slice(i));
    if (fd && (fd[1] !== undefined || ch === '>' || ch === '<')) {
      if (fd[2] === '>&') {
        // 2>&1 duplicates a descriptor: not a file.
        const dup = /^\d?>&(\d+|-)/.exec(line.slice(i));
        if (dup) {
          i += dup[0].length;
          continue;
        }
      }
      out.push({ kind: 'op', value: fd[2] === '>|' ? '>' : fd[2] });
      i += fd[0].length;
      continue;
    }
    const op = OPS.find((o) => line.startsWith(o, i) && !/^\d/.test(o));
    if (op && op !== '>' && op !== '>>' && op !== '<') {
      out.push({ kind: 'op', value: op === '&>' ? '>' : op });
      i += op.length;
      continue;
    }
    let value = '';
    const start = i;
    while (i < n) {
      const c = line[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ';' || c === '|' || c === '&' || c === '>' || c === '<') break;
      if (c === "'") {
        const end = line.indexOf("'", i + 1);
        if (end === -1) {
          value += line.slice(i + 1);
          i = n;
          break;
        }
        value += line.slice(i + 1, end);
        i = end + 1;
      } else if (c === '"') {
        i++;
        while (i < n && line[i] !== '"') {
          if (line[i] === '\\' && i + 1 < n && '"\\$`'.includes(line[i + 1])) {
            value += line[i + 1];
            i += 2;
          } else value += line[i++];
        }
        i++;
      } else if (c === '\\' && i + 1 < n) {
        value += line[i + 1];
        i += 2;
      } else value += line[i++];
    }
    out.push({ kind: 'word', value, raw: line.slice(start, i) });
  }
  return out;
}


// ─── Path operands of file commands ─────────────────────────────────────────
//
// 2026-12-17 (HF-014 follow-up): only the last operand of cp/ln/install/rsync
// was a target, a directory that holds a denied file could be removed or
// overwritten without naming the file (`rm -rf .`, `rsync --delete src/ .`,
// `cp -r evil/security .`, `find . -delete`), a hard link (`ln security/x
// docs/x`) gave write access to a denied file under another name, and glob,
// brace, variable and subshell spellings (`rm sec*\/x`, `rm {security,x}/a`,
// `( rm x )`, `cd sub && rm ../security/x`) slipped past the literal match.
// Every path operand now becomes a CommandPathOp with its role (read, write,
// delete), whether it reaches everything below it (recursive), and whether it
// is still a pattern (glob) that must be judged by overlap with a rule.

/** One path a command line reads, writes or deletes. */
export interface CommandPathOp {
  /** The program (`rm`, `mv`, ...). */
  program: string;
  /** read: copied from (cp/rsync/install sources); write: created, replaced,
   *  linked to or changed; delete: removed or moved away. */
  role: 'read' | 'write' | 'delete';
  /** The path, relative to the workspace root (the command's `cd` applied) or
   *  absolute. May hold shell glob characters (see `glob`). */
  path: string;
  /** The operand as written on the command line. */
  written: string;
  /** Still a pattern: `*`, `?`, `[...]`, or `**` for an unknown expansion
   *  (`$VAR`, `$(...)`, an unknown working directory). Judge by overlap. */
  glob: boolean;
  /** The operation reaches everything below `path` (`rm -r`, `mv`, `cp -r`
   *  into it, `rsync`, `find -delete`, `chmod -R`). */
  recursive: boolean;
}

/** Word of the path lexer: `value` is the shell's literal result, `pattern`
 *  keeps unquoted braces (\u0001 \u0002 \u0003), variables (\u0004NAME\u0005)
 *  and unknown expansions (`**`). */
interface Word {
  value: string;
  pattern: string;
  raw: string;
}
type LexTok = ({ kind: 'word' } & Word) | { kind: 'op'; value: string };

const B_OPEN = '\u0001';
const B_CLOSE = '\u0002';
const B_COMMA = '\u0003';
const V_OPEN = '\u0004';
const V_CLOSE = '\u0005';

/** End index (exclusive) of a `(`-balanced region starting after `start` (the index of `(`). */
function balancedParen(line: string, start: number): number {
  let depth = 0;
  for (let i = start; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end === -1) {return line.length;}
      i = end;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\') {i++;}
        i++;
      }
      continue;
    }
    if (c === '(') {depth++;}
    else if (c === ')') {
      depth--;
      if (depth === 0) {return i + 1;}
    }
  }
  return line.length;
}

/**
 * The path lexer: like tokenizeCommand, plus subshell parentheses as
 * operators, unquoted braces marked for expansion, `$...` and backticks as
 * unknown (their commands are collected in `subs` and inspected too).
 */
function lexShell(line: string, subs: string[]): LexTok[] {
  const out: LexTok[] = [];
  let i = 0;
  const n = line.length;
  // `$NAME`, `${NAME}`, `$(...)`, `$((...))`, `${...}`, `$1`; returns [pattern, nextIndex].
  const dollar = (at: number): [string, number] => {
    const next = line[at + 1];
    if (next === '(') {
      const end = balancedParen(line, at + 1);
      const inner = line.slice(at + 2, end - 1);
      if (inner.startsWith('(')) {subs.push(inner.slice(1, -1));}
      else {subs.push(inner);}
      return ['**', end];
    }
    if (next === '{') {
      const end = line.indexOf('}', at + 2);
      if (end === -1) {return ['**', n];}
      const body = line.slice(at + 2, end);
      return [/^[A-Za-z_][A-Za-z0-9_]*$/.test(body) ? `${V_OPEN}${body}${V_CLOSE}` : '**', end + 1];
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(at + 1));
    if (name) {return [`${V_OPEN}${name[0]}${V_CLOSE}`, at + 1 + name[0].length];}
    if (next !== undefined && /[0-9@*#?$!-]/.test(next)) {return ['**', at + 2];}
    return ['$', at + 1];
  };
  const backtick = (at: number): number => {
    let end = at + 1;
    while (end < n && line[end] !== '`') {
      if (line[end] === '\\') {end++;}
      end++;
    }
    subs.push(line.slice(at + 1, end));
    return Math.min(n, end + 1);
  };
  while (i < n) {
    const ch = line[i];
    if (ch === '\n' || ch === '\r') {
      out.push({ kind: 'op', value: ';' });
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      out.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    const fd = /^(\d)?(>>|>\||>&|>|<<<|<<-?|<>|<)/.exec(line.slice(i));
    if (fd && (fd[1] !== undefined || ch === '>' || ch === '<')) {
      if (fd[2] === '>&') {
        const dup = /^\d?>&(\d+|-)/.exec(line.slice(i));
        if (dup) {
          i += dup[0].length;
          continue;
        }
      }
      const op = fd[2] === '>|' || fd[2] === '<>' ? '>' : fd[2].startsWith('<<') ? '<' : fd[2];
      out.push({ kind: 'op', value: op });
      i += fd[0].length;
      continue;
    }
    const op = ['&&', '||', ';;', '|&', '&>', ';', '|', '&'].find((o) => line.startsWith(o, i));
    if (op) {
      out.push({ kind: 'op', value: op === '&>' ? '>' : op });
      i += op.length;
      continue;
    }
    let value = '';
    let pattern = '';
    const start = i;
    let braceDepth = 0;
    while (i < n) {
      const c = line[i];
      if (c === '(' && /[!@*+?]$/.test(pattern) && value.length > 0) {
        // extglob `!(keep)`, `@(a|b)`: a pattern whose members are unknown here.
        const end = balancedParen(line, i);
        value += line.slice(i, end);
        pattern = `${pattern.slice(0, -1)}*`;
        i = end;
        continue;
      }
      if (' \t\n\r;|&<>()'.includes(c)) {break;}
      if (c === "'") {
        const end = line.indexOf("'", i + 1);
        const text = end === -1 ? line.slice(i + 1) : line.slice(i + 1, end);
        value += text;
        pattern += text;
        i = end === -1 ? n : end + 1;
      } else if (c === '"') {
        i++;
        while (i < n && line[i] !== '"') {
          const d = line[i];
          if (d === '\\' && i + 1 < n && '"\\$`'.includes(line[i + 1])) {
            value += line[i + 1];
            pattern += line[i + 1];
            i += 2;
          } else if (d === '$') {
            const [p, next] = dollar(i);
            value += line.slice(i, next);
            pattern += p;
            i = next;
          } else if (d === '`') {
            const next = backtick(i);
            value += line.slice(i, next);
            pattern += '**';
            i = next;
          } else {
            value += d;
            pattern += d;
            i++;
          }
        }
        i++;
      } else if (c === '\\' && i + 1 < n) {
        value += line[i + 1];
        pattern += line[i + 1];
        i += 2;
      } else if (c === '$') {
        const [p, next] = dollar(i);
        value += line.slice(i, next);
        pattern += p;
        i = next;
      } else if (c === '`') {
        const next = backtick(i);
        value += line.slice(i, next);
        pattern += '**';
        i = next;
      } else {
        if (c === '{') {
          braceDepth++;
          pattern += B_OPEN;
        } else if (c === '}' && braceDepth > 0) {
          braceDepth--;
          pattern += B_CLOSE;
        } else if (c === ',' && braceDepth > 0) {pattern += B_COMMA;}
        else {pattern += c;}
        value += c;
        i++;
      }
    }
    out.push({ kind: 'word', value, pattern, raw: line.slice(start, i) });
  }
  return out;
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'time', 'coproc']);
/** Wrapper programs and the short/long options of theirs that take a value. */
const WRAPPER_VALUES: Record<string, { short: string; long: string[]; positional?: number }> = {
  sudo: { short: 'ugpChDrtTU', long: ['--user', '--group', '--prompt', '--close-from', '--host', '--chdir', '--role', '--type', '--other-user'] },
  doas: { short: 'uC', long: [] },
  env: { short: 'uCS', long: ['--unset', '--chdir', '--split-string'] },
  command: { short: '', long: [] },
  builtin: { short: '', long: [] },
  exec: { short: 'a', long: [] },
  nohup: { short: '', long: [] },
  time: { short: 'fo', long: ['--format', '--output'] },
  nice: { short: 'n', long: ['--adjustment'] },
  ionice: { short: 'cnp', long: ['--class', '--classdata', '--pid'] },
  timeout: { short: 'sk', long: ['--signal', '--kill-after'], positional: 1 },
  stdbuf: { short: 'ioe', long: ['--input', '--output', '--error'] },
  chrt: { short: '', long: [], positional: 1 },
  taskset: { short: '', long: [], positional: 1 },
  caffeinate: { short: 'tw', long: [] },
};

function bin(word: string): string {
  return (word.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').toLowerCase();
}

interface ParsedArgs {
  pos: Word[];
  /** Option values by every spelling given (`-t`, `--target-directory`). */
  values: Map<string, Word[]>;
  /** Flags: short letters (`r`) and long names (`--recursive`). */
  flags: Set<string>;
}

/** Parse argv with short-option clusters (`-rf`, `-tDIR`, `-rt DIR`), `--x=y` and `--`. */
function parseArgs(args: Word[], shortValues: string, longValues: readonly string[] = []): ParsedArgs {
  const pos: Word[] = [];
  const values = new Map<string, Word[]>();
  const flags = new Set<string>();
  const put = (k: string, w: Word) => values.set(k, [...(values.get(k) ?? []), w]);
  // The value part of `-tDIR` / `--x=DIR`, keeping its braces and variables.
  const tail = (w: Word, from: number): Word => ({
    value: w.value.slice(from),
    pattern: w.pattern.startsWith(w.value.slice(0, from)) ? w.pattern.slice(from) : w.value.slice(from),
    raw: w.raw,
  });
  let end = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const v = a.value;
    if (end || v === '-' || !v.startsWith('-')) {
      pos.push(a);
      continue;
    }
    if (v === '--') {
      end = true;
      continue;
    }
    if (v.startsWith('--')) {
      const eq = v.indexOf('=');
      if (eq > 0) {
        flags.add(v.slice(0, eq));
        put(v.slice(0, eq), tail(a, eq + 1));
      } else if (longValues.includes(v) && i + 1 < args.length) {
        flags.add(v);
        put(v, args[++i]);
      } else {flags.add(v);}
      continue;
    }
    for (let k = 1; k < v.length; k++) {
      const letter = v[k];
      flags.add(letter);
      if (shortValues.includes(letter)) {
        const rest = v.slice(k + 1);
        if (rest) {put(`-${letter}`, tail(a, k + 1));}
        else if (i + 1 < args.length) {put(`-${letter}`, args[++i]);}
        break;
      }
    }
  }
  return { pos, values, flags };
}

/** Options of a program whose next word is a value, not a path. */
const PROGRAM_VALUES: Record<string, { short: string; long: string[] }> = {
  rm: { short: '', long: [] },
  unlink: { short: '', long: [] },
  rmdir: { short: '', long: [] },
  shred: { short: 'ns', long: ['--iterations', '--size', '--random-source'] },
  touch: { short: 'rdt', long: ['--reference', '--date'] },
  mkdir: { short: 'm', long: ['--mode', '--context'] },
  truncate: { short: 'sr', long: ['--size', '--reference'] },
  tee: { short: '', long: ['--output-error'] },
  mv: { short: 'tS', long: ['--target-directory', '--suffix', '--backup'] },
  cp: { short: 'tS', long: ['--target-directory', '--suffix', '--backup', '--sparse', '--reflink', '--preserve', '--no-preserve'] },
  ln: { short: 'tS', long: ['--target-directory', '--suffix', '--backup'] },
  install: { short: 'tSmogC', long: ['--target-directory', '--suffix', '--mode', '--owner', '--group', '--backup', '--strip-program', '--context'] },
  rsync: {
    short: 'efTMB',
    long: [
      '--rsh', '--filter', '--exclude', '--include', '--exclude-from', '--include-from', '--files-from',
      '--temp-dir', '--partial-dir', '--backup-dir', '--log-file', '--log-file-format', '--compare-dest',
      '--copy-dest', '--link-dest', '--chmod', '--chown', '--usermap', '--groupmap', '--remote-option',
      '--port', '--timeout', '--contimeout', '--bwlimit', '--max-size', '--min-size', '--suffix',
      '--out-format', '--password-file', '--block-size', '--info', '--debug', '--iconv', '--max-delete',
      '--modify-window', '--checksum-choice', '--compress-choice', '--compress-level', '--rsync-path',
      '--sockopts', '--address', '--outbuf', '--stop-after', '--stop-at', '--write-batch', '--only-write-batch',
      '--read-batch', '--protocol', '--skip-compress', '--max-alloc', '--early-input',
    ],
  },
  chmod: { short: '', long: ['--reference'] },
  chown: { short: '', long: ['--reference', '--from'] },
  chgrp: { short: '', long: ['--reference'] },
};

const POSIX_SHELLS = new Set(['sh', 'bash', 'dash', 'ash', 'zsh', 'ksh', 'mksh']);

/** Literal command arguments are executable syntax, unlike an ordinary quoted argument. */
function shellScript(argv: string[]): string | undefined {
  if (!POSIX_SHELLS.has(bin(argv[0] ?? ''))) {
    return undefined;
  }
  let commandString = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--' || arg === '-') {
      return commandString ? argv[i + 1] : undefined;
    }
    if (!/^[+-]./.test(arg)) {
      return commandString ? arg : undefined;
    }
    if (arg === '--rcfile' || arg === '--init-file') {
      i++;
      continue;
    }
    if (arg.startsWith('--')) {
      continue;
    }
    // Shells finish parsing options before consuming the -c argument:
    // `bash -c -- script`, `bash -c -e script`, and `bash -cO extglob script`.
    // Bash also accepts +c; either form marks a literal command string.
    const flags = arg.slice(1);
    if (flags.includes('c')) {
      commandString = true;
    }
    if (/[oO]/.test(flags)) {
      i++;
    }
  }
  return undefined;
}

const IS_ABS = /^(?:[/\\~]|[A-Za-z]:[\\/]|file:)/;

/** State of one command text while its simple commands are read in order. */
interface Scan {
  /** Working directory relative to the root ('' = root), absolute, or null = unknown. */
  cwd: string | null;
  vars: Map<string, string>;
  ops: CommandPathOp[];
  canon: PathCanonOptions;
  texts: Set<string>;
  /** The last simple command was a `cd`, whose folder persists. */
  cdChanged?: boolean;
}

function joinCwd(cwd: string | null, p: string): string {
  if (IS_ABS.test(p)) {return p;}
  if (cwd === null) {return `**/${p}`;}
  if (cwd === '') {return p;}
  return `${cwd.replace(/\/+$/, '')}/${p}`;
}

/** The operand strings one word stands for: variables substituted, braces expanded. */
function wordPaths(w: Word, scan: Scan): string[] {
  const substituted = w.pattern.replace(new RegExp(`${V_OPEN}([A-Za-z_][A-Za-z0-9_]*)${V_CLOSE}`, 'g'), (_m, name: string) => {
    if (scan.vars.has(name)) {return scan.vars.get(name) as string;}
    if (name === 'HOME' && scan.canon.homeDir) {return scan.canon.homeDir;}
    if (name === 'PWD' && scan.cwd !== null) {return scan.cwd === '' ? (scan.canon.workspaceRoot ?? '.') : joinCwd('', scan.cwd);}
    return '**';
  });
  return braceExpand(substituted);
}

function isGlob(p: string): boolean {
  return /[*?[]/.test(p);
}

function basename(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  return trimmed.split(/[\\/]/).pop() ?? trimmed;
}

/** Is `p` (cwd applied) an existing directory? null = cannot tell. */
function isDirectory(p: string, scan: Scan): boolean | null {
  if (/[\\/]$/.test(p) || /(^|[\\/])\.{1,2}$/.test(p) || p === '~') {return true;}
  if (isGlob(p) || !scan.canon.fs) {return null;}
  const c = canonicalizePath(p, scan.canon);
  const abs = c.real?.absolute ?? c.absolute;
  if (!abs) {return null;}
  const kind = scan.canon.fs.lstat(abs);
  return kind === 'dir' ? true : kind === null || kind === 'file' ? false : null;
}

/** Record one operand (and, for a pattern, what it names on disk now). */
function addOp(scan: Scan, program: string, role: CommandPathOp['role'], written: string, path: string, recursive: boolean): string[] {
  const glob = isGlob(path);
  // A file has nothing below it: `mv a.txt b` is not a recursive move.
  if (recursive && !glob && kindOf(path, scan) === 'file') {recursive = false;}
  scan.ops.push({ program, role, path, written, glob, recursive });
  if (!glob) {return [path];}
  const c = canonicalizePath(path, scan.canon);
  const expanded = c.absolute ? expandPathGlob(c.absolute, scan.canon.fs, scan.canon.caseInsensitive ?? false) : null;
  if (expanded === null) {return [path];}
  for (const match of expanded) {
    scan.ops.push({ program, role, path: match, written, glob: false, recursive: recursive && kindOf(match, scan) !== 'file' });
  }
  return expanded;
}

/** What is at `p` (symlinks followed), or null when unknown or missing. */
function kindOf(p: string, scan: Scan): 'file' | 'dir' | 'other' | null {
  if (!scan.canon.fs || isGlob(p)) {return null;}
  const c = canonicalizePath(p, scan.canon);
  const abs = c.real?.absolute ?? c.absolute;
  if (!abs) {return null;}
  const kind = scan.canon.fs.lstat(abs);
  return kind === 'symlink' ? null : kind;
}

function addWordOps(scan: Scan, program: string, role: CommandPathOp['role'], w: Word, recursive: boolean): string[] {
  const out: string[] = [];
  for (const p of wordPaths(w, scan)) {
    if (!p || p === '/dev/null' || p === '-') {continue;}
    out.push(...addOp(scan, program, role, w.value, joinCwd(scan.cwd, p), recursive));
  }
  return out;
}

/**
 * Sources and destination of cp / mv / ln / install / rsync. The destination
 * is written: itself, or `dest/<source name>` when it is a directory (both
 * when that cannot be told). `contents` (rsync `src/`) writes into dest itself.
 */
function transfer(
  scan: Scan,
  program: string,
  sources: Word[],
  dest: Word | undefined,
  opts: {
    sourceRole: CommandPathOp['role'];
    recursive: boolean;
    destIsDir?: boolean;
    noTargetDir?: boolean;
    symlink?: boolean;
    /** The destination folder itself is rewritten below (rsync `src/`, `--delete`). */
    destRecursive?: boolean;
  },
): void {
  const names: Array<{ name: string; contents: boolean; tree: boolean }> = [];
  for (const s of sources) {
    for (const p of wordPaths(s, scan)) {
      if (!p || p === '-') {continue;}
      const joined = joinCwd(scan.cwd, p);
      const matches = addOp(scan, program, opts.sourceRole, s.value, joined, opts.recursive);
      for (const m of matches) {
        // A copied or moved folder brings everything below it.
        const tree = opts.recursive && kindOf(m, scan) !== 'file';
        names.push({ name: basename(m), contents: program === 'rsync' && /[\\/]$/.test(p), tree });
      }
    }
  }
  const anyTree = names.length === 0 ? opts.recursive : names.some((n) => n.tree);
  if (!dest) {return;}
  for (const d of wordPaths(dest, scan)) {
    if (!d) {continue;}
    const joined = joinCwd(scan.cwd, d);
    const dir = opts.noTargetDir ? false : opts.destIsDir || sources.length > 1 ? true : isDirectory(joined, scan);
    // The destination itself: replaced when it is not a folder (or cannot be
    // told), and rewritten below when the whole folder is the target.
    if (opts.destRecursive) {addOp(scan, program, 'write', dest.value, joined, true);}
    else {addOp(scan, program, 'write', dest.value, joined, dir !== true && anyTree);}
    if (dir !== false) {
      for (const { name, contents, tree } of names) {
        if (contents || !name || name === '.' || name === '..') {continue;}
        addOp(scan, program, 'write', dest.value, `${joined.replace(/[\\/]+$/, '')}/${name}`, tree);
      }
    }
    if (opts.symlink) {
      // `ln -s TARGET LINK`: a relative TARGET is read from the link's folder.
      const linkDirs = new Set<string>();
      if (dir !== false) {linkDirs.add(joined.replace(/[\\/]+$/, ''));}
      if (dir !== true) {linkDirs.add(/[\\/]/.test(joined) ? joined.replace(/[\\/][^\\/]*$/, '') : '');}
      for (const linkDir of linkDirs) {
        for (const s of sources) {
          for (const p of wordPaths(s, scan)) {
            if (p && !IS_ABS.test(p)) {addOp(scan, program, 'write', s.value, linkDir ? `${linkDir}/${p}` : p, false);}
          }
        }
      }
    }
  }
}

/** The path operations of one simple command (wrappers already stripped). */
function argvOps(words: Word[], scan: Scan): void {
  if (words.length === 0) {return;}
  const program = bin(words[0].value);
  const args = words.slice(1);
  const spec = PROGRAM_VALUES[program];
  switch (program) {
    case 'rm':
    case 'unlink':
    case 'rmdir':
    case 'shred': {
      const a = parseArgs(args, spec.short, spec.long);
      const recursive = program === 'rm' && (a.flags.has('r') || a.flags.has('R') || a.flags.has('--recursive'));
      for (const w of a.pos) {addWordOps(scan, program, 'delete', w, recursive);}
      return;
    }
    case 'touch':
    case 'mkdir':
    case 'truncate':
    case 'tee': {
      const a = parseArgs(args, spec.short, spec.long);
      for (const w of a.pos) {addWordOps(scan, program, 'write', w, false);}
      return;
    }
    case 'mv':
    case 'cp':
    case 'ln':
    case 'install': {
      const a = parseArgs(args, spec.short, spec.long);
      if (program === 'install' && (a.flags.has('d') || a.flags.has('--directory'))) {
        for (const w of a.pos) {addWordOps(scan, program, 'write', w, false);}
        return;
      }
      const t = a.values.get('-t') ?? a.values.get('--target-directory');
      const sources = t ? a.pos : a.pos.length === 1 && program === 'ln' ? a.pos : a.pos.slice(0, -1);
      const dest = t ? t[t.length - 1] : a.pos.length === 1 && program === 'ln' ? ({ value: '.', pattern: '.', raw: '.' } as Word) : a.pos[a.pos.length - 1];
      const recursive =
        program === 'mv' ||
        (program === 'cp' && ['r', 'R', 'a', '--recursive', '--archive'].some((f) => a.flags.has(f)));
      const alias = program === 'ln' || (program === 'cp' && ['l', 's', '--link', '--symbolic-link'].some((f) => a.flags.has(f)));
      transfer(scan, program, sources, dest, {
        sourceRole: program === 'mv' ? 'delete' : alias ? 'write' : 'read',
        recursive,
        destIsDir: Boolean(t),
        noTargetDir: a.flags.has('T') || a.flags.has('--no-target-directory'),
        symlink: program === 'ln' && (a.flags.has('s') || a.flags.has('--symbolic')),
      });
      return;
    }
    case 'rsync': {
      const a = parseArgs(args, spec.short, spec.long);
      if (a.pos.length < 2) {return;}
      const local = (w: Word) => !/^[^/\\]*:/.test(w.value) || /^[A-Za-z]:[\\/]/.test(w.value);
      const last = a.pos[a.pos.length - 1];
      const sources = a.pos.slice(0, -1).filter(local);
      const remove = a.flags.has('--remove-source-files') || a.flags.has('--remove-sent-files');
      const recursive = ['r', 'a', '--recursive', '--archive'].some((f) => a.flags.has(f));
      const deletes = [...a.flags].some((f) => f.startsWith('--delete') || f === '--del');
      transfer(scan, program, sources, local(last) ? last : undefined, {
        sourceRole: remove ? 'delete' : 'read',
        recursive,
        destRecursive: deletes || (recursive && sources.some((w) => /[\\/]$/.test(w.value))),
      });
      for (const key of ['--backup-dir', '--log-file', '--write-batch', '--only-write-batch']) {
        for (const w of a.values.get(key) ?? []) {addWordOps(scan, program, 'write', w, key === '--backup-dir');}
      }
      return;
    }
    case 'chmod':
    case 'chown':
    case 'chgrp': {
      const a = parseArgs(args, spec.short, spec.long);
      const recursive = a.flags.has('R') || a.flags.has('--recursive');
      const modeFirst =
        program !== 'chmod' ||
        /^(?:[0-7]{1,4}|[ugoa]*[-+=][rwxXstugo]*(?:,[ugoa]*[-+=][rwxXstugo]*)*)$/.test(a.pos[0]?.value ?? '');
      const files = a.values.has('--reference') || !modeFirst ? a.pos : a.pos.slice(1);
      for (const w of files) {addWordOps(scan, program, 'write', w, recursive);}
      return;
    }
    case 'sed':
    case 'gsed':
    case 'perl': {
      const inPlace = args.some((w) => /^-[a-zA-Z]*i/.test(w.value) || w.value.startsWith('--in-place'));
      if (!inPlace) {return;}
      const a = parseArgs(args, program === 'perl' ? 'eE' : 'efl', ['--expression', '--file', '--line-length']);
      const scripted = ['-e', '-E', '-f', '--expression', '--file'].some((k) => a.values.has(k));
      for (const w of scripted ? a.pos : a.pos.slice(1)) {addWordOps(scan, program, 'write', w, false);}
      return;
    }
    case 'dd': {
      for (const w of args) {
        if (w.value.startsWith('of=')) {
          addWordOps(scan, program, 'write', { value: w.value.slice(3), pattern: w.pattern.replace(/^of=/, ''), raw: w.raw }, false);
        }
      }
      return;
    }
    case 'find': {
      // Starting points: the words before the expression.
      const starts: Word[] = [];
      let k = 0;
      while (k < args.length && !/^[-(!]/.test(args[k].value) && args[k].value !== ')') {starts.push(args[k++]);}
      while (k < args.length && /^-[HLP]$/.test(args[k].value)) {k++;}
      const expr = args.slice(k);
      let destructive = expr.some((w) => w.value === '-delete');
      let reads = false;
      for (let e = 0; e < expr.length; e++) {
        const v = expr[e].value;
        if (v === '-fprint' || v === '-fprint0' || v === '-fprintf' || v === '-fls') {
          if (expr[e + 1]) {addWordOps(scan, program, 'write', expr[e + 1], false);}
        }
        if (v === '-exec' || v === '-execdir' || v === '-ok' || v === '-okdir') {
          const cmd: Word[] = [];
          let m = e + 1;
          while (m < expr.length && expr[m].value !== ';' && expr[m].value !== '+') {cmd.push(expr[m++]);}
          // What the command does to `{}`: inspect it with `{}` as a marker.
          const marker = '\u0006';
          const probe: Scan = { ...scan, ops: [], texts: new Set() };
          argvOps(
            cmd.map((w) =>
              w.value.includes('{}')
                ? { value: w.value.split('{}').join(marker), pattern: w.pattern.split(`${B_OPEN}${B_CLOSE}`).join(marker).split('{}').join(marker), raw: w.raw }
                : w,
            ),
            probe,
          );
          // `{}` itself written or deleted (not a destination named after it).
          if (probe.ops.some((op) => op.role !== 'read' && op.written.includes(marker))) {destructive = true;}
          else if (probe.ops.some((op) => op.written.includes(marker))) {reads = true;}
          scan.ops.push(...probe.ops.filter((op) => !op.path.includes(marker)));
          e = m;
        }
      }
      if (!destructive && !reads) {return;}
      for (const w of starts.length ? starts : [{ value: '.', pattern: '.', raw: '.' }]) {
        addWordOps(scan, program, destructive ? 'delete' : 'read', w, true);
      }
      return;
    }
    case 'git': {
      let rest = args;
      while (rest.length && rest[0].value.startsWith('-')) {
        const v = rest[0].value;
        if (v === '-C' && rest[1]) {
          const dir = wordPaths(rest[1], scan)[0] ?? '';
          scan.cwd = isGlob(dir) ? null : joinCwd(scan.cwd, dir);
          rest = rest.slice(2);
          continue;
        }
        rest = rest.slice(['-c', '--git-dir', '--work-tree', '--namespace'].includes(v) ? 2 : 1);
      }
      const [sub, ...subArgs] = rest;
      if (!sub) {return;}
      const dash = subArgs.findIndex((w) => w.value === '--');
      if (sub.value === 'checkout') {
        if (dash >= 0) {for (const w of subArgs.slice(dash + 1)) {addWordOps(scan, 'git', 'write', w, true);}}
        return;
      }
      if (['restore', 'rm', 'mv', 'clean', 'apply', 'am'].includes(sub.value)) {
        const a = parseArgs(subArgs, sub.value === 'restore' ? 's' : '', ['--source', '--exclude']);
        const role = sub.value === 'rm' || sub.value === 'clean' ? 'delete' : 'write';
        // Pathspecs reach everything below a folder. `git apply x.patch` changes
        // the files named inside the patch; the patch file is what the line shows.
        const recursive = sub.value !== 'apply' && sub.value !== 'am';
        for (const w of a.pos) {addWordOps(scan, 'git', role, w, recursive);}
      }
      return;
    }
    default:
      return;
  }
}

/** One simple command: keywords, assignments, `cd`, wrappers, nested shells, then the program. */
function simpleCommand(words: Word[], scan: Scan): void {
  // `env -C dir`, `sudo -D dir` and `git -C dir` change the folder for this command only.
  const saved = scan.cwd;
  try {
    simpleCommandIn(words, scan);
  } finally {
    if (!scan.cdChanged) {scan.cwd = saved;}
    scan.cdChanged = false;
  }
}

function simpleCommandIn(words: Word[], scan: Scan): void {
  let a = words;
  while (a.length) {
    const v = a[0].value;
    if (KEYWORDS.has(v)) {
      a = a.slice(1);
      continue;
    }
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(v);
    if (assign && a[0].raw.startsWith(assign[0])) {
      if (a.length === 1) {
        const valuePattern = a[0].pattern.slice(assign[0].length);
        const known = wordPaths({ value: '', pattern: valuePattern, raw: '' }, scan);
        scan.vars.set(assign[1], known.length === 1 ? known[0] : '**');
      }
      a = a.slice(1);
      continue;
    }
    const w = bin(v);
    if (w === 'xargs') {
      // xargs appends words read from its input: unknown, so a pattern.
      a = a.slice(1);
      while (a.length && a[0].value.startsWith('-')) {
        const opt = a[0].value;
        a = a.slice(/^-[IdEeLlnPs]$/.test(opt) || /^--(?:replace|delimiter|eof|max-lines|max-args|max-procs|max-chars|arg-file)$/.test(opt) ? 2 : 1);
      }
      if (a.length === 0) {return;}
      a = [...a, { value: '**', pattern: '**', raw: '**' }];
      continue;
    }
    const spec = WRAPPER_VALUES[w];
    if (spec) {
      a = a.slice(1);
      let positional = spec.positional ?? 0;
      while (a.length) {
        const opt = a[0].value;
        if (opt === '--') {
          a = a.slice(1);
          break;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(opt) && w === 'env') {
          a = a.slice(1);
          continue;
        }
        if (!opt.startsWith('-') || opt === '-') {break;}
        const long = opt.startsWith('--');
        const takes = long ? !opt.includes('=') && spec.long.includes(opt) : opt.length === 2 && spec.short.includes(opt[1]);
        const chdir = (w === 'env' && (opt === '-C' || opt.startsWith('--chdir'))) || (w === 'sudo' && (opt === '-D' || opt.startsWith('--chdir')));
        if (chdir) {
          const eq = opt.indexOf('=');
          const dirWord = eq > 0 ? { value: opt.slice(eq + 1), pattern: opt.slice(eq + 1), raw: opt } : a[1];
          const dir = dirWord ? (wordPaths(dirWord, scan)[0] ?? '') : '';
          scan.cwd = isGlob(dir) ? null : joinCwd(scan.cwd, dir);
        }
        a = a.slice(takes ? 2 : 1);
      }
      while (positional-- > 0 && a.length) {a = a.slice(1);}
      continue;
    }
    break;
  }
  if (a.length === 0) {return;}
  const program = bin(a[0].value);
  if (program === 'cd' || program === 'pushd') {
    const target = a.slice(1).find((x) => !/^-[LPe@]+$/.test(x.value));
    if (!target) {
      scan.cwd = scan.canon.homeDir ?? null;
      scan.cdChanged = true;
      return;
    }
    const dirs = wordPaths(target, scan);
    const dir = dirs.length === 1 ? dirs[0] : '**';
    scan.cwd = dir === '-' || isGlob(dir) ? null : joinCwd(scan.cwd, dir);
    scan.cdChanged = true;
    return;
  }
  if (program === 'popd') {
    scan.cwd = null;
    scan.cdChanged = true;
    return;
  }
  const script = shellScript(a.map((x) => x.value));
  if (script !== undefined) {scan.texts.add(script);}
  argvOps(a, scan);
}

export interface CommandWrites {
  /** Paths the command line writes or deletes (the command's `cd` applied;
   *  patterns as written, and what they name on disk when the host can list it). */
  targets: string[];
  /** The command line with each target in canonical relative and absolute form. */
  variants: string[];
  /** Every path operation, reads included, with role, recursion and pattern-ness. */
  ops: CommandPathOp[];
}

/**
 * What a command line reads, writes and deletes, and the deny candidates it
 * adds. `args` given as a JSON array string (`["add","a.txt"]`, the CLI's argv
 * form) is expanded. Nested `sh -c` scripts, `$(...)` and backtick commands,
 * subshells and `cd` are followed. Deliberately conservative and protective
 * only: the results are extra DENY candidates, never a reason to allow.
 * Never throws.
 */
export function commandWrites(line: string, opts: PathCanonOptions = {}): CommandWrites {
  try {
    let text = (line ?? '').trim();
    const json = /^(\S+)\s+(\[[\s\S]*\])$/.exec(text);
    if (json) {
      try {
        const arr: unknown = JSON.parse(json[2]);
        if (Array.isArray(arr) && arr.every((x) => typeof x === 'string'))
          {text = [json[1], ...arr.map((a) => (/[\s'"\\;&|<>(){}$`*?[\]]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a))].join(' ');}
      } catch {
        /* not JSON */
      }
    }
    const texts = new Set([text]);
    const ops: CommandPathOp[] = [];
    // Iterating the Set also visits newly discovered scripts. No fixed depth
    // limit: nesting another `sh -c` must not make a deny rule disappear.
    for (const command of texts) {
      const subs: string[] = [];
      const tokens = lexShell(command, subs);
      for (const s of subs) {texts.add(s);}
      const scan: Scan = { cwd: '', vars: new Map(), ops, canon: opts, texts };
      const cwdStack: Array<string | null> = [];
      let words: Word[] = [];
      const flush = () => {
        simpleCommand(words, scan);
        words = [];
      };
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.kind === 'op') {
          if (t.value === '>' || t.value === '>>') {
            const next = tokens[i + 1];
            if (next?.kind === 'word') {
              addWordOps(scan, 'redirect', 'write', next, false);
              i++;
            }
            continue;
          }
          if (t.value === '<' || t.value === '<<' || t.value === '<<<') {
            if (tokens[i + 1]?.kind === 'word') {i++;}
            continue;
          }
          flush();
          // A subshell's `cd` ends with it.
          if (t.value === '(') {cwdStack.push(scan.cwd);}
          else if (t.value === ')' && cwdStack.length) {scan.cwd = cwdStack.pop() ?? null;}
          continue;
        }
        words.push(t);
      }
      flush();
    }
    const changed = ops.filter((op) => op.role !== 'read');
    const unique = [...new Set(changed.map((op) => op.path).filter((x) => x && x !== '/dev/null' && x !== '-'))];
    const variants = new Set([...texts].filter((command) => command !== text));
    const swaps = new Map<string, string[]>();
    for (const op of changed) {
      if (!op.written || op.glob) {continue;}
      const c = canonicalizePath(op.path, opts);
      const forms = swaps.get(op.written) ?? [];
      forms.push(c.relative ?? c.absolute ?? op.path, c.absolute ?? c.relative ?? op.path);
      swaps.set(op.written, forms);
    }
    if (swaps.size) {
      const written = [...swaps.keys()];
      for (const pick of [0, 1]) {
        for (const command of texts) {
          let out = command;
          for (const w of written) {
            const forms = swaps.get(w) as string[];
            out = out.split(w).join(forms[pick]);
          }
          variants.add(out.replace(/(^|\s)'([^'\s]*)'(?=\s|$)/g, '$1$2'));
        }
      }
      variants.delete(text);
    }
    return { targets: unique, variants: [...variants], ops };
  } catch {
    return { targets: [], variants: [], ops: [] };
  }
}
