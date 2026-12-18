/**
 * The files a shell command line reads, writes and deletes, and the command
 * line with those paths in canonical form (security/pathCanon.ts), so a deny
 * rule written against a path also holds when the path is reached through a
 * command: `run_command:rm security/*` and `rm ./security/x`,
 * `deniedCommands` entries naming a file, `write_file:security/**` against
 * `echo x > security/../security/x`, and `read_file:secrets/**` against
 * `cat ./secrets/../secrets/key`.
 *
 * Deliberately conservative and protective only: the results are extra DENY
 * candidates, never a reason to allow. Unknown programs contribute their
 * redirection targets and nothing else. Pure: the host's `fs` (PathFsOps,
 * optional) resolves symlinks, tells folders from files and expands globs.
 *
 * Three shell dialects are read (2026-12-18, HF-014 follow-up): POSIX sh
 * (the default), cmd.exe (`opts.windows`, where the CLI runs commands through
 * `cmd.exe /c`; backslashes are separators, `^` escapes, `%VAR%` expands) and
 * PowerShell (`powershell`/`pwsh -Command`, `-EncodedCommand`, or a cmdlet
 * name at the top; backtick escapes, `$var`/`$env:X`, comma lists, `{ }`
 * blocks). Nested `sh -c`, `cmd /c` and `powershell -Command` scripts are
 * read in their own dialect.
 */
import { canonicalizePath, type PathCanonOptions } from './pathCanon';
import { braceExpand, expandPathGlob } from './pathGlob';

type Token = { kind: 'word'; value: string; raw: string } | { kind: 'op'; value: string };

const OPS = ['&&', '||', ';;', '|&', '>>', '&>', '>|', '2>', ';', '|', '&', '>', '<'];

/**
 * A small POSIX-ish tokenizer: quotes, backslash escapes, operators. With
 * `dialect: 'windows'` the words follow the C runtime's argv rules instead
 * (backslashes literal except in a run before a double quote, `'` an
 * ordinary character), which is what a program receives on Windows.
 */
export function tokenizeCommand(line: string, dialect: 'posix' | 'windows' = 'posix'): Token[] {
  const win = dialect === 'windows';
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
      if (win && c === '\\') {
        // C runtime: a run of backslashes is literal unless it ends at a quote.
        let k = 0;
        while (line[i + k] === '\\') {k++;}
        if (line[i + k] === '"') {
          value += '\\'.repeat(Math.floor(k / 2));
          if (k % 2 === 1) {
            value += '"';
            i += k + 1;
            continue;
          }
          i += k; // the quote opens a quoted run below
        } else {
          value += '\\'.repeat(k);
          i += k;
          continue;
        }
      }
      if (c === "'" && !win) {
        const end = line.indexOf("'", i + 1);
        if (end === -1) {
          value += line.slice(i + 1);
          i = n;
          break;
        }
        value += line.slice(i + 1, end);
        i = end + 1;
      } else if (line[i] === '"') {
        i++;
        while (i < n && line[i] !== '"') {
          if (win && line[i] === '\\') {
            let k = 0;
            while (line[i + k] === '\\') {k++;}
            if (line[i + k] === '"') {
              value += '\\'.repeat(Math.floor(k / 2));
              if (k % 2 === 1) {
                value += '"';
                i += k + 1;
                continue;
              }
              i += k;
              break;
            }
            value += '\\'.repeat(k);
            i += k;
            continue;
          }
          if (!win && line[i] === '\\' && i + 1 < n && '"\\$`'.includes(line[i + 1])) {
            value += line[i + 1];
            i += 2;
          } else value += line[i++];
        }
        i++;
      } else if (!win && c === '\\' && i + 1 < n) {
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
//
// 2026-12-18: archive extraction (tar -x, unzip, 7z x, bsdtar, cpio, pax,
// unrar, jar, Expand-Archive) writes anywhere under its destination, so the
// destination is a recursive write; PowerShell cmdlets (Remove-Item,
// Move-Item, Copy-Item, Rename-Item, Set-Content, Add-Content, Out-File,
// Clear-Content, New-Item -ItemType SymbolicLink/HardLink, Get-Content,
// Select-String, Expand/Compress-Archive) with their aliases, prefixes and
// comma lists; cmd.exe builtins (del/erase, rd/rmdir /s, move, copy, xcopy,
// robocopy /MIR /MOVE, mklink, type, ren, findstr); and reads (cat, less,
// head, tail, grep -r, sed, awk, base64, source, `< file`, dd if=, curl -T /
// -d @file, scp sources, tar -c / zip sources, openssl -in) so a
// `read_file:` deny rule covers a command that reads the same file.

/** One path a command line reads, writes or deletes. */
export interface CommandPathOp {
  /** The program (`rm`, `mv`, `remove-item`, `tar`, ...). */
  program: string;
  /** read: copied, printed, searched or archived from; write: created,
   *  replaced, linked to, extracted into or changed; delete: removed or
   *  moved away. */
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
   *  into it, `rsync`, `find -delete`, `chmod -R`, an archive extracted into it). */
  recursive: boolean;
}

/** The shell whose rules a command text is read with. */
export type ShellDialect = 'posix' | 'cmd' | 'powershell';

/** Word of the path lexer: `value` is the shell's literal result, `pattern`
 *  keeps unquoted braces (\u0001 \u0002 \u0003), variables (\u0004NAME\u0005)
 *  and unknown expansions (`**`). `listSep`: a PowerShell comma followed. */
interface Word {
  value: string;
  pattern: string;
  raw: string;
  listSep?: boolean;
}
type LexTok = ({ kind: 'word' } & Word) | { kind: 'op'; value: string };

const B_OPEN = '\u0001';
const B_CLOSE = '\u0002';
const B_COMMA = '\u0003';
const V_OPEN = '\u0004';
const V_CLOSE = '\u0005';

const word = (s: string, raw = s): Word => ({ value: s, pattern: s, raw });
const DOT: Word = word('.');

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
 * cmd.exe: backslashes are plain characters, `^` escapes, `%VAR%` is a
 * variable, single quotes are plain. PowerShell: backslashes are plain,
 * the backtick escapes, `$env:X` is a variable, unquoted commas separate
 * list items, `{` `}` bound script blocks, `#` starts a comment.
 */
function lexShell(line: string, subs: string[], dialect: ShellDialect): LexTok[] {
  const out: LexTok[] = [];
  const posix = dialect === 'posix';
  const ps = dialect === 'powershell';
  const cmd = dialect === 'cmd';
  const escape = ps ? '`' : cmd ? '^' : '\\';
  let i = 0;
  const n = line.length;
  // `$NAME`, `${NAME}`, `$(...)`, `$((...))`, `$env:NAME`, `$1`; returns [pattern, nextIndex].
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
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(body)) {return [`${V_OPEN}${body}${V_CLOSE}`, end + 1];}
      if (ps && /^env:[A-Za-z_][A-Za-z0-9_]*$/i.test(body)) {return [`${V_OPEN}${body}${V_CLOSE}`, end + 1];}
      return ['**', end + 1];
    }
    if (ps) {
      const env = /^env:[A-Za-z_][A-Za-z0-9_]*/i.exec(line.slice(at + 1));
      if (env) {return [`${V_OPEN}${env[0]}${V_CLOSE}`, at + 1 + env[0].length];}
      if (next === '_' && !/[A-Za-z0-9_]/.test(line[at + 2] ?? '')) {return ['**', at + 2];}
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
  // cmd.exe `%NAME%`, `%~dp0`: returns [pattern, nextIndex] or null for a plain `%`.
  const percent = (at: number): [string, number] | null => {
    if (line[at + 1] === '%') {return ['%', at + 2];}
    const end = line.indexOf('%', at + 1);
    if (end === -1) {return null;}
    const body = line.slice(at + 1, end);
    if (/^[A-Za-z_][A-Za-z0-9_()]*$/.test(body)) {return [`${V_OPEN}${body}${V_CLOSE}`, end + 1];}
    if (/^~/.test(body) || /^[A-Za-z_][A-Za-z0-9_]*:/.test(body)) {return ['**', end + 1];}
    return null;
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
    if (!cmd && ch === '#') {
      // A comment runs to the end of the line.
      const nl = line.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      continue;
    }
    if (ch === '(' || ch === ')') {
      out.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    if (ps && (ch === '{' || ch === '}')) {
      // A script block: the commands inside run with the same files in reach.
      out.push({ kind: 'op', value: ch === '{' ? '(' : ')' });
      i++;
      continue;
    }
    if (ps && ch === ',') {
      // `a , b`: the previous word continues as a list.
      const prev = out[out.length - 1];
      if (prev?.kind === 'word') {prev.listSep = true;}
      i++;
      continue;
    }
    const fd = /^(\d|\*)?(>>|>\||>&|>|<<<|<<-?|<>|<)/.exec(line.slice(i));
    if (fd && (fd[1] !== undefined || ch === '>' || ch === '<')) {
      if (fd[2] === '>&') {
        const dup = /^(?:\d|\*)?>&(\d+|-)/.exec(line.slice(i));
        if (dup) {
          i += dup[0].length;
          continue;
        }
      }
      const op = fd[2] === '>|' || fd[2] === '<>' ? '>' : fd[2].startsWith('<<') ? '<<' : fd[2];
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
    let listSep = false;
    while (i < n) {
      const c = line[i];
      if (posix && c === '(' && /[!@*+?]$/.test(pattern) && value.length > 0) {
        // extglob `!(keep)`, `@(a|b)`: a pattern whose members are unknown here.
        const end = balancedParen(line, i);
        value += line.slice(i, end);
        pattern = `${pattern.slice(0, -1)}*`;
        i = end;
        continue;
      }
      if (' \t\n\r;|&<>()'.includes(c)) {break;}
      if (ps && (c === '{' || c === '}')) {break;}
      if (ps && c === ',') {
        listSep = true;
        i++;
        break;
      }
      if (c === "'" && !cmd) {
        const end = line.indexOf("'", i + 1);
        const text = end === -1 ? line.slice(i + 1) : line.slice(i + 1, end);
        value += text;
        pattern += text;
        i = end === -1 ? n : end + 1;
      } else if (c === '"') {
        i++;
        while (i < n && line[i] !== '"') {
          const d = line[i];
          if (d === escape && i + 1 < n && (ps || (!cmd && '"\\$`'.includes(line[i + 1])))) {
            value += line[i + 1];
            pattern += line[i + 1];
            i += 2;
          } else if (d === '$' && !cmd) {
            const [p, next] = dollar(i);
            value += line.slice(i, next);
            pattern += p;
            i = next;
          } else if (d === '`' && posix) {
            const next = backtick(i);
            value += line.slice(i, next);
            pattern += '**';
            i = next;
          } else if (d === '%' && cmd) {
            const r = percent(i);
            if (r) {
              value += line.slice(i, r[1]);
              pattern += r[0];
              i = r[1];
            } else {
              value += d;
              pattern += d;
              i++;
            }
          } else {
            value += d;
            pattern += d;
            i++;
          }
        }
        i++;
      } else if (c === escape && i + 1 < n && (!cmd || line[i + 1] !== '\n')) {
        value += line[i + 1];
        pattern += line[i + 1];
        i += 2;
      } else if (c === '$' && !cmd) {
        const [p, next] = dollar(i);
        value += line.slice(i, next);
        pattern += p;
        i = next;
      } else if (c === '`' && posix) {
        const next = backtick(i);
        value += line.slice(i, next);
        pattern += '**';
        i = next;
      } else if (c === '%' && cmd) {
        const r = percent(i);
        if (r) {
          value += line.slice(i, r[1]);
          pattern += r[0];
          i = r[1];
        } else {
          value += c;
          pattern += c;
          i++;
        }
      } else {
        if (posix && c === '{') {
          braceDepth++;
          pattern += B_OPEN;
        } else if (posix && c === '}' && braceDepth > 0) {
          braceDepth--;
          pattern += B_CLOSE;
        } else if (posix && c === ',' && braceDepth > 0) {pattern += B_COMMA;}
        else {pattern += c;}
        value += c;
        i++;
      }
    }
    if (value === '' && !listSep && i === start) {
      i++;
      continue;
    }
    out.push({ kind: 'word', value, pattern, raw: line.slice(start, i), ...(listSep ? { listSep: true } : {}) });
  }
  return out;
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'time', 'coproc', '&', 'call', 'start']);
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
  wsl: { short: 'du', long: ['--distribution', '--user', '--cd', '--shell-type'] },
};

