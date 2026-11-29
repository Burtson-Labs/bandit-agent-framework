/**
 * Node.js implementation of ToolExecutionContext for the VS Code extension.
 *
 * Provides filesystem, search, and shell execution capabilities to the
 * tool use loop using Node.js built-ins and VS Code workspace APIs.
 * No dependency on vscode is taken for file I/O — only for glob resolution
 * via vscode.workspace.findFiles() so the ignore rules match the editor's.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cp from 'child_process';
import * as vscode from 'vscode';
import { filterGrepOutputByGlob, planGrepForGlob } from '@burtson-labs/agent-core';
import { resolveSpawn, type SpawnPlan } from '@burtson-labs/host-kit';
import type { ToolExecutionContext, ILanguageAdapterRegistry, UserInputRequest, UserInputResponse } from '@burtson-labs/agent-core';

export interface NodeToolContextOptions {
  /** Host callback the `ask_user` tool uses to pose questions to the user
   *  and await answers. Wired from the provider's MultiQuestionGateService. */
  requestUserInput?: (request: UserInputRequest) => Promise<UserInputResponse>;
}

/** Expand leading `~` / `~/` to the user's home dir. Models often emit paths
 * like "~/Desktop" verbatim because that's what users type in a shell, but
 * spawn(shell:false) doesn't expand it. */
function expandHome(p: string): string {
  if (p === '~') {return os.homedir();}
  if (p.startsWith('~/')) {return path.join(os.homedir(), p.slice(2));}
  return p;
}

/**
 * On Windows `runCommand` goes through cmd.exe to resolve `.cmd` shims, and
 * cmd.exe reads `&`, `|`, `<`, `>`, `^`, `%` and newlines out of the
 * arguments as operators. The permission gate classifies a call by its
 * program name, so `echo x & <program>` was a read-only command that started
 * a second program. Returns the offending character, or null. POSIX spawns
 * argv directly, where these are ordinary bytes. Exported for tests.
 */
export function cmdMetacharacterArg(
  args: readonly string[],
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform !== 'win32') {return null;}
  for (const arg of args) {
    const m = /[&|<>^%\r\n]/.exec(arg);
    if (m) {return m[0] === '\n' || m[0] === '\r' ? 'newline' : m[0];}
  }
  return null;
}

const MAX_SEARCH_BYTES = 16 * 1024;   // 16 KB of search results
const MAX_COMMAND_BYTES = 32 * 1024;  // 32 KB of command output
const SEARCH_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 30_000;

/** Dirs to skip in searches and listings by default. */
const IGNORED_DIRS = ['node_modules', '.git', 'dist', 'build', 'out', '.next', '.turbo', 'coverage'];

export class NodeToolExecutionContext implements ToolExecutionContext {
  // Per-context (per-turn) set of files the model has actually called
  // read_file on. apply_edit, replace_range, and write_file (overwrite) check this to
  // refuse blind edits.
  private readonly _readFiles = new Set<string>();

  public readonly requestUserInput?: (request: UserInputRequest) => Promise<UserInputResponse>;

  constructor(
    public readonly workspaceRoot: string,
    public readonly languageAdapters?: ILanguageAdapterRegistry,
    options: NodeToolContextOptions = {}
  ) {
    this.requestUserInput = options.requestUserInput;
  }

  markFileRead(absolutePath: string): void {
    this._readFiles.add(absolutePath);
  }

  hasFileBeenRead(absolutePath: string): boolean {
    return this._readFiles.has(absolutePath);
  }

  // ── File I/O ────────────────────────────────────────────────────────────────

  async readFile(absolutePath: string): Promise<string> {
    return fs.promises.readFile(absolutePath, 'utf-8');
  }

  async writeFile(absolutePath: string, content: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.promises.writeFile(absolutePath, content, 'utf-8');
  }

  async deleteFile(absolutePath: string): Promise<void> {
    // Workspace containment check — reject paths outside the workspace
    // root so a malicious / hallucinated absolute path can't `unlink`
    // anything outside the project. Resolve to absolute first to catch
    // `..`-traversal attempts.
    const resolved = path.resolve(absolutePath);
    const root = path.resolve(this.workspaceRoot);
    if (!resolved.startsWith(root + path.sep) && resolved !== root) {
      throw new Error(`Refusing to delete outside workspace: ${absolutePath}`);
    }
    await fs.promises.unlink(resolved);
  }

  // ── File listing ────────────────────────────────────────────────────────────

