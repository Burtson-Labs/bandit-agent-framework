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
 * redirection targets and nothing else. Pure (no fs).
 */
import { canonicalizePath, type PathCanonOptions } from './pathCanon';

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

const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'ionice', 'doas', 'builtin']);
const ALL_ARGS = new Set(['rm', 'unlink', 'rmdir', 'shred', 'touch', 'mkdir', 'tee', 'truncate']);
const DEST_ARG = new Set(['cp', 'ln', 'install', 'rsync']);
const ALL_ARGS_MOVE = new Set(['mv']);
const AFTER_FIRST = new Set(['chmod', 'chown', 'chgrp']);

/** Options that take a value, per program, so the value is not taken for a path. */
const VALUE_OPTS: Record<string, Set<string>> = {
  truncate: new Set(['-s', '--size', '-r', '--reference']),
  sed: new Set(['-e', '--expression', '-f', '--file', '-l', '--line-length']),
  cp: new Set(['-t', '--target-directory', '-S', '--suffix']),
  mv: new Set(['-t', '--target-directory', '-S', '--suffix']),
  ln: new Set(['-t', '--target-directory', '-S', '--suffix']),
  install: new Set(['-t', '--target-directory', '-m', '--mode', '-o', '--owner', '-g', '--group', '-S', '--suffix']),
  tee: new Set([]),
  git: new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']),
};

function bin(word: string): string {
  return (word.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').toLowerCase();
}

function positionals(args: string[], program: string): { pos: string[]; opts: Map<string, string> } {
  const takes = VALUE_OPTS[program] ?? new Set<string>();
  const pos: string[] = [];
  const opts = new Map<string, string>();
  let endOfOpts = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!endOfOpts && a === '--') {
      endOfOpts = true;
      continue;
    }
    if (!endOfOpts && a.startsWith('-') && a !== '-') {
      const eq = a.indexOf('=');
      if (eq > 0) opts.set(a.slice(0, eq), a.slice(eq + 1));
      else if (takes.has(a) && i + 1 < args.length) opts.set(a, args[++i]);
      else opts.set(a, '');
      continue;
    }
    pos.push(a);
  }
  return { pos, opts };
}

/** The files one simple command (argv, wrappers already stripped) writes. */
function argvWrites(argv: string[]): string[] {
  if (argv.length === 0) return [];
  const program = bin(argv[0]);
  const args = argv.slice(1);
  if (ALL_ARGS.has(program) || ALL_ARGS_MOVE.has(program)) {
    const { pos, opts } = positionals(args, program);
    const t = opts.get('-t') ?? opts.get('--target-directory');
    return [...pos, ...(t ? [t] : [])];
  }
  if (DEST_ARG.has(program)) {
    const { pos, opts } = positionals(args, program);
    const t = opts.get('-t') ?? opts.get('--target-directory');
    if (t) return [t];
    return pos.length >= 2 ? [pos[pos.length - 1]] : [];
  }
  if (AFTER_FIRST.has(program)) {
    const { pos } = positionals(args, program);
    return pos.slice(1);
  }
  if (program === 'sed' || program === 'gsed' || program === 'perl') {
    const inPlace = args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place') || (program === 'perl' && /^-\w*i/.test(a)));
    if (!inPlace) return [];
    const { pos, opts } = positionals(args, program);
    const scripted = opts.has('-e') || opts.has('--expression') || opts.has('-f') || opts.has('--file');
    return scripted ? pos : pos.slice(1);
  }
  if (program === 'dd') {
    return args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3));
  }
  if (program === 'git') {
    let rest = args;
    while (rest.length && rest[0].startsWith('-')) rest = rest.slice(VALUE_OPTS.git.has(rest[0]) ? 2 : 1);
    const [sub, ...subArgs] = rest;
    if (!sub) return [];
    const dash = subArgs.indexOf('--');
    if (sub === 'checkout') return dash >= 0 ? subArgs.slice(dash + 1) : [];
    if (sub === 'restore' || sub === 'rm' || sub === 'mv' || sub === 'clean' || sub === 'apply' || sub === 'am') {
      const { pos } = positionals(subArgs, 'git-' + sub);
      // `git apply x.patch` changes the files named inside the patch; the
      // patch file itself is what a command line shows, so match on it too.
      return pos;
    }
    return [];
  }
  return [];
}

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

export interface CommandWrites {
  /** Paths the command line writes (as written). */
  targets: string[];
  /** The command line with each target in canonical relative and absolute form. */
  variants: string[];
}

/**
 * What a command line writes, and the deny candidates it adds. `args` given
 * as a JSON array string (`["add","a.txt"]`, the CLI's argv form) is
 * expanded. Never throws.
 */
export function commandWrites(line: string, opts: PathCanonOptions = {}): CommandWrites {
  try {
    let text = (line ?? '').trim();
    const json = /^(\S+)\s+(\[[\s\S]*\])$/.exec(text);
    if (json) {
      try {
        const arr: unknown = JSON.parse(json[2]);
        if (Array.isArray(arr) && arr.every((x) => typeof x === 'string'))
          text = [json[1], ...arr.map((a) => (/[\s'"\\;&|<>]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a))].join(' ');
      } catch {
        /* not JSON */
      }
    }
    const texts = new Set([text]);
    const targets: string[] = [];
    // Iterating the Set also visits newly discovered scripts. No fixed depth
    // limit: nesting another `sh -c` must not make a deny rule disappear.
    for (const command of texts) {
      const tokens = tokenizeCommand(command);
      let argv: string[] = [];
      const flush = () => {
        let a = argv;
        while (a.length && (WRAPPERS.has(bin(a[0])) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[0]))) {
          const w = bin(a[0]);
          a = a.slice(1);
          if (w === 'sudo' || w === 'doas' || w === 'env' || w === 'nice' || w === 'ionice') {
            while (a.length && a[0].startsWith('-')) {
              const takesValue = w === 'env' && (a[0] === '-u' || a[0] === '--unset');
              a = a.slice(takesValue ? 2 : 1);
            }
          }
        }
        const script = shellScript(a);
        if (script !== undefined) texts.add(script);
        targets.push(...argvWrites(a));
        argv = [];
      };
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.kind === 'op') {
          if (t.value === '>' || t.value === '>>') {
            const next = tokens[i + 1];
            if (next?.kind === 'word') {
              targets.push(next.value);
              i++;
            }
            continue;
          }
          if (t.value === '<') {
            i++;
            continue;
          }
          flush();
          continue;
        }
        argv.push(t.value);
      }
      flush();
    }
    const unique = [...new Set(targets.filter((x) => x && x !== '/dev/null' && x !== '-'))];
    const variants = new Set([...texts].filter((command) => command !== text));
    if (unique.length) {
      const rel: string[] = [];
      const abs: string[] = [];
      for (const target of unique) {
        const c = canonicalizePath(target, opts);
        rel.push(c.relative ?? c.absolute ?? target);
        abs.push(c.absolute ?? c.relative ?? target);
      }
      const swap = (command: string, forms: string[]) => {
        let out = command;
        unique.forEach((target, k) => {
          out = out.split(target).join(forms[k]);
        });
        return out.replace(/(^|\s)'([^'\s]*)'(?=\s|$)/g, '$1$2');
      };
      for (const command of texts) {
        variants.add(swap(command, rel));
        variants.add(swap(command, abs));
      }
      variants.delete(text);
    }
    return { targets: unique, variants: [...variants] };
  } catch {
    return { targets: [], variants: [] };
  }
}