function bin(w: string): string {
  return (w.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase();
}

interface ParsedArgs {
  pos: Word[];
  /** Option values by every spelling given (`-t`, `--target-directory`). */
  values: Map<string, Word[]>;
  /** Flags: short letters (`r`) and long names (`--recursive`). */
  flags: Set<string>;
}

/** The value part of `-tDIR` / `--x=DIR`, keeping its braces and variables. */
function tail(w: Word, from: number): Word {
  return {
    value: w.value.slice(from),
    pattern: w.pattern.startsWith(w.value.slice(0, from)) ? w.pattern.slice(from) : w.value.slice(from),
    raw: w.raw,
  };
}

/** Parse argv with short-option clusters (`-rf`, `-tDIR`, `-rt DIR`), `--x=y` and `--`. */
function parseArgs(args: Word[], shortValues: string, longValues: readonly string[] = []): ParsedArgs {
  const pos: Word[] = [];
  const values = new Map<string, Word[]>();
  const flags = new Set<string>();
  const put = (k: string, w: Word) => values.set(k, [...(values.get(k) ?? []), w]);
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
  scp: { short: 'cFiJloPSD', long: [] },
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
  // Reads.
  cat: { short: '', long: [] },
  tac: { short: 's', long: ['--separator'] },
  less: { short: 'bhjkoOpPtTxyz#', long: [] },
  more: { short: '', long: [] },
  most: { short: '', long: [] },
  head: { short: 'ncs', long: ['--lines', '--bytes'] },
  tail: { short: 'ncs', long: ['--lines', '--bytes', '--pid', '--sleep-interval', '--max-unchanged-stats'] },
  nl: { short: 'bdfhilnsvw', long: [] },
  od: { short: 'AjNStw', long: ['--address-radix', '--skip-bytes', '--read-bytes', '--strings', '--format', '--width'] },
  xxd: { short: 'cgloscC', long: [] },
  hexdump: { short: 'nsef', long: [] },
  strings: { short: 'nteT', long: ['--bytes', '--radix', '--encoding', '--target'] },
  bat: { short: 'lHrm', long: ['--language', '--highlight-line', '--line-range', '--map-syntax', '--theme', '--style', '--paging', '--pager', '--wrap', '--tabs', '--color', '--italic-text', '--decorations', '--terminal-width'] },
  base64: { short: 'w', long: ['--wrap'] },
  base32: { short: 'w', long: ['--wrap'] },
  cut: { short: 'bcdf', long: ['--bytes', '--characters', '--delimiter', '--fields', '--output-delimiter'] },
  sort: { short: 'kotST', long: ['--key', '--output', '--field-separator', '--buffer-size', '--temporary-directory', '--parallel', '--batch-size', '--compress-program', '--random-source', '--files0-from'] },
  uniq: { short: 'fsw', long: ['--skip-fields', '--skip-chars', '--check-chars', '--group', '--all-repeated'] },
  paste: { short: 'd', long: ['--delimiters'] },
  diff: { short: 'CUFIxXSWlLD', long: ['--context', '--unified', '--show-function-line', '--ignore-matching-lines', '--exclude', '--exclude-from', '--starting-file', '--width', '--label', '--ifdef', '--tabsize', '--horizon-lines', '--line-format', '--old-line-format', '--new-line-format', '--unchanged-line-format', '--old-group-format', '--new-group-format', '--changed-group-format', '--unchanged-group-format', '--GTYPE-group-format', '--color', '--palette', '--from-file', '--to-file'] },
  cmp: { short: 'in', long: ['--ignore-initial', '--bytes'] },
  grep: {
    short: 'efmABCdD',
    long: ['--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context', '--include', '--exclude', '--exclude-dir', '--exclude-from', '--color', '--colour', '--binary-files', '--devices', '--directories', '--label', '--group-separator'],
  },
  rg: {
    short: 'efgtTmABCEMjd',
    long: ['--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--type-add', '--type-clear', '--max-count', '--after-context', '--before-context', '--context', '--encoding', '--max-columns', '--threads', '--max-depth', '--color', '--colors', '--context-separator', '--field-context-separator', '--field-match-separator', '--path-separator', '--pre', '--pre-glob', '--ignore-file', '--sort', '--sortr', '--max-filesize', '--dfa-size-limit', '--regex-size-limit', '--engine', '--replace'],
  },
  awk: { short: 'Ffv', long: ['--file', '--field-separator', '--assign'] },
  jq: { short: 'fL', long: ['--from-file', '--arg', '--argjson', '--slurpfile', '--rawfile', '--indent', '--jsonargs'] },
  yq: { short: 'fIoPpe', long: ['--from-file', '--indent', '--output-format', '--input-format', '--front-matter', '--expression'] },
  split: { short: 'ablnCd', long: ['--suffix-length', '--bytes', '--line-bytes', '--lines', '--number', '--additional-suffix', '--filter', '--separator'] },
  openssl: { short: '', long: [] },
  'ssh-keygen': { short: 'abCDEfFImNnOPrRtVwYzZMWSTGJjs', long: [] },
  curl: { short: 'oTdFKbcDEHXuAeUwmxyYzQrCPt', long: ['--output', '--upload-file', '--data', '--data-binary', '--data-raw', '--data-urlencode', '--data-ascii', '--form', '--form-string', '--config', '--cookie', '--cookie-jar', '--dump-header', '--cert', '--key', '--cacert', '--header', '--request', '--user', '--user-agent', '--referer', '--proxy', '--max-time', '--connect-timeout', '--retry', '--retry-delay', '--url', '--trace', '--trace-ascii', '--write-out', '--range', '--limit-rate', '--resolve', '--interface', '--speed-time', '--speed-limit', '--time-cond', '--stderr', '--netrc-file', '--proxy-user', '--oauth2-bearer', '--aws-sigv4', '--json', '--expect100-timeout', '--happy-eyeballs-timeout-ms', '--keepalive-time', '--max-filesize', '--max-redirs', '--output-dir', '--parallel-max', '--proto', '--proto-redir', '--tls-max', '--tlsuser', '--tlspassword', '--unix-socket', '--abstract-unix-socket', '--variable'] },
  wget: { short: 'OoaiPTtwQelBUARDIXe', long: ['--output-document', '--output-file', '--append-output', '--input-file', '--directory-prefix', '--post-file', '--load-cookies', '--save-cookies', '--post-data', '--body-data', '--body-file', '--header', '--user', '--password', '--user-agent', '--referer', '--timeout', '--tries', '--wait', '--quota', '--limit-rate', '--execute', '--base', '--level', '--domains', '--exclude-domains', '--accept', '--reject', '--include-directories', '--exclude-directories', '--certificate', '--private-key', '--ca-certificate', '--ca-directory', '--http-user', '--http-password', '--ftp-user', '--ftp-password', '--method', '--prefer-family', '--bind-address', '--dns-timeout', '--connect-timeout', '--read-timeout', '--waitretry', '--random-wait', '--warc-file', '--warc-header', '--warc-max-size', '--warc-tempdir', '--progress', '--restrict-file-names', '--local-encoding', '--remote-encoding', '--rejected-log', '--start-pos', '--cut-dirs', '--default-page', '--follow-tags', '--ignore-tags', '--regex-type', '--accept-regex', '--reject-regex'] },
  // Archives.
  tar: {
    short: 'fCTXIbHgKNVL',
    long: ['--file', '--directory', '--exclude', '--exclude-from', '--files-from', '--transform', '--xform', '--owner', '--group', '--mode', '--mtime', '--newer', '--after-date', '--newer-mtime', '--strip-components', '--occurrence', '--backup', '--suffix', '--format', '--to-command', '--use-compress-program', '--blocking-factor', '--record-size', '--tape-length', '--info-script', '--new-volume-script', '--volno-file', '--label', '--index-file', '--listed-incremental', '--add-file', '--group-map', '--owner-map', '--pax-option', '--checkpoint-action', '--hole-detection', '--sparse-version', '--warning', '--quoting-style', '--rmt-command', '--rsh-command', '--exclude-tag', '--exclude-tag-all', '--exclude-tag-under', '--exclude-ignore', '--exclude-ignore-recursive', '--starting-file', '--level', '--compare'],
  },
  unzip: { short: 'dP', long: [] },
  zip: { short: 'bnxitZPTF', long: [] },
  gzip: { short: 'S', long: ['--suffix'] },
  bzip2: { short: '', long: [] },
  xz: { short: 'STFC', long: ['--suffix', '--threads', '--format', '--check', '--memlimit', '--memlimit-compress', '--memlimit-decompress', '--memory', '--block-size', '--block-list', '--files', '--files0'] },
  zstd: { short: 'oT', long: ['--output', '--threads', '--memory', '--stream-size', '--size-hint', '--adapt', '--rsyncable', '--patch-from', '--filelist', '--output-dir-flat', '--output-dir-mirror'] },
  cpio: { short: 'DIOFHREMC', long: ['--directory', '--file', '--format', '--owner', '--pattern-file', '--rsh-command', '--message', '--io-size', '--block-size'] },
  pax: { short: 'fsbopTUGx', long: [] },
  dpkg: { short: '', long: ['--root', '--admindir', '--instdir', '--log', '--status-fd', '--status-logger', '--pre-invoke', '--post-invoke', '--path-exclude', '--path-include', '--abort-after', '--validate-pkgname', '--validate-trigname', '--validate-archname', '--validate-version'] },
  'dpkg-deb': { short: 'Zz', long: ['--compression', '--compression-level', '--root-owner-group', '--deb-format', '--uniform-compression'] },
  docker: { short: '', long: [] },
  podman: { short: '', long: [] },
};

const POSIX_SHELLS = new Set(['sh', 'bash', 'dash', 'ash', 'zsh', 'ksh', 'mksh']);
const POWERSHELLS = new Set(['powershell', 'pwsh', 'powershell_ise']);

/** A nested command, as the words that carry it, and the dialect it is read with. */
interface Script {
  words: Word[];
  dialect: ShellDialect;
  /** The script could not be read (undecodable -EncodedCommand): anything may happen. */
  opaque?: boolean;
}

/** UTF-16LE text from PowerShell's `-EncodedCommand` base64, or null. Pure (no Buffer). */
function decodeEncodedCommand(b64: string): string | null {
  try {
    const bytes = atob(b64.replace(/\s+/g, ''));
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(bytes.charCodeAt(i) | (bytes.charCodeAt(i + 1) << 8));
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Literal command arguments are executable syntax, unlike an ordinary quoted
 * argument: `sh -c 'rm x'`, `cmd /c del x`, `powershell -Command "Remove-Item x"`,
 * `pwsh -EncodedCommand <base64 UTF-16LE>`. Returns the nested script with
 * its dialect, or undefined.
 */
function shellScript(words: Word[]): Script | undefined {
  const argv = words.map((w) => w.value);
  const program = bin(argv[0] ?? '');
  if (POSIX_SHELLS.has(program)) {
    let commandString = false;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--' || arg === '-') {
        return commandString && words[i + 1] !== undefined ? { words: [words[i + 1]], dialect: 'posix' } : undefined;
      }
      if (!/^[+-]./.test(arg)) {
        return commandString ? { words: [words[i]], dialect: 'posix' } : undefined;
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
  if (program === 'cmd') {
    // cmd [/d /s /q /a /u /v:on /e:on] /c|/k <the rest of the line>
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (/^\/[ck]$/i.test(arg)) {
        const rest = words.slice(i + 1);
        if (rest.length === 0) {return undefined;}
        // One quoted argument is the script; otherwise the remaining words are.
        return { words: rest, dialect: 'cmd' };
      }
      if (!/^\//.test(arg)) {return undefined;}
    }
    return undefined;
  }
  if (POWERSHELLS.has(program)) {
    const valueOpts = /^-(ex|executionpolicy|w|windowstyle|v|version|inputformat|if|outputformat|of|workingdirectory|wd|configurationname|config|psconsolefile|psc|encodedarguments|ea|settingsfile|customPipeName|cwa|commandwithargs|ssh|sshs)/i;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (/^-(c|com|comm|comma|comman|command)$/i.test(arg)) {
        const rest = words.slice(i + 1);
        if (rest.length === 0 || rest[0].value === '-') {return undefined;}
        return { words: rest, dialect: 'powershell' };
      }
      if (/^-(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/i.test(arg)) {
        const decoded = argv[i + 1] !== undefined ? decodeEncodedCommand(argv[i + 1]) : null;
        return decoded === null ? { words: [], dialect: 'powershell', opaque: true } : { words: [{ ...word(decoded), raw: `'${decoded}'` }], dialect: 'powershell' };
      }
      if (/^-(f|file)$/i.test(arg)) {return undefined;}
      if (valueOpts.test(arg)) {
        i++;
        continue;
      }
      if (arg.startsWith('-')) {continue;}
      // A bare argument is the command (pwsh runs a .ps1 file instead).
      if (/\.ps1$/i.test(arg)) {return undefined;}
      return { words: words.slice(i), dialect: 'powershell' };
    }
    return undefined;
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
  texts: Map<string, ShellDialect>;
  dialect: ShellDialect;
  /** The last simple command was a `cd`, whose folder persists. */
  cdChanged?: boolean;
  /** The current simple command takes its input from a pipe (its operands may come from there). */
  piped?: boolean;
}

function joinCwd(cwd: string | null, p: string): string {
  if (IS_ABS.test(p)) {return p;}
  if (cwd === null) {return `**/${p}`;}
  if (cwd === '') {return p;}
  return `${cwd.replace(/[\\/]+$/, '')}/${p}`;
}

/** The operand strings one word stands for: variables substituted, braces expanded. */
function wordPaths(w: Word, scan: Scan): string[] {
  const substituted = w.pattern.replace(new RegExp(`${V_OPEN}([A-Za-z_][A-Za-z0-9_:()]*)${V_CLOSE}`, 'g'), (_m, rawName: string) => {
    const name = rawName.replace(/^env:/i, '');
    if (scan.vars.has(rawName)) {return scan.vars.get(rawName) as string;}
    if (scan.vars.has(name)) {return scan.vars.get(name) as string;}
    const upper = name.toUpperCase();
    // PowerShell `> $null` / `| Out-File $null` is no file.
    if (upper === 'NULL') {return '/dev/null';}
    if ((upper === 'HOME' || upper === 'USERPROFILE') && scan.canon.homeDir) {return scan.canon.homeDir;}
    if ((upper === 'PWD' || upper === 'CD') && scan.cwd !== null) {return scan.cwd === '' ? (scan.canon.workspaceRoot ?? '.') : joinCwd('', scan.cwd);}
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

function dirname(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return at === -1 ? '' : trimmed.slice(0, at);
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

const NULL_DEVICES = new Set(['/dev/null', '-', 'nul', 'NUL', '$null']);

function addWordOps(
  scan: Scan,
  program: string,
  role: CommandPathOp['role'],
  w: Word,
  recursive: boolean | ((joined: string) => boolean),
): string[] {
  const out: string[] = [];
  for (const p of wordPaths(w, scan)) {
    if (!p || NULL_DEVICES.has(p) || /^nul$/i.test(p)) {continue;}
    const joined = joinCwd(scan.cwd, p);
    out.push(...addOp(scan, program, role, w.value, joined, typeof recursive === 'function' ? recursive(joined) : recursive));
  }
  return out;
}

/** The operand could be a folder (or cannot be told): the operation reaches below it. */
const unlessFile = (scan: Scan) => (joined: string): boolean => isDirectory(joined, scan) !== false;

/** The whole tree the command could reach when its operands are unknown (pipeline input, xargs). */
function addUnknownOp(scan: Scan, program: string, role: CommandPathOp['role']): void {
  addOp(scan, program, role, '**', joinCwd(scan.cwd, '**'), true);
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
    /** The destination folder itself is rewritten below (rsync `src/`, `--delete`, xcopy, robocopy). */
    destRecursive?: boolean;
    /** Sources are copied as their contents (xcopy/robocopy): no `dest/<name>`. */
    contents?: boolean;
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
        names.push({ name: basename(m), contents: opts.contents === true || (program === 'rsync' && /[\\/]$/.test(p)), tree });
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
    // Sources whose names are not known here (every source remote: scp,
    // docker cp) may put a tree of any name into a destination folder.
    const unnamed = sources.length === 0 && opts.recursive;
    if (opts.destRecursive) {addOp(scan, program, 'write', dest.value, joined, true);}
    else {addOp(scan, program, 'write', dest.value, joined, (dir !== true || unnamed) && anyTree);}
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

/** `ren OLD NEW` / `Rename-Item OLD NEW`: OLD goes away, `dir(OLD)/NEW` appears. */
function renameOps(scan: Scan, program: string, from: Word | undefined, to: Word | undefined): void {
  if (!from) {return;}
  const olds = addWordOps(scan, program, 'delete', from, unlessFile(scan));
  if (!to) {return;}
  for (const o of olds) {
    const parent = dirname(o);
    for (const nn of wordPaths(to, scan)) {
      if (!nn) {continue;}
      addOp(scan, program, 'write', to.value, IS_ABS.test(nn) ? nn : parent ? `${parent}/${nn}` : joinCwd(scan.cwd, nn), isGlob(o) ? false : kindOf(o, scan) !== 'file');
    }
  }
}

/** An archive extracted into `dest` (default: the working directory) may write anywhere below it. */
function extractInto(scan: Scan, program: string, dest: Word | undefined, absolute = false): void {
  addWordOps(scan, program, 'write', dest ?? DOT, true);
  if (absolute) {addOp(scan, program, 'write', dest?.value ?? '', '**', true);}
}

// ─── PowerShell ─────────────────────────────────────────────────────────────

type PsKind = 'value' | 'switch';
interface PsArgs {
  /** Positional arguments, each a (comma) list of words. */
  pos: Word[][];
  named: Map<string, Word[]>;
  switches: Set<string>;
}

const PS_COMMON: Record<string, PsKind> = {
  erroraction: 'value', warningaction: 'value', informationaction: 'value', progressaction: 'value',
  errorvariable: 'value', warningvariable: 'value', informationvariable: 'value', outvariable: 'value',
  outbuffer: 'value', pipelinevariable: 'value', verbose: 'switch', debug: 'switch', whatif: 'switch', confirm: 'switch',
};
const PS_ITEM: Record<string, PsKind> = {
  path: 'value', literalpath: 'value', filter: 'value', include: 'value', exclude: 'value', credential: 'value',
  stream: 'value', recurse: 'switch', force: 'switch', passthru: 'switch', container: 'switch',
  destination: 'value', newname: 'value', fromsession: 'value', tosession: 'value', usetransaction: 'switch',
};
const PS_CONTENT: Record<string, PsKind> = {
  path: 'value', literalpath: 'value', filepath: 'value', value: 'value', encoding: 'value', filter: 'value',
  include: 'value', exclude: 'value', stream: 'value', credential: 'value', width: 'value', delimiter: 'value',
  totalcount: 'value', tail: 'value', readcount: 'value', inputobject: 'value',
  force: 'switch', passthru: 'switch', nonewline: 'switch', append: 'switch', noclobber: 'switch', asbytestream: 'switch',
  raw: 'switch', wait: 'switch',
};
const PS_NEWITEM: Record<string, PsKind> = {
  path: 'value', name: 'value', itemtype: 'value', type: 'value', value: 'value', target: 'value', credential: 'value',
  force: 'switch', usetransaction: 'switch',
};
const PS_SELECT: Record<string, PsKind> = {
  pattern: 'value', path: 'value', literalpath: 'value', include: 'value', exclude: 'value', encoding: 'value',
  context: 'value', culture: 'value', inputobject: 'value', simplematch: 'switch', casesensitive: 'switch',
  quiet: 'switch', list: 'switch', notmatch: 'switch', allmatches: 'switch', raw: 'switch', noemphasis: 'switch',
};
const PS_ARCHIVE: Record<string, PsKind> = {
  path: 'value', literalpath: 'value', destinationpath: 'value', compressionlevel: 'value',
  force: 'switch', passthru: 'switch', update: 'switch',
};
const PS_LOCATION: Record<string, PsKind> = { path: 'value', literalpath: 'value', stackname: 'value', passthru: 'switch' };

/** PowerShell cmdlet names and aliases → the cmdlet read here. */
const PS_CMDLETS: Record<string, string> = {
  'remove-item': 'remove-item', ri: 'remove-item',
  'move-item': 'move-item', mi: 'move-item',
  'copy-item': 'copy-item', cpi: 'copy-item',
  'rename-item': 'rename-item', rni: 'rename-item',
  'set-content': 'set-content', sc: 'set-content',
  'add-content': 'add-content', ac: 'add-content',
  'clear-content': 'clear-content', clc: 'clear-content',
  'out-file': 'out-file',
  'new-item': 'new-item', ni: 'new-item',
  'get-content': 'get-content', gc: 'get-content',
  'select-string': 'select-string', sls: 'select-string',
  'expand-archive': 'expand-archive',
  'compress-archive': 'compress-archive',
  'set-location': 'set-location', sl: 'set-location', chdir: 'set-location',
  'push-location': 'push-location',
  'pop-location': 'pop-location', popd: 'pop-location',
  'invoke-expression': 'invoke-expression', iex: 'invoke-expression',
};
/** Aliases that are also POSIX or cmd.exe programs: cmdlets only in a PowerShell text. */
const PS_SHARED_ALIASES: Record<string, string> = {
  rm: 'remove-item', del: 'remove-item', erase: 'remove-item', rd: 'remove-item', rmdir: 'remove-item',
  mv: 'move-item', move: 'move-item',
  cp: 'copy-item', copy: 'copy-item',
  ren: 'rename-item', rename: 'rename-item',
  cat: 'get-content', type: 'get-content',
  cd: 'set-location', pushd: 'push-location',
};
/** Option names whose PowerShell spelling marks a cmdlet call in any dialect (`rm -Recurse -Force x`). */
const PS_PARAM_NAMES = Object.keys({ ...PS_COMMON, ...PS_ITEM, ...PS_CONTENT, ...PS_NEWITEM, ...PS_SELECT, ...PS_ARCHIVE, ...PS_LOCATION });

function looksPowerShell(args: Word[]): boolean {
  return args.some((w) => {
    const m = /^-([A-Za-z]{3,})(?::|$)/.exec(w.value);
    if (!m) {return false;}
    const k = m[1].toLowerCase();
    return PS_PARAM_NAMES.some((name) => name.startsWith(k));
  });
}

/** Parse cmdlet arguments: `-Name value`, `-Name:value`, prefixes (`-Rec`), switches, comma lists. */
function psParse(args: Word[], params: Record<string, PsKind>): PsArgs {
  const all: Record<string, PsKind> = { ...PS_COMMON, ...params };
  const names = Object.keys(all);
  const resolve = (name: string): string | null => {
    const k = name.toLowerCase();
    if (all[k]) {return k;}
    const hits = names.filter((x) => x.startsWith(k));
    return hits.length === 1 ? hits[0] : null;
  };
  const pos: Word[][] = [];
  const named = new Map<string, Word[]>();
  const switches = new Set<string>();
  // `a,b` and `a, b` are one list whatever shell carried the text here.
  args = args.flatMap((w) => {
    if (!w.pattern.includes(',') || w.value.startsWith('-')) {return [w];}
    const pats = w.pattern.split(',');
    const shown = (pattern: string) =>
      pattern.split(B_OPEN).join('{').split(B_CLOSE).join('}').split(B_COMMA).join(',').replace(new RegExp(`${V_OPEN}([^${V_CLOSE}]*)${V_CLOSE}`, 'g'), '$$$1');
    const parts = pats.map((pattern) => ({ value: shown(pattern), pattern, raw: w.raw, listSep: true })).filter((x) => x.pattern !== '');
    if (parts.length === 0) {return [];}
    parts[parts.length - 1].listSep = w.listSep === true || w.pattern.endsWith(',');
    return parts;
  });
  let i = 0;
  const takeList = (): Word[] => {
    const list: Word[] = [];
    while (i < args.length) {
      const w = args[i++];
      list.push(w);
      if (!w.listSep) {break;}
    }
    return list;
  };
  while (i < args.length) {
    const w = args[i];
    if (w.value === '--%') {break;}
    const m = /^-([A-Za-z][A-Za-z0-9]*)(?::(.*))?$/.exec(w.value);
    if (m) {
      const full = resolve(m[1]);
      // An unknown parameter is taken as a switch: its neighbour stays an operand (more is checked, not less).
      const kind: PsKind = full ? all[full] : 'switch';
      const key = full ?? m[1].toLowerCase();
      i++;
      if (m[2] !== undefined) {
        named.set(key, [...(named.get(key) ?? []), tail(w, w.value.length - m[2].length)]);
        continue;
      }
      if (kind === 'switch') {
        switches.add(key);
        continue;
      }
      named.set(key, [...(named.get(key) ?? []), ...takeList()]);
      continue;
    }
    pos.push(takeList());
  }
  return { pos, named, switches };
}

const psFirst = (a: PsArgs, ...keys: string[]): Word[] | undefined => {
  for (const k of keys) {
    const v = a.named.get(k);
    if (v?.length) {return v;}
  }
  return undefined;
};

function cmdletOps(cmdlet: string, args: Word[], scan: Scan): void {
  switch (cmdlet) {
    case 'remove-item':
    case 'clear-content': {
      const a = psParse(args, cmdlet === 'remove-item' ? PS_ITEM : PS_CONTENT);
      const paths = psFirst(a, 'path', 'literalpath') ?? a.pos[0] ?? [];
      const role = cmdlet === 'remove-item' ? 'delete' : 'write';
      if (paths.length === 0) {
        if (scan.piped) {addUnknownOp(scan, cmdlet, role);}
        return;
      }
      const recurse = a.switches.has('recurse');
      for (const w of paths) {addWordOps(scan, cmdlet, role, w, cmdlet === 'remove-item' ? (recurse ? true : unlessFile(scan)) : false);}
      return;
    }
    case 'move-item':
    case 'copy-item': {
      const a = psParse(args, PS_ITEM);
      const sources = psFirst(a, 'path', 'literalpath') ?? a.pos[0] ?? [];
      const dest = psFirst(a, 'destination')?.[0] ?? (psFirst(a, 'path', 'literalpath') ? a.pos[0]?.[0] : a.pos[1]?.[0]) ?? DOT;
      if (sources.length === 0) {
        if (scan.piped) {addUnknownOp(scan, cmdlet, cmdlet === 'move-item' ? 'delete' : 'read');}
        addWordOps(scan, cmdlet, 'write', dest, true);
        return;
      }
      transfer(scan, cmdlet, sources, dest, {
        sourceRole: cmdlet === 'move-item' ? 'delete' : 'read',
        recursive: cmdlet === 'move-item' || a.switches.has('recurse'),
      });
      return;
    }
    case 'rename-item': {
      const a = psParse(args, PS_ITEM);
      const from = (psFirst(a, 'path', 'literalpath') ?? a.pos[0])?.[0];
      const to = psFirst(a, 'newname')?.[0] ?? (psFirst(a, 'path', 'literalpath') ? a.pos[0]?.[0] : a.pos[1]?.[0]);
      if (!from && scan.piped) {addUnknownOp(scan, cmdlet, 'delete');}
      renameOps(scan, cmdlet, from, to);
      return;
    }
    case 'set-content':
    case 'add-content':
    case 'out-file': {
      const a = psParse(args, PS_CONTENT);
      const paths = psFirst(a, 'path', 'literalpath', 'filepath') ?? a.pos[0] ?? [];
      if (paths.length === 0) {
        if (scan.piped && cmdlet !== 'out-file') {addUnknownOp(scan, cmdlet, 'write');}
        return;
      }
      for (const w of paths) {addWordOps(scan, cmdlet, 'write', w, false);}
      return;
    }
    case 'new-item': {
      const a = psParse(args, PS_NEWITEM);
      const paths = psFirst(a, 'path') ?? a.pos[0] ?? [DOT];
      const name = psFirst(a, 'name')?.[0];
      const itemType = (psFirst(a, 'itemtype', 'type')?.[0]?.value ?? '').toLowerCase();
      const targets = psFirst(a, 'target', 'value') ?? [];
      const full: Word[] = [];
      for (const p of paths) {
        if (!name) {
          full.push(p);
          continue;
        }
        for (const dir of wordPaths(p, scan)) {
          for (const nn of wordPaths(name, scan)) {full.push(word(`${dir.replace(/[\\/]+$/, '')}/${nn}`, `${p.raw}\\${name.raw}`));}
        }
      }
      if (['symboliclink', 'hardlink', 'junction'].includes(itemType) && targets.length) {
        for (const f of full) {
          transfer(scan, cmdlet, targets, f, { sourceRole: 'write', recursive: false, noTargetDir: true, symlink: itemType !== 'hardlink' });
        }
        return;
      }
      for (const f of full) {addWordOps(scan, cmdlet, 'write', f, false);}
      return;
    }
    case 'get-content': {
      const a = psParse(args, PS_CONTENT);
      const paths = psFirst(a, 'path', 'literalpath') ?? a.pos[0] ?? [];
      if (paths.length === 0) {
        if (scan.piped) {addUnknownOp(scan, cmdlet, 'read');}
        return;
      }
      for (const w of paths) {addWordOps(scan, cmdlet, 'read', w, false);}
      return;
    }
    case 'select-string': {
      const a = psParse(args, PS_SELECT);
      const paths = psFirst(a, 'path', 'literalpath') ?? (psFirst(a, 'pattern') ? a.pos[0] : a.pos[1]) ?? [];
      if (paths.length === 0) {
        if (scan.piped) {addUnknownOp(scan, cmdlet, 'read');}
        return;
      }
      for (const w of paths) {addWordOps(scan, cmdlet, 'read', w, false);}
      return;
    }
    case 'expand-archive': {
      const a = psParse(args, PS_ARCHIVE);
      const src = (psFirst(a, 'path', 'literalpath') ?? a.pos[0])?.[0];
      const dest = psFirst(a, 'destinationpath')?.[0] ?? (psFirst(a, 'path', 'literalpath') ? a.pos[0]?.[0] : a.pos[1]?.[0]);
      if (src) {addWordOps(scan, cmdlet, 'read', src, false);}
      if (dest) {
        extractInto(scan, cmdlet, dest);
        return;
      }
      // Without a destination the archive unpacks into `./<name>` next to the working directory.
      for (const s of src ? wordPaths(src, scan) : ['**']) {
        extractInto(scan, cmdlet, word(`${basename(s).replace(/\.zip$/i, '') || '**'}`, src?.raw ?? ''));
      }
      return;
    }
    case 'compress-archive': {
      const a = psParse(args, PS_ARCHIVE);
      const sources = psFirst(a, 'path', 'literalpath') ?? a.pos[0] ?? [];
      const dest = psFirst(a, 'destinationpath')?.[0] ?? (psFirst(a, 'path', 'literalpath') ? a.pos[0]?.[0] : a.pos[1]?.[0]);
      for (const w of sources) {addWordOps(scan, cmdlet, 'read', w, true);}
      if (sources.length === 0 && scan.piped) {addUnknownOp(scan, cmdlet, 'read');}
      if (dest) {addWordOps(scan, cmdlet, 'write', dest, false);}
      return;
    }
    case 'set-location':
    case 'push-location': {
      const a = psParse(args, PS_LOCATION);
      const target = (psFirst(a, 'path', 'literalpath') ?? a.pos[0])?.[0];
      changeDirectory(scan, target);
      return;
    }
    case 'pop-location':
      scan.cwd = null;
      scan.cdChanged = true;
      return;
    case 'invoke-expression': {
      const a = psParse(args, { command: 'value' });
      const text = (psFirst(a, 'command') ?? a.pos[0])?.[0];
      if (text) {
        const value = text.value;
        if (!scan.texts.has(value)) {scan.texts.set(value, 'powershell');}
      }
      return;
    }
    default:
      return;
  }
}

// ─── cmd.exe builtins ───────────────────────────────────────────────────────

const CMD_BUILTINS = new Set(['del', 'erase', 'rd', 'move', 'copy', 'xcopy', 'robocopy', 'mklink', 'ren', 'findstr']);
/** robocopy options whose following words are option values, not paths. */
const ROBOCOPY_LISTS = new Set(['xd', 'xf', 'xa', 'ia', 'xc', 'xn', 'xo', 'xx', 'xl', 'xj', 'xjd', 'xjf']);

interface CmdArgs {
  pos: Word[];
  switches: Set<string>;
  values: Map<string, Word>;
}

/** Split cmd.exe arguments into `/x` switches (`/x:value`, `/x+:value`) and operands. */
function cmdParse(args: Word[], listSwitches: Set<string> = new Set()): CmdArgs {
  const pos: Word[] = [];
  const switches = new Set<string>();
  const values = new Map<string, Word>();
  let skipping = false;
  for (const w of args) {
    const m = /^\/(-?[A-Za-z][A-Za-z0-9]*)(?:(\+)?:(.*))?$/.exec(w.value);
    if (m && !/[\\/]/.test(m[1])) {
      const key = m[1].toLowerCase();
      switches.add(key);
      if (m[3] !== undefined) {values.set(key, tail(w, w.value.length - m[3].length));}
      skipping = listSwitches.has(key);
      continue;
    }
    if (skipping) {continue;}
    if (w.value === '+') {continue;}
    pos.push(w);
  }
  return { pos, switches, values };
}

function cmdBuiltinOps(program: string, args: Word[], scan: Scan): void {
  switch (program) {
    case 'del':
    case 'erase': {
      const a = cmdParse(args);
      // `del folder` removes every file inside it; `/s` reaches the subfolders too.
      for (const w of a.pos) {addWordOps(scan, program, 'delete', w, a.switches.has('s') ? true : unlessFile(scan));}
      return;
    }
    case 'rd':
    case 'rmdir': {
      const a = cmdParse(args);
      for (const w of a.pos) {addWordOps(scan, program, 'delete', w, a.switches.has('s'));}
      return;
    }
    case 'move':
    case 'copy': {
      const a = cmdParse(args);
      if (a.pos.length === 0) {return;}
      const sources = a.pos.length === 1 ? a.pos : a.pos.slice(0, -1);
      const dest = a.pos.length === 1 ? DOT : a.pos[a.pos.length - 1];
      transfer(scan, program, sources, dest, { sourceRole: program === 'move' ? 'delete' : 'read', recursive: program === 'move' });
      return;
    }
    case 'xcopy': {
      const a = cmdParse(args);
      if (a.pos.length === 0) {return;}
      // xcopy copies the CONTENTS of a folder into the destination.
      transfer(scan, program, [a.pos[0]], a.pos[1] ?? DOT, { sourceRole: 'read', recursive: true, destRecursive: true, contents: true });
      return;
    }
    case 'robocopy': {
      const a = cmdParse(args, ROBOCOPY_LISTS);
      if (a.pos.length === 0) {return;}
      const moves = a.switches.has('mov') || a.switches.has('move');
      transfer(scan, program, [a.pos[0]], a.pos[1], { sourceRole: moves ? 'delete' : 'read', recursive: true, destRecursive: true, contents: true });
      for (const key of ['log', 'unilog']) {
        const v = a.values.get(key);
        if (v) {addWordOps(scan, program, 'write', v, false);}
      }
      return;
    }
    case 'mklink': {
      const a = cmdParse(args);
      if (a.pos.length < 2) {return;}
      const [link, target] = a.pos;
      transfer(scan, program, [target], link, { sourceRole: 'write', recursive: false, noTargetDir: true, symlink: !a.switches.has('h') });
      return;
    }
    case 'ren':
    case 'rename': {
      const a = cmdParse(args);
      renameOps(scan, program, a.pos[0], a.pos[1]);
      return;
    }
    case 'type':
    case 'more': {
      const a = cmdParse(args);
      for (const w of a.pos) {addWordOps(scan, program, 'read', w, false);}
      return;
    }
    case 'findstr': {
      const a = cmdParse(args);
      const g = a.values.get('g');
      if (g) {addWordOps(scan, program, 'read', g, false);}
      const files = a.switches.has('c') || a.switches.has('g') ? a.pos : a.pos.slice(1);
      for (const w of files) {
        if (a.switches.has('s')) {
          for (const p of wordPaths(w, scan)) {if (p) {addOp(scan, program, 'read', w.value, joinCwd(scan.cwd, IS_ABS.test(p) ? p : `**/${p}`), false);}}
        } else {addWordOps(scan, program, 'read', w, false);}
      }
      return;
    }
    default:
      return;
  }
}

// ─── Archives ───────────────────────────────────────────────────────────────

const COMPRESSORS: Record<string, { suffix: string; decompress?: boolean; cat?: boolean }> = {
  gzip: { suffix: '.gz' }, gunzip: { suffix: '.gz', decompress: true }, zcat: { suffix: '.gz', cat: true }, gzcat: { suffix: '.gz', cat: true },
  bzip2: { suffix: '.bz2' }, bunzip2: { suffix: '.bz2', decompress: true }, bzcat: { suffix: '.bz2', cat: true },
  xz: { suffix: '.xz' }, unxz: { suffix: '.xz', decompress: true }, xzcat: { suffix: '.xz', cat: true }, lzma: { suffix: '.lzma' }, unlzma: { suffix: '.lzma', decompress: true },
  zstd: { suffix: '.zst' }, unzstd: { suffix: '.zst', decompress: true }, zstdcat: { suffix: '.zst', cat: true },
  lz4: { suffix: '.lz4' }, unlz4: { suffix: '.lz4', decompress: true }, lz4cat: { suffix: '.lz4', cat: true },
  compress: { suffix: '.Z' }, uncompress: { suffix: '.Z', decompress: true },
};

function archiveOps(program: string, args: Word[], scan: Scan): boolean {
  switch (program) {
    case 'tar':
    case 'gtar':
    case 'bsdtar': {
      // Old-style `tar xzf file` → `-xzf`.
      const a0 = args[0];
      const normalized = a0 && /^[A-Za-z]+$/.test(a0.value) ? [word(`-${a0.value}`, a0.raw), ...args.slice(1)] : args;
      const spec = PROGRAM_VALUES.tar;
      const a = parseArgs(normalized, spec.short, spec.long);
      const has = (...f: string[]) => f.some((x) => a.flags.has(x));
      const extract = has('x', '--extract', '--get');
      const create = has('c', '--create', 'r', 'u', 'A', '--append', '--update', '--concatenate', '--catenate');
      const toStdout = has('O', '--to-stdout');
      const archive = a.values.get('-f') ?? a.values.get('--file');
      const dirs = [...(a.values.get('-C') ?? []), ...(a.values.get('--directory') ?? [])];
      if (create) {
        for (const w of archive ?? []) {addWordOps(scan, program, 'write', w, false);}
        for (const w of a.pos) {
          for (const p of wordPaths(w, scan)) {
            if (!p) {continue;}
            const base = dirs.length ? wordPaths(dirs[dirs.length - 1], scan)[0] ?? '**' : null;
            const joined = base === null ? joinCwd(scan.cwd, p) : IS_ABS.test(p) ? p : joinCwd(scan.cwd, `${base.replace(/[\\/]+$/, '')}/${p}`);
            addOp(scan, program, 'read', w.value, joined, true);
          }
        }
        for (const key of ['-T', '--files-from', '-X', '--exclude-from']) {for (const w of a.values.get(key) ?? []) {addWordOps(scan, program, 'read', w, false);}}
        return true;
      }
      for (const w of archive ?? []) {addWordOps(scan, program, 'read', w, false);}
      if (extract && !toStdout) {
        const absolute = has('P', '--absolute-names');
        if (dirs.length) {for (const d of dirs) {extractInto(scan, program, d, absolute);}}
        else {extractInto(scan, program, undefined, absolute);}
      }
      return true;
    }
    case 'unzip': {
      const xi = args.findIndex((w) => w.value === '-x');
      const a = parseArgs(args, 'dP');
      const before = parseArgs(xi === -1 ? args : args.slice(0, xi), 'dP');
      const listOnly = ['l', 't', 'z', 'v', 'p', 'c'].some((f) => a.flags.has(f));
      if (before.pos[0]) {addWordOps(scan, program, 'read', before.pos[0], false);}
      if (!listOnly) {extractInto(scan, program, a.values.get('-d')?.[0]);}
      return true;
    }
    case '7z':
    case '7za':
    case '7zr':
    case '7zz': {
      const cmd = args[0]?.value.toLowerCase();
      const rest = args.slice(1);
      const pos = rest.filter((w) => !w.value.startsWith('-'));
      const out = rest.find((w) => /^-o./.test(w.value));
      if (cmd === 'x' || cmd === 'e') {
        if (pos[0]) {addWordOps(scan, program, 'read', pos[0], false);}
        extractInto(scan, program, out ? tail(out, 2) : undefined);
        return true;
      }
      if (cmd === 'a' || cmd === 'u' || cmd === 'd' || cmd === 'rn') {
        if (pos[0]) {addWordOps(scan, program, 'write', pos[0], false);}
        if (cmd !== 'd' && cmd !== 'rn') {for (const w of pos.slice(1)) {addWordOps(scan, program, 'read', w, true);}}
        return true;
      }
      if (pos[0]) {addWordOps(scan, program, 'read', pos[0], false);}
      return true;
    }
    case 'zip': {
      const spec = PROGRAM_VALUES.zip;
      const a = parseArgs(args, spec.short, spec.long);
      if (a.pos.length === 0) {return true;}
      addWordOps(scan, program, 'write', a.pos[0], false);
      if (a.flags.has('d')) {return true;}
      const role = a.flags.has('m') ? 'delete' : 'read';
      for (const w of a.pos.slice(1)) {addWordOps(scan, program, role, w, a.flags.has('r'));}
      return true;
    }
    case 'cpio': {
      const spec = PROGRAM_VALUES.cpio;
      const a = parseArgs(args, spec.short, spec.long);
      const file = a.values.get('-F') ?? a.values.get('--file') ?? [];
      if (a.flags.has('i') || a.flags.has('--extract')) {
        for (const w of [...file, ...(a.values.get('-I') ?? [])]) {addWordOps(scan, program, 'read', w, false);}
        if (!a.flags.has('t') && !a.flags.has('--list')) {extractInto(scan, program, (a.values.get('-D') ?? a.values.get('--directory'))?.[0]);}
      } else if (a.flags.has('p') || a.flags.has('--pass-through')) {
        if (a.pos[0]) {extractInto(scan, program, a.pos[0]);}
      } else {
        for (const w of [...file, ...(a.values.get('-O') ?? [])]) {addWordOps(scan, program, 'write', w, false);}
      }
      return true;
    }
    case 'pax': {
      const spec = PROGRAM_VALUES.pax;
      const a = parseArgs(args, spec.short, spec.long);
      const read = a.flags.has('r');
      const write = a.flags.has('w');
      const file = a.values.get('-f') ?? [];
      if (read && write) {
        for (const w of a.pos.slice(0, -1)) {addWordOps(scan, program, 'read', w, true);}
        if (a.pos.length) {extractInto(scan, program, a.pos[a.pos.length - 1]);}
      } else if (read) {
        for (const w of file) {addWordOps(scan, program, 'read', w, false);}
        extractInto(scan, program, undefined);
      } else if (write) {
        for (const w of file) {addWordOps(scan, program, 'write', w, false);}
        for (const w of a.pos) {addWordOps(scan, program, 'read', w, true);}
      } else {
        for (const w of file) {addWordOps(scan, program, 'read', w, false);}
      }
      return true;
    }
    case 'unrar': {
      const cmd = args[0]?.value.toLowerCase();
      const pos = args.slice(1).filter((w) => !w.value.startsWith('-'));
      if (pos[0]) {addWordOps(scan, program, 'read', pos[0], false);}
      if (cmd === 'x' || cmd === 'e') {
        const last = pos[pos.length - 1];
        extractInto(scan, program, pos.length > 1 && last && /[\\/]$/.test(last.value) ? last : undefined);
      }
      return true;
    }
    case 'jar': {
      const a0 = args[0]?.value ?? '';
      const letters = a0.replace(/^-+/, '').toLowerCase();
      const long = args.map((w) => w.value);
      const extract = long.includes('--extract') || (!a0.startsWith('--') && /x/.test(letters));
      const create = long.includes('--create') || long.includes('--update') || (!a0.startsWith('--') && /^[cu]/.test(letters));
      const fileIdx = long.findIndex((v) => v === '--file' || v === '-f');
      const file = fileIdx >= 0 ? args[fileIdx + 1] : /f/.test(letters) && !a0.startsWith('--') ? args[1] : undefined;
      const dirs = args.flatMap((w, i) => (w.value === '-C' && args[i + 1] ? [args[i + 1]] : []));
      if (create) {
        if (file) {addWordOps(scan, program, 'write', file, false);}
        return true;
      }
      if (extract) {
        if (file) {addWordOps(scan, program, 'read', file, false);}
        if (dirs.length) {for (const d of dirs) {extractInto(scan, program, d);}}
        else {extractInto(scan, program, undefined);}
      } else if (file) {addWordOps(scan, program, 'read', file, false);}
      return true;
    }
    case 'ar': {
      const letters = (args[0]?.value ?? '').replace(/^-/, '');
      const pos = args.slice(1).filter((w) => !w.value.startsWith('-'));
      if (/x/.test(letters)) {
        if (pos[0]) {addWordOps(scan, program, 'read', pos[0], false);}
        extractInto(scan, program, undefined);
      } else if (/[rq]/.test(letters)) {
        if (pos[0]) {addWordOps(scan, program, 'write', pos[0], false);}
        for (const w of pos.slice(1)) {addWordOps(scan, program, 'read', w, false);}
      } else if (pos[0]) {addWordOps(scan, program, 'read', pos[0], false);}
      return true;
    }
    case 'dpkg':
    case 'dpkg-deb': {
      const spec = PROGRAM_VALUES[program];
      const a = parseArgs(args, spec.short, spec.long);
      if (['x', 'X', '--extract', '--vextract', '--raw-extract', 'R'].some((f) => a.flags.has(f))) {
        if (a.pos[0]) {addWordOps(scan, program, 'read', a.pos[0], false);}
        if (a.pos[1]) {extractInto(scan, program, a.pos[1]);}
      }
      return true;
    }
    case 'docker':
    case 'podman': {
      if (args[0]?.value !== 'cp') {return true;}
      const a = parseArgs(args.slice(1), '', []);
      if (a.pos.length < 2) {return true;}
      const local = (w: Word) => !/^[^/\\]*:/.test(w.value) || /^[A-Za-z]:[\\/]/.test(w.value);
      const last = a.pos[a.pos.length - 1];
      transfer(scan, `${program} cp`, a.pos.slice(0, -1).filter(local), local(last) ? last : undefined, { sourceRole: 'read', recursive: true });
      return true;
    }
    default: {
      const c = COMPRESSORS[program];
      if (!c) {return false;}
      const spec = PROGRAM_VALUES[program] ?? PROGRAM_VALUES.gzip;
      const a = parseArgs(args, spec.short, spec.long);
      const has = (...f: string[]) => f.some((x) => a.flags.has(x));
      const decompress = c.decompress || has('d', '--decompress', '--uncompress');
      const stdout = c.cat || has('c', '--stdout', '--to-stdout');
      const listOnly = has('t', '--test', 'l', '--list');
      const keep = has('k', '--keep');
      const recursive = has('r', '--recursive');
      const outFile = (a.values.get('-o') ?? a.values.get('--output'))?.[0];
      if (outFile) {addWordOps(scan, program, 'write', outFile, false);}
      for (const w of a.pos) {
        for (const p of wordPaths(w, scan)) {
          if (!p || p === '-') {continue;}
          const joined = joinCwd(scan.cwd, p);
          addOp(scan, program, 'read', w.value, joined, recursive);
          if (recursive && isDirectory(joined, scan) !== false) {
            addOp(scan, program, 'write', w.value, joined, true);
            continue;
          }
          // Printing to stdout, testing or listing changes nothing on disk.
          if (stdout || listOnly) {continue;}
          if (!keep) {addOp(scan, program, 'delete', w.value, joined, false);}
          if (outFile) {continue;}
          if (decompress) {
            const stripped = p.replace(/\.(gz|bz2|xz|lzma|zst|lz4|Z|tgz|tbz2?|txz)$/i, (m) => (/^\.t/i.test(m) ? '.tar' : ''));
            if (stripped !== p) {addOp(scan, program, 'write', w.value, joinCwd(scan.cwd, stripped), false);}
          } else {addOp(scan, program, 'write', w.value, `${joined}${c.suffix}`, false);}
        }
      }
      return true;
    }
  }
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Programs that print or search the files named: every operand is a read. */
const READ_ALL = new Set(['cat', 'tac', 'less', 'more', 'most', 'head', 'tail', 'nl', 'od', 'xxd', 'hexdump', 'strings', 'bat', 'base64', 'base32', 'cut', 'sort', 'uniq', 'paste', 'diff', 'cmp', 'split', 'source', '.']);

function readOps(program: string, args: Word[], scan: Scan): boolean {
  if (READ_ALL.has(program)) {
    const spec = PROGRAM_VALUES[program] ?? { short: '', long: [] };
    const a = parseArgs(args, spec.short, spec.long);
    // `less +F`, `tail +2`: old-style options.
    for (const w of a.pos) {if (!/^\+/.test(w.value)) {addWordOps(scan, program, 'read', w, false);}}
    return true;
  }
  switch (program) {
    case 'grep':
    case 'egrep':
    case 'fgrep':
    case 'rg': {
      const spec = PROGRAM_VALUES[program === 'rg' ? 'rg' : 'grep'];
      const a = parseArgs(args, spec.short, spec.long);
      const patternGiven = ['-e', '-f', '--regexp', '--file'].some((k) => a.values.has(k));
      const files = patternGiven ? a.pos : a.pos.slice(1);
      const recursive = program === 'rg' || ['r', 'R', '--recursive', '--dereference-recursive'].some((f) => a.flags.has(f));
      for (const w of a.values.get('-f') ?? a.values.get('--file') ?? []) {addWordOps(scan, program, 'read', w, false);}
      if (files.length === 0) {
        // `grep -r x` and `rg x` search the working directory; without -r grep reads its input.
        if (recursive && !scan.piped) {addWordOps(scan, program, 'read', DOT, true);}
        return true;
      }
      for (const w of files) {addWordOps(scan, program, 'read', w, recursive ? unlessFile(scan) : false);}
      return true;
    }
    case 'awk':
    case 'gawk':
    case 'mawk':
    case 'nawk': {
      const spec = PROGRAM_VALUES.awk;
      const a = parseArgs(args, spec.short, spec.long);
      for (const w of a.values.get('-f') ?? a.values.get('--file') ?? []) {addWordOps(scan, program, 'read', w, false);}
      const files = a.values.has('-f') || a.values.has('--file') ? a.pos : a.pos.slice(1);
      for (const w of files) {if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.value)) {addWordOps(scan, program, 'read', w, false);}}
      return true;
    }
    case 'jq': {
      // `--arg name value`, `--argjson name value`, `--slurpfile name file`, `--rawfile name file` take two words.
      const rest: Word[] = [];
      for (let i = 0; i < args.length; i++) {
        const v = args[i].value;
        if (v === '--arg' || v === '--argjson') {
          i += 2;
          continue;
        }
        if (v === '--slurpfile' || v === '--rawfile') {
          if (args[i + 2]) {addWordOps(scan, program, 'read', args[i + 2], false);}
          i += 2;
          continue;
        }
        rest.push(args[i]);
      }
      const spec = PROGRAM_VALUES.jq;
      const a = parseArgs(rest, spec.short, spec.long);
      const scripted = a.values.has('-f') || a.values.has('--from-file');
      for (const w of a.values.get('-f') ?? a.values.get('--from-file') ?? []) {addWordOps(scan, program, 'read', w, false);}
      for (const w of a.pos.slice(scripted ? 0 : 1)) {addWordOps(scan, program, 'read', w, false);}
      return true;
    }
    case 'yq': {
      const spec = PROGRAM_VALUES.yq;
      const rest = args[0] && /^(eval|e|eval-all|ea)$/.test(args[0].value) ? args.slice(1) : args;
      const a = parseArgs(rest, spec.short, spec.long);
      const inPlace = a.flags.has('i') || a.flags.has('--inplace');
      const scripted = a.values.has('--from-file') || a.values.has('-f') || a.values.has('--expression');
      const files = scripted || a.pos.length === 1 ? a.pos : a.pos.slice(1);
      for (const w of files) {addWordOps(scan, program, inPlace ? 'write' : 'read', w, false);}
      return true;
    }
    case 'openssl': {
      const reads = new Set(['-in', '-inkey', '-CAfile', '-cert', '-key', '-CA', '-CAkey', '-signkey', '-extfile', '-config', '-certfile', '-verify', '-prvkey', '-pubin', '-rand', '-CApath']);
      const writes = new Set(['-out', '-keyout', '-outform-file', '-writerand']);
      for (let i = 0; i < args.length - 1; i++) {
        const v = args[i].value;
        if (reads.has(v) && !args[i + 1].value.startsWith('-')) {addWordOps(scan, program, 'read', args[++i], false);}
        else if (writes.has(v)) {addWordOps(scan, program, 'write', args[++i], false);}
        else if (/^-pass(in|out)$/.test(v)) {
          const spec = args[++i];
          if (/^file:/.test(spec.value)) {addWordOps(scan, program, v === '-passin' ? 'read' : 'write', tail(spec, 5), false);}
        }
      }
      return true;
    }
    case 'ssh-keygen': {
      const spec = PROGRAM_VALUES['ssh-keygen'];
      const a = parseArgs(args, spec.short, spec.long);
      const files = a.values.get('-f') ?? [];
      const readOnly = ['y', 'l', 'e', 'B', 'F', 'Q'].some((f) => a.flags.has(f));
      for (const w of files) {
        addWordOps(scan, program, 'read', w, false);
        if (!readOnly) {addWordOps(scan, program, 'write', w, false);}
      }
      return true;
    }
    case 'curl': {
      const spec = PROGRAM_VALUES.curl;
      const a = parseArgs(args, spec.short, spec.long);
      const each = (keys: string[], fn: (w: Word) => void) => {for (const k of keys) {for (const w of a.values.get(k) ?? []) {fn(w);}}};
      each(['-o', '--output', '-D', '--dump-header', '-c', '--cookie-jar', '--trace', '--trace-ascii', '--stderr'], (w) => addWordOps(scan, program, 'write', w, false));
      each(['-T', '--upload-file', '-K', '--config', '--cacert', '--cert', '-E', '--key', '--netrc-file'], (w) => addWordOps(scan, program, 'read', w, false));
      // `-d @file`, `--data-urlencode name@file`, `-F field=@file;type=text/plain`: the file is read
      // (`--data-raw` never reads a file).
      each(['-d', '--data', '--data-binary', '--data-ascii', '--json'], (w) => {
        const m = /^@(.+)$/.exec(w.value);
        if (m) {addWordOps(scan, program, 'read', tail(w, w.value.length - m[1].length), false);}
      });
      each(['--data-urlencode'], (w) => {
        const m = /^[^=@]*@(.+)$/.exec(w.value);
        if (m) {addWordOps(scan, program, 'read', tail(w, w.value.length - m[1].length), false);}
      });
      each(['-F', '--form'], (w) => {
        const m = /^[^=]*=[@<](.*)$/.exec(w.value);
        if (!m) {return;}
        const t = tail(w, w.value.length - m[1].length);
        const cut = t.value.indexOf(';');
        addWordOps(scan, program, 'read', cut === -1 ? t : { ...t, value: t.value.slice(0, cut), pattern: t.pattern.split(';')[0] }, false);
      });
      each(['-b', '--cookie'], (w) => {if (!w.value.includes('=')) {addWordOps(scan, program, 'read', w, false);}});
      return true;
    }
    case 'wget': {
      const spec = PROGRAM_VALUES.wget;
      const a = parseArgs(args, spec.short, spec.long);
      const each = (keys: string[], fn: (w: Word) => void) => {for (const k of keys) {for (const w of a.values.get(k) ?? []) {fn(w);}}};
      each(['-O', '--output-document', '-o', '--output-file', '-a', '--append-output', '--save-cookies', '--warc-file'], (w) => addWordOps(scan, program, 'write', w, false));
      each(['-i', '--input-file', '--post-file', '--body-file', '--load-cookies', '--certificate', '--private-key', '--ca-certificate'], (w) => addWordOps(scan, program, 'read', w, false));
      each(['-P', '--directory-prefix'], (w) => addWordOps(scan, program, 'write', w, true));
      return true;
    }
    case 'scp': {
      const spec = PROGRAM_VALUES.scp;
      const a = parseArgs(args, spec.short, spec.long);
      if (a.pos.length < 2) {return true;}
      const local = (w: Word) => !/^[^/\\]*:/.test(w.value) || /^[A-Za-z]:[\\/]/.test(w.value);
      const last = a.pos[a.pos.length - 1];
      transfer(scan, program, a.pos.slice(0, -1).filter(local), local(last) ? last : undefined, { sourceRole: 'read', recursive: a.flags.has('r') });
      return true;
    }
    default:
      return false;
  }
}

/** The path operations of one simple command (wrappers already stripped). */
function argvOps(words: Word[], scan: Scan): void {
  if (words.length === 0) {return;}
  const program = bin(words[0].value);
  const args = words.slice(1);
  const spec = PROGRAM_VALUES[program];
  // PowerShell cmdlets by name in any dialect; shared aliases (rm, del, cat,
  // type, copy, move) in a PowerShell text or with PowerShell-style options.
  const cmdlet =
    PS_CMDLETS[program] ??
    (PS_SHARED_ALIASES[program] && (scan.dialect === 'powershell' || looksPowerShell(args)) ? PS_SHARED_ALIASES[program] : undefined);
  if (cmdlet) {
    cmdletOps(cmdlet, args, scan);
    return;
  }
  if (CMD_BUILTINS.has(program) || (program === 'rmdir' && args.some((w) => /^\/[sq]$/i.test(w.value))) || ((program === 'type' || program === 'more') && scan.dialect === 'cmd')) {
    cmdBuiltinOps(program, args, scan);
    return;
  }
  if (program === 'more') {
    readOps(program, args, scan);
    return;
  }
  if (archiveOps(program, args, scan) || readOps(program, args, scan)) {return;}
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
      const dest = t ? t[t.length - 1] : a.pos.length === 1 && program === 'ln' ? DOT : a.pos[a.pos.length - 1];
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
      if (!inPlace && program === 'perl') {return;}
      const a = parseArgs(args, program === 'perl' ? 'eE' : 'efl', ['--expression', '--file', '--line-length']);
      const scripted = ['-e', '-E', '-f', '--expression', '--file'].some((k) => a.values.has(k));
      for (const w of a.values.get('-f') ?? a.values.get('--file') ?? []) {if (program !== 'perl') {addWordOps(scan, program, 'read', w, false);}}
      for (const w of scripted ? a.pos : a.pos.slice(1)) {addWordOps(scan, program, inPlace ? 'write' : 'read', w, false);}
      return;
    }
    case 'dd': {
      for (const w of args) {
        if (w.value.startsWith('of=')) {addWordOps(scan, program, 'write', tail(w, 3), false);}
        else if (w.value.startsWith('if=')) {addWordOps(scan, program, 'read', tail(w, 3), false);}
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
          const probe: Scan = { ...scan, ops: [], texts: new Map() };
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
      for (const w of starts.length ? starts : [DOT]) {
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
    case 'python':
    case 'python3':
    case 'py': {
      // python -m zipfile -e archive dir / -m tarfile -e archive dir
      const m = args.findIndex((w) => w.value === '-m');
      const mod = m >= 0 ? args[m + 1]?.value : undefined;
      if (mod !== 'zipfile' && mod !== 'tarfile') {return;}
      const rest = args.slice(m + 2);
      const op = rest[0]?.value;
      if (op === '-e' || op === '--extract') {
        if (rest[1]) {addWordOps(scan, program, 'read', rest[1], false);}
        extractInto(scan, program, rest[2]);
      } else if (op === '-c' || op === '--create') {
        if (rest[1]) {addWordOps(scan, program, 'write', rest[1], false);}
        for (const w of rest.slice(2)) {addWordOps(scan, program, 'read', w, true);}
      }
      return;
    }
    default:
      return;
  }
}

/**
 * The text of a nested script: one quoted word is the script itself; several
 * words are joined as written. Variables the outer shell expands before the
 * inner shell runs (`cmd /c "... %CD%\x"`, `bash -c "rm $X"`) are substituted
 * when known, and are `**` when not.
 */
function scriptText(words: Word[], scan: Scan): string {
  const expanded = (w: Word): string => {
    const e = wordPaths(w, scan);
    return e.length === 1 ? e[0] : e.length === 0 ? w.value : '**';
  };
  if (words.length === 1) {return expanded(words[0]);}
  return words
    .map((w) => {
      const v = expanded(w);
      return v === w.value ? w.raw : /\s/.test(v) ? `"${v}"` : v;
    })
    .join(' ');
}

/** `cd X`, `Set-Location X`, `cd /d X`: the folder for the commands after it. */
function changeDirectory(scan: Scan, target: Word | undefined): void {
  if (!target) {
    scan.cwd = scan.canon.homeDir ?? null;
    scan.cdChanged = true;
    return;
  }
  const dirs = wordPaths(target, scan);
  const dir = dirs.length === 1 ? dirs[0] : '**';
  scan.cwd = dir === '-' || isGlob(dir) ? null : joinCwd(scan.cwd, dir);
  scan.cdChanged = true;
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
  // PowerShell `$X = 'security'` / `$X='security'`.
  if (scan.dialect === 'powershell' && a.length) {
    const head = new RegExp(`^${V_OPEN}([A-Za-z_][A-Za-z0-9_:]*)${V_CLOSE}(=?)(.*)$`).exec(a[0].pattern);
    if (head) {
      let valuePattern: string | null = null;
      if (head[2] === '=') {valuePattern = head[3] || a[1]?.pattern || '';}
      else if (a[1]?.pattern.startsWith('=')) {valuePattern = a[1].pattern.slice(1) || a[2]?.pattern || '';}
      if (valuePattern !== null) {
        const known = wordPaths({ value: '', pattern: valuePattern, raw: '' }, scan);
        scan.vars.set(head[1], known.length === 1 ? known[0] : '**');
        return;
      }
    }
  }
  while (a.length) {
    const v = a[0].value;
    if (KEYWORDS.has(v)) {
      a = a.slice(1);
      continue;
    }
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(v);
    if (assign && a[0].raw.startsWith(assign[0]) && scan.dialect !== 'cmd') {
      if (a.length === 1) {
        const valuePattern = a[0].pattern.slice(assign[0].length);
        const known = wordPaths({ value: '', pattern: valuePattern, raw: '' }, scan);
        scan.vars.set(assign[1], known.length === 1 ? known[0] : '**');
      }
      a = a.slice(1);
      continue;
    }
    const w = bin(v);
    if (w === 'set' && scan.dialect === 'cmd') {
      // cmd.exe `set X=security` (also `set "X=security"`).
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(a[1]?.value ?? '');
      if (m) {
        const known = wordPaths({ value: '', pattern: a[1].pattern.slice(m[1].length + 1), raw: '' }, scan);
        scan.vars.set(m[1], known.length === 1 ? known[0] : '**');
      }
      return;
    }
    if (w === 'xargs') {
      // xargs appends words read from its input: unknown, so a pattern.
      a = a.slice(1);
      while (a.length && a[0].value.startsWith('-')) {
        const opt = a[0].value;
        a = a.slice(/^-[IdEeLlnPs]$/.test(opt) || /^--(?:replace|delimiter|eof|max-lines|max-args|max-procs|max-chars|arg-file)$/.test(opt) ? 2 : 1);
      }
      if (a.length === 0) {return;}
      a = [...a, word('**')];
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
        const chdir = (w === 'env' && (opt === '-C' || opt.startsWith('--chdir'))) || (w === 'sudo' && (opt === '-D' || opt.startsWith('--chdir'))) || (w === 'wsl' && opt.startsWith('--cd'));
        if (chdir) {
          const eq = opt.indexOf('=');
          const dirWord = eq > 0 ? word(opt.slice(eq + 1), opt) : a[1];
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
  if ((program === 'cd' || program === 'pushd' || program === 'chdir') && scan.dialect !== 'powershell') {
    const target = a.slice(1).find((x) => !/^-[LPe@]+$/.test(x.value) && !/^\/d$/i.test(x.value));
    changeDirectory(scan, target);
    return;
  }
  if (program === 'popd' && scan.dialect !== 'powershell') {
    scan.cwd = null;
    scan.cdChanged = true;
    return;
  }
  const script = shellScript(a);
  if (script?.opaque) {
    addUnknownOp(scan, program, 'write');
    return;
  }
  if (script !== undefined) {
    const text = scriptText(script.words, scan);
    if (text && !scan.texts.has(text)) {scan.texts.set(text, script.dialect);}
  }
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
 * form) is expanded. Nested `sh -c`, `cmd /c` and `powershell -Command`
 * scripts, `$(...)` and backtick commands, subshells and `cd` are followed.
 * `opts.windows` reads the top-level line as cmd.exe (the shell the CLI runs
 * commands through on Windows). Deliberately conservative and protective
 * only: the results are extra DENY candidates, never a reason to allow.
 * Never throws.
 */
export function commandWrites(line: string, opts: PathCanonOptions = {}): CommandWrites {
  try {
    let text = (line ?? '').trim();
    const topDialect: ShellDialect = opts.windows ? 'cmd' : 'posix';
    let argvWords: Word[] | null = null;
    const json = /^(\S+)\s+(\[[\s\S]*\])$/.exec(text);
    if (json) {
      try {
        const arr: unknown = JSON.parse(json[2]);
        if (Array.isArray(arr) && arr.every((x) => typeof x === 'string')) {
          // argv given directly: every element is one literal operand (no shell expansion).
          argvWords = [word(json[1]), ...arr.map((a) => word(a))];
          text = [json[1], ...arr.map((a) => (/[\s'"\\;&|<>(){}$`*?[\]]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a))].join(' ');
        }
      } catch {
        /* not JSON */
      }
    }
    const texts = new Map<string, ShellDialect>([[text, topDialect]]);
    const ops: CommandPathOp[] = [];
    // Iterating the Map also visits newly discovered scripts. No fixed depth
    // limit: nesting another `sh -c` must not make a deny rule disappear.
    for (const [command, dialect] of texts) {
      const subs: string[] = [];
      const tokens: LexTok[] =
        argvWords && command === text ? argvWords.map((w) => ({ kind: 'word' as const, ...w })) : lexShell(command, subs, dialect);
      for (const s of subs) {if (!texts.has(s)) {texts.set(s, dialect);}}
      const scan: Scan = { cwd: '', vars: new Map(), ops, canon: opts, texts, dialect };
      const cwdStack: Array<string | null> = [];
      let words: Word[] = [];
      let piped = false;
      const flush = () => {
        scan.piped = piped;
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
          if (t.value === '<') {
            const next = tokens[i + 1];
            if (next?.kind === 'word') {
              addWordOps(scan, 'redirect', 'read', next, false);
              i++;
            }
            continue;
          }
          if (t.value === '<<' || t.value === '<<<') {
            if (tokens[i + 1]?.kind === 'word') {i++;}
            continue;
          }
          flush();
          piped = t.value === '|' || t.value === '|&';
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
    const unique = [...new Set(changed.map((op) => op.path).filter((x) => x && !NULL_DEVICES.has(x)))];
    const variants = new Set([...texts.keys()].filter((command) => command !== text));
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
        for (const command of texts.keys()) {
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