  async listFiles(pattern: string, cwd?: string): Promise<string[]> {
    const base = cwd ?? this.workspaceRoot;
    // Use VS Code's findFiles so workspace .gitignore / .vscodeignore rules apply.
    const relPattern = new vscode.RelativePattern(base, pattern);
    const excludePattern = `{${IGNORED_DIRS.map(d => `**/${d}/**`).join(',')}}`;
    const uris = await vscode.workspace.findFiles(relPattern, excludePattern, 200);
    return uris.map(u => u.fsPath).sort();
  }

  async listDirectoryEntries(cwd: string): Promise<string[]> {
    const expanded = cwd.startsWith('~/')
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      ? path.join(require('os').homedir(), cwd.slice(2))
      : cwd;
    const entries = await fs.promises.readdir(expanded, { withFileTypes: true });
    const out: string[] = [];
    for (const entry of entries) {
      // Skip dotfiles — they dominate home-dir listings and users who
      // want them can use `ls -a` via run_command. Mirrors standard ls.
      if (entry.name.startsWith('.')) {continue;}
      let isDir = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        // Resolve symlinks — iCloud-synced Desktop/Documents paths
        // should still report correctly as directories.
        try {
          const stat = await fs.promises.stat(path.join(expanded, entry.name));
          isDir = stat.isDirectory();
        } catch {
          isDir = false;
        }
      }
      out.push(isDir ? `${entry.name}/` : entry.name);
    }
    return out.sort();
  }

  // ── Code search ─────────────────────────────────────────────────────────────

  async searchCode(pattern: string, cwd?: string, fileGlob?: string): Promise<string> {
    const dir = cwd ?? this.workspaceRoot;
    // Try ripgrep first (bundled with VS Code / common in PATH), fall back to grep.
    return this.runRipgrep(pattern, dir, fileGlob).catch(() =>
      this.runGrep(pattern, dir, fileGlob)
    );
  }

  // ── Shell command execution ──────────────────────────────────────────────────

  async runCommand(
    cmd: string,
    args: string[],
    cwd?: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    // Tilde expansion: spawn(shell:false) doesn't expand ~, so
    // `mkdir ~/Desktop/Foo` would create a literal "~" directory in
    // the workspace. Models emit ~ verbatim because users type it.
    const expandedArgs = args.map(expandHome);
    const expandedCwd = cwd ? expandHome(cwd) : this.workspaceRoot;

    // Windows runs through cmd.exe (below), which reads `&`, `|`, `<`, `>`,
    // `^` and `%` out of the arguments as operators. The gate classified the
    // call by argv[0], so `echo x & <program>` was a read-only command that
    // ran a second program. Refuse those characters before they reach a shell.
    const shellMeta = cmdMetacharacterArg(expandedArgs);
    if (shellMeta) {
      return { stdout: '', stderr: `argument contains a cmd.exe operator (${shellMeta}); run_command passes arguments to one program only — split the command instead`, exitCode: 1 };
    }

    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';

      // No shell. Windows .cmd/.bat shims (npm, npx, pnpm, yarn, tsc) are
      // resolved through PATH + PATHEXT and run via an escaped cmd.exe line
      // (host-kit resolveSpawn); the refusal above stays as a second layer.
      const env = { ...process.env };
      let plan: SpawnPlan;
      try {
        plan = resolveSpawn(cmd, expandedArgs, { env, cwd: expandedCwd });
      } catch (err) {
        resolve({ stdout: '', stderr: (err as Error).message, exitCode: 1 });
        return;
      }
      const proc = cp.spawn(plan.file, plan.args, {
        cwd: expandedCwd,
        env,
        windowsVerbatimArguments: plan.windowsVerbatimArguments
      });

      const timer = setTimeout(() => {
        proc.kill('SIGTERM');
        resolve({
          stdout: stdout.slice(0, MAX_COMMAND_BYTES),
          stderr: stderr + '\n[process timed out]',
          exitCode: 124
        });
      }, COMMAND_TIMEOUT_MS);

      proc.stdout?.on('data', (d: Buffer) => {
        stdout += d.toString();
        if (stdout.length > MAX_COMMAND_BYTES) {proc.kill('SIGTERM');}
      });
      proc.stderr?.on('data', (d: Buffer) => {
        stderr += d.toString();
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          stdout: stdout.slice(0, MAX_COMMAND_BYTES),
          stderr: stderr.slice(0, 4 * 1024),
          exitCode: code ?? 0
        });
      });

      proc.on('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        // ENOENT = executable not found on PATH. Surface a recovery
        // hint so the model can suggest a fix (or the user understands
        // the cause) instead of looping on the same call. Common
        // trigger: VS Code launched outside an interactive shell so
        // nvm/asdf/volta shim PATH wasn't sourced.
        if (err.code === 'ENOENT') {
          resolve({
            stdout: '',
            stderr: `spawn ${cmd} ENOENT — '${cmd}' not found on PATH. Verify the tool is installed (\`which ${cmd}\` in a fresh terminal). If you use nvm/asdf/volta, VS Code may not have inherited the shim PATH; restarting VS Code from a terminal that has \`${cmd}\` on PATH usually fixes it.`,
            exitCode: 127
          });
          return;
        }
        resolve({ stdout: '', stderr: err.message, exitCode: 1 });
      });
    });
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private runRipgrep(pattern: string, dir: string, fileGlob?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = [
        '--color=never',
        '--line-number',
        '--max-count=25',
        '--max-filesize=1M',
        ...IGNORED_DIRS.map(d => ['--glob', `!${d}`]).flat(),
      ];
      if (fileGlob) {
        args.push('--glob', fileGlob);
      }
      // `-e` and `--`: the pattern and the directory are operands, never
      // options. Without them a pattern such as `--pre=<program>` was an rg
      // flag, and rg would run that program on every file it searched.
      args.push('-e', pattern, '--', dir);

      let output = '';
      const proc = cp.spawn('rg', args, { shell: false });

      const timer = setTimeout(() => {
        proc.kill('SIGTERM');
        resolve(output.slice(0, MAX_SEARCH_BYTES));
      }, SEARCH_TIMEOUT_MS);

      proc.stdout?.on('data', (d: Buffer) => {
        output += d.toString();
        if (output.length > MAX_SEARCH_BYTES) {proc.kill('SIGTERM');}
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        // rg exits 0 = matches found, 1 = no matches, 2+ = error
        if (code != null && code >= 2 && output.length === 0) {
          reject(new Error(`rg exited with code ${code}`));
        } else {
          resolve(output.slice(0, MAX_SEARCH_BYTES));
        }
      });

      proc.on('error', reject);
    });
  }

  private runGrep(pattern: string, dir: string, fileGlob?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const excludeDirArgs = IGNORED_DIRS.map(d => ['--exclude-dir', d]).flat();
      // grep's --include matches file BASENAMES only and does not support
      // `**` recursion or `{a,b,c}` alternation. Passing `src/**/*.{ts,tsx}`
      // to grep as-is produces ZERO matches — which is exactly the bug that
      // made the extension look broken on pburg-bowl (rg was missing from
      // PATH in the Electron env → fell back to grep → every search came
      // back empty → model concluded the target file didn't exist → wandered
      // the repo and hallucinated a code-fence answer). planGrepForGlob
      // (agent-core) splits the glob into a start directory, the basename
      // form grep understands, and a check applied to each reported file, so
      // path globs such as `src/utils/scoring.ts` work too.
      const plan = fileGlob ? planGrepForGlob(fileGlob) : undefined;
      const includeArgs = (plan?.includes ?? []).flatMap(i => ['--include', i]);
      const effectiveDir = plan?.subDir ? path.join(dir, plan.subDir) : dir;
      // The glob names a directory that is not there: nothing can match.
      if (plan?.subDir && !fs.existsSync(effectiveDir)) {
        resolve('');
        return;
      }
      const args = [
        '-rn',
        '-E',  // extended regex so `a|b|c` alternation works
        '--color=never',
        ...excludeDirArgs,
        ...includeArgs,
        // Operands, not options — same reason as the rg path above.
        '-e',
        pattern,
        '--',
        effectiveDir
      ];

      let output = '';
      const proc = cp.spawn('grep', args, { shell: false });
      const finish = (): string => {
        const text = output.slice(0, MAX_SEARCH_BYTES);
        return plan ? filterGrepOutputByGlob(text, plan, file => path.relative(dir, file)) : text;
      };

      const timer = setTimeout(() => {
        proc.kill('SIGTERM');
        resolve(finish());
      }, SEARCH_TIMEOUT_MS);

      proc.stdout?.on('data', (d: Buffer) => {
        output += d.toString();
        if (output.length > MAX_SEARCH_BYTES) {proc.kill('SIGTERM');}
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        // grep exits 0 = matches, 1 = no matches, 2 = error
        if (code != null && code >= 2 && output.length === 0) {
          reject(new Error(`grep exited with code ${code}`));
        } else {
          resolve(finish());
        }
      });

      proc.on('error', reject);
    });
  }
}
