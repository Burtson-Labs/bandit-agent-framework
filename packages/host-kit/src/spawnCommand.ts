/**
 * Shell-free process spawning, with the two cases spelled out.
 *
 * 1. `resolveSpawn(cmd, args)` runs ONE program with an argv array. No shell
 *    on POSIX. On Windows, npm-style tools are `.cmd`/`.bat` shims (`npm.cmd`,
 *    `npx.cmd`, `pnpm.cmd`, `tsc.cmd`), which CreateProcess cannot start, and
 *    since CVE-2024-27980 Node refuses to spawn them without `shell`. Passing
 *    `shell: true` with an argv array makes Node join the arguments into a
 *    cmd.exe line unescaped, so `&`, `|`, `>` or a stray `"` in a model- or
 *    user-supplied argument starts a second program. Instead this resolves the
 *    program through PATH + PATHEXT itself: a native `.exe`/`.com` is spawned
 *    directly by its absolute path, and a `.cmd`/`.bat` runs through
 *    `cmd.exe /d /s /c "<line>"` with every argument quoted and every cmd.exe
 *    metacharacter caret-escaped (the cross-spawn scheme, double-escaped
 *    because a batch file re-parses `%*`/`%1` after expanding them).
 *    Arguments containing CR/LF are refused for batch files: cmd.exe ends the
 *    command at a newline and no escape survives it.
 *
 * 2. `shellInvocation(line)` is for features whose whole point is "run this
 *    shell command line" (the CLI's `!` passthrough, hook commands from
 *    settings, a sandbox exec of a command string). The shell is named
 *    explicitly (`/bin/sh -c <line>`; Windows `cmd.exe /d /s /c "<line>"`,
 *    the same invocation Node uses for `shell: true`) and the line travels as
 *    a single argument, so it is obvious at the call site that the input is
 *    shell syntax and must already have passed the permission gate.
 *
 * Nothing here searches the current directory for the program: a planted
 * `git.cmd` in an untrusted checkout must not shadow the real one.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface SpawnPlan {
  /** Program to pass to child_process.spawn as `command`. */
  file: string;
  /** Arguments to pass as `args`. */
  args: string[];
  /** Pass through to spawn options; true only for the cmd.exe line forms. */
  windowsVerbatimArguments?: boolean;
}

export interface SpawnResolveOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Base for a relative program path such as `.\bin\tool.cmd`. */
  cwd?: string;
  /** Test seam: does a regular file exist at this absolute path. */
  isFile?: (absolutePath: string) => boolean;
}

/** Characters cmd.exe treats specially (cross-spawn's set). */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/** Case-insensitive env lookup: Windows env names are case-insensitive, but
 *  a copied `{ ...process.env }` object is not. */
function envGet(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) {return env[name];}
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) {return env[key];}
  }
  return undefined;
}

function comspec(env: NodeJS.ProcessEnv): string {
  return envGet(env, 'ComSpec') || 'cmd.exe';
}

function defaultIsFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Quote one argument for the MSVCRT/CommandLineToArgvW rules, then caret-escape
 * every cmd.exe metacharacter (including the quotes, so cmd.exe never enters a
 * quoted state whose end an embedded `"` could move). `doubleEscape` adds a
 * second layer for batch files, which re-parse their arguments.
 */
export function escapeCmdArgument(arg: string, doubleEscape = false): string {
  let s = String(arg);
  // Backslashes before a quote: double them and escape the quote.
  s = s.replace(/(\\*)"/g, '$1$1\\"');
  // Backslashes at the end (they will precede the closing quote): double them.
  s = s.replace(/(\\*)$/, '$1$1');
  s = `"${s}"`;
  s = s.replace(CMD_META, '^$1');
  if (doubleEscape) {s = s.replace(CMD_META, '^$1');}
  return s;
}

/** Caret-escape a program path for the start of a cmd.exe line. */
export function escapeCmdCommand(command: string): string {
  return command.replace(CMD_META, '^$1');
}

/**
 * Find `cmd` the way cmd.exe would on PATH, minus the current directory:
 * a name with a path separator resolves against `cwd`; a bare name is looked
 * up in each PATH entry with each PATHEXT extension (or as-is when it already
 * carries one of them). Returns the absolute path, or null.
 */
export function resolveWindowsExecutable(cmd: string, opts: SpawnResolveOptions = {}): string | null {
  const env = opts.env ?? process.env;
  const isFile = opts.isFile ?? defaultIsFile;
  const win = path.win32;
  const exts = (envGet(env, 'PATHEXT') || DEFAULT_PATHEXT)
    .split(';')
    .map((e) => e.trim())
    .filter((e) => e.startsWith('.'));
  const hasKnownExt = exts.some((e) => cmd.toLowerCase().endsWith(e.toLowerCase()));
  const candidatesFor = (base: string): string[] => (hasKnownExt ? [base] : exts.map((e) => base + e));

  if (/[\\/]/.test(cmd) || win.isAbsolute(cmd)) {
    const base = win.resolve(opts.cwd ?? process.cwd(), cmd);
    for (const c of candidatesFor(base)) {if (isFile(c)) {return c;}}
    return null;
  }
  const dirs = (envGet(env, 'PATH') || '')
    .split(';')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => d.length > 0 && win.isAbsolute(d));
  for (const dir of dirs) {
    for (const c of candidatesFor(win.join(dir, cmd))) {if (isFile(c)) {return c;}}
  }
  return null;
}

/**
 * Plan a shell-free spawn of `cmd` with `args`. On POSIX this is the identity.
 * On Windows see the module comment. Throws for a batch-file argument that
 * contains CR or LF.
 */
export function resolveSpawn(cmd: string, args: readonly string[], opts: SpawnResolveOptions = {}): SpawnPlan {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') {return { file: cmd, args: [...args] };}
  const env = opts.env ?? process.env;
  const resolved = resolveWindowsExecutable(cmd, opts);
  // Not found: spawn the bare name and let it fail with ENOENT, which callers
  // already turn into a "not on PATH" hint.
  if (!resolved) {return { file: cmd, args: [...args] };}
  const ext = path.win32.extname(resolved).toLowerCase();
  if (ext !== '.cmd' && ext !== '.bat') {return { file: resolved, args: [...args] };}
  for (const a of args) {
    if (/[\r\n\0]/.test(a)) {
      throw new Error(
        `refusing to pass an argument containing a line break to ${path.win32.basename(resolved)}: cmd.exe would end the command there`,
      );
    }
  }
  const line = [escapeCmdCommand(path.win32.normalize(resolved)), ...args.map((a) => escapeCmdArgument(a, true))].join(' ');
  return { file: comspec(env), args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}

/**
 * Plan a run of a shell command line. Intentional shell use only: the caller
 * owns the decision that `line` may contain shell syntax (it was typed by the
 * user, configured in settings, or approved by the permission gate).
 */
export function shellInvocation(line: string, opts: Pick<SpawnResolveOptions, 'platform' | 'env'> = {}): SpawnPlan {
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') {
    return { file: comspec(opts.env ?? process.env), args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
  }
  return { file: '/bin/sh', args: ['-c', line] };
}
