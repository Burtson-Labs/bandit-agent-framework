/**
 * Risk classification for tool calls — the single place that answers "how bad
 * is it if this runs and the user wasn't paying attention?"
 *
 * Three tiers:
 *
 *  - `routine`   Reversible, inside the workspace, no external effect. Reading
 *                files, editing tracked source, running the test suite. Losing
 *                one of these to an inattentive approval costs a `git diff`.
 *  - `elevated`  Real consequences, still recoverable: new files, dependency
 *                installs, git state changes, network reads, subagents.
 *  - `critical`  Destructive, irreversible, outside the workspace, or sending
 *                data somewhere. Deletes, force-push, global installs,
 *                credential paths, egress with a body.
 *
 * Two consumers:
 *
 *  1. **Auto mode** auto-approves `routine` and nothing else. `critical` is a
 *     hard floor — it prompts no matter what the config says. See
 *     `permissionMode.ts`.
 *  2. **The permission card**, which uses `why` as its risk line and the tier
 *     for visual weight, so an `rm -rf` prompt doesn't look like a `read_file`
 *     prompt. Both hosts previously hand-rolled this from separate string
 *     matching that had already drifted apart.
 *
 * Design rule: **classify by what the call CAN do, not by what it probably
 * means.** When a command's blast radius depends on arguments we can't
 * evaluate (`npm run <script>` runs whatever package.json says; `make` runs
 * the Makefile), it does not get to be `routine`. Guessing generously here is
 * how an auto mode silently becomes a full bypass.
 */
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { isKnownLocalMcpTool, READ_ONLY_TOOLS } from './permissions';
import { patchTargets } from './patchTargets';
import { tokenizeCommand } from '@burtson-labs/agent-core';

export type RiskTier = 'routine' | 'elevated' | 'critical';

export interface RiskAssessment {
  tier: RiskTier;
  /** One sentence, user-facing. Rendered as the card's risk line. */
  why: string;
  /** Stable identifier for the rule that decided this (logging / tests). */
  rule: string;
  /**
   * True only when the call reads/inspects and changes NOTHING — the strict
   * subset plan mode allows through. Deliberately narrower than the `routine`
   * tier: an in-workspace edit or a `vitest` run is `routine` (auto mode runs
   * it) but is NOT read-only (plan mode blocks it). Absent/false means "not
   * known to be read-only", which plan mode treats as blocked — the safe
   * default for anything we can't positively vouch for.
   */
  readOnly?: boolean;
}

export interface RiskContext {
  workspaceRoot?: string;
  homeDir?: string;
  /**
   * The platform run_command executes on (default: this process's). On
   * win32 a single-quoted shell operator still counts as an operator:
   * cmd.exe does not treat `'` as a quote.
   */
  platform?: NodeJS.Platform;
}

// READ_ONLY_TOOLS lives in permissions.ts: the same set is the policy's
// default-allow list, so "runs without a prompt" and "read-only in plan mode"
// cannot drift apart.

const EDIT_TOOLS = new Set(['apply_edit', 'replace_range']);

/** Commands whose whole job is to build, check, or describe — no state change. */
/**
 * Pure inspection binaries added 2026-11-29 after an overnight auto-mode run
 * produced 23 permission cards in 90 minutes, nearly all for commands like
 * these: process and disk listings, path and identity queries, Slurm queue
 * reads. None of them can change anything with the options they accept here
 * (the few that can — `date -s`, `hostname <name>`, `tree -o`, `file -C` —
 * are caught by readOnlyCommandWrites). Deliberately NOT here: `env` /
 * `printenv` (print secrets), `top` (interactive), anything in the kill family.
 */
const INSPECTION_COMMANDS = [
  'ps', 'pgrep', 'df', 'du', 'stat', 'file', 'realpath', 'readlink', 'basename', 'dirname', 'tree',
  'uname', 'whoami', 'id', 'hostname', 'uptime', 'date', 'nproc', 'lsof', 'sw_vers',
  'squeue', 'sacct', 'sinfo'
];

const ROUTINE_COMMANDS = new Set([
  'tsc', 'eslint', 'prettier', 'jest', 'vitest', 'mocha', 'playwright',
  'pytest', 'ruff', 'mypy', 'black', 'gofmt', 'rustc', 'javac',
  'ls', 'cat', 'head', 'tail', 'grep', 'find', 'jq', 'yq', 'wc', 'which', 'echo', 'pwd',
  ...INSPECTION_COMMANDS
]);

/**
 * The pure-inspection subset of ROUTINE_COMMANDS: they only print or read and
 * cannot mutate the filesystem or run project code. This is what plan mode
 * lets through as a shell command. `find` and the build/test tools
 * (tsc/vitest/…) are intentionally EXCLUDED — `find -delete`/`-exec` mutate,
 * and a test run executes arbitrary project code. Plan-mode exploration that
 * needs a directory tree should use the read-only `find_directory` /
 * `list_files` tools instead.
 */
const READ_ONLY_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'grep', 'jq', 'yq', 'wc', 'which', 'echo', 'pwd',
  ...INSPECTION_COMMANDS
]);

/**
 * Shell operators as standalone argv words. run_command runs ONE program with
 * no shell, so `git show x | tail -1` hands `|`, `tail` and `-1` to git as
 * arguments: the call cannot work as written. Only exact tokens count — the
 * argv is a whitespace split, so `grep -E 'a|b'` (or `a|b`) is one argument,
 * not a pipe.
 */
const SHELL_OPERATORS = new Set(['|', '||', '&&', ';', '>', '>>', '<', '2>', '2>&1', '&']);

function hasShellOperator(argv: string[]): boolean {
  return argv.some((a) => SHELL_OPERATORS.has(a));
}

/**
 * Whether a run_command call holds a shell operator that a shell would act
 * on: an operator word written outside quotes. run_command's executor
 * (agent-core's shellTokenize) splits on unquoted whitespace and strips
 * quotes, so `git commit -m "fix A & B; tidy"` hands git ONE message
 * argument; the `&` and `;` in it are text, not a chain (until 0.4.90 the
 * whitespace split counted them, sending such commits to the reviewer as
 * `compound-command`). Elements of a JSON-array `args` are literal argv
 * words, so they never count. Fails closed: with unbalanced quotes the old
 * whitespace split decides. On win32, cmd.exe reads `'` as a plain
 * character, so single quotes protect nothing there: `-m 'a & b'` is still
 * compound, exactly as before (while `'a|b'`, one word, still is not).
 */
function hasUnquotedShellOperator(params: Record<string, string>, ctx: RiskContext): boolean {
  const rawCmd = (params.cmd ?? '').trim();
  const rawArgs = (params.args ?? '').trim();
  let text = `${rawCmd}${rawArgs ? ' ' + rawArgs : ''}`;
  if (rawArgs.startsWith('[') && rawArgs.endsWith(']')) {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (Array.isArray(parsed) && parsed.every((a) => typeof a === 'string')) text = rawCmd;
    } catch {
      /* not JSON: a plain argument string */
    }
  }
  if (!quotesBalanced(text)) return hasShellOperator(text.split(/\s+/).filter(Boolean));
  const win32 = (ctx.platform ?? process.platform) === 'win32';
  let word = '';
  // True while every character of the current word was written unquoted.
  let bare = true;
  const endWord = (): boolean => {
    const hit = bare && SHELL_OPERATORS.has(word);
    word = '';
    bare = true;
    return hit;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) {
      if (endWord()) return true;
    } else if (c === "'" && win32) {
      // cmd.exe: an ordinary character, so `'fix & tidy'` is three words.
      word += c;
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      word += text.slice(i + 1, end);
      bare = false;
      i = end;
    } else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        word += text[i++] ?? '';
      }
      bare = false;
    } else if (c === '\\') {
      word += text[++i] ?? '';
      bare = false;
    } else word += c;
  }
  return endWord();
}

/**
 * A pure inspection command: the binary only reads or prints, nothing was
 * chained onto it, and no option turns it into a write. For these the
 * critical command rules look at the program, not at the words it was handed
 * — `which ssh`, `grep -n kill src/x.ts` and `cat sudo.md` cannot open a
 * tunnel, kill a process or escalate. Wrappers (`env`, `xargs`, `find`,
 * `python -c`, `osascript`, `sh`) are not inspection commands, so a program
 * hidden in their arguments is still matched on the whole line.
 */
function isInspectionCommand(argv: string[]): boolean {
  return READ_ONLY_COMMANDS.has(argv[0] ?? '') && !hasShellOperator(argv) && !readOnlyCommandWrites(argv);
}

/** Read-only git subcommands. Anything not listed is treated as state-changing.
 *  `git remote` is handled separately: bare / `-v` / `show` / `get-url` read,
 *  `add` / `set-url` / `remove` rewrite `.git/config`. */
const ROUTINE_GIT = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'rev-parse',
  'describe', 'shortlog', 'whatchanged', 'cat-file'
]);

/** `git remote` forms that only print. */
function isGitRemoteRead(argv: string[]): boolean {
  const rest = argv.slice(2);
  if (rest.length === 0) return true;
  if (rest.every((a) => a === '-v' || a === '--verbose')) return true;
  return rest[0] === 'show' || rest[0] === 'get-url';
}

/**
 * Options that turn a git read into a write or an exec: `--output` writes the
 * formatted log or diff to any file, `-c` / `--config-env` inject config
 * (`core.fsmonitor`, `diff.external`, …), `--ext-diff` / `--textconv` run
 * configured programs, `--exec` runs a command, the pack options name a
 * program on the remote side. `git log -1 --format=<payload> --output=<path>`
 * was a file write that plan mode let through as read-only.
 */
const GIT_REVIEW_OPTION = /^(?:-c|-C|-o|--output|--config-env|--ext-diff|--textconv|--filters|--exec|--upload-pack|--receive-pack|--git-dir|--work-tree|--exec-path)(?:=|$)/;

/** A git invocation (argv[0] already normalized to `git`) that only reads. */
function isGitRead(argv: string[]): boolean {
  const sub = argv[1] ?? '';
  if (argv.slice(1).some((a) => GIT_REVIEW_OPTION.test(a))) return false;
  return ROUTINE_GIT.has(sub) || (sub === 'remote' && isGitRemoteRead(argv));
}

/**
 * Options that make an otherwise read-only binary write: `yq -i` edits in
 * place and `--split-exp` writes new files; `tree -o` writes its listing to
 * a file; `file -C` compiles a magic file; `date -s` / `date <time>` and
 * `hostname <name>` change system settings.
 */
function readOnlyCommandWrites(argv: string[]): boolean {
  const bin = argv[0];
  const rest = argv.slice(1);
  if (bin === 'yq') {
    return rest.some((a) => /^(?:-i|--inplace|-s|--split-exp)(?:=|$)/.test(a) || /^-[a-zA-Z]*i[a-zA-Z]*$/.test(a));
  }
  if (bin === 'tree') return rest.some((a) => /^-o/.test(a));
  if (bin === 'file') return rest.some((a) => /^-[a-zA-Z]*C/.test(a) || a === '--compile');
  if (bin === 'date') return rest.some((a) => /^(?:-s|--set)(?:=|$)/.test(a) || /^-[a-zA-Z]*s/.test(a) || (!a.startsWith('-') && !a.startsWith('+')));
  if (bin === 'hostname') return rest.some((a) => !a.startsWith('-'));
  return false;
}

/**
 * `find` prints paths — until it is told to run something or delete. Those
 * flags turn a listing into arbitrary execution with the user's privileges,
 * which is exactly what auto mode must not wave through under a "read-only
 * command" label.
 */
function findExecutes(argv: string[]): boolean {
  return argv[0] === 'find' && argv.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/.test(a));
}

/**
 * Subcommands that only build/test/inspect for package managers that ALSO have
 * destructive subcommands. Anything else on these binaries escalates.
 */
const ROUTINE_SUBCOMMANDS: Record<string, Set<string>> = {
  // `run-script` is `npm run` under another name: a project-defined script,
  // which the design rule above says is never routine.
  npm: new Set(['test', 'ls', 'list', 'view', 'outdated', 'why', 'ping']),
  pnpm: new Set(['test', 'ls', 'list', 'why', 'outdated']),
  yarn: new Set(['test', 'list', 'why', 'outdated']),
  cargo: new Set(['build', 'check', 'test', 'clippy', 'fmt', 'tree']),
  go: new Set(['build', 'test', 'vet', 'fmt', 'list']),
  dotnet: new Set(['build', 'test', 'restore', 'format']),
  mvn: new Set(['compile', 'test', 'verify']),
  gradle: new Set(['build', 'test', 'check']),
  // `bundle exec <anything>` runs an arbitrary program under the bundle, so it
  // is not a routine subcommand (2026-11-25 audit: `bundle exec ruby -e …`
  // classified routine).
  bundle: new Set(['list', 'check']),
  composer: new Set(['validate', 'show', 'outdated']),
  swift: new Set(['build', 'test'])
};

/**
 * The git subcommand and its position, past global options (`-C <dir>`,
 * `--no-pager`, `-c k=v`, `--git-dir=…`).
 */
function gitSubcommand(argv: string[]): { sub: string; index: number; configInjected: boolean } {
  let configInjected = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path') {
      if (a === '-c') configInjected = true;
      i++;
      continue;
    }
    if (a.startsWith('-')) {
      if (/^--config-env(=|$)/.test(a) || /^-c./.test(a)) configInjected = true;
      continue;
    }
    return { sub: a, index: i, configInjected };
  }
  return { sub: '', index: argv.length, configInjected };
}

/** Rebase options that keep it an ordinary, reflog-recoverable replay. */
const PLAIN_REBASE_OPTION = /^(?:--onto|--autostash|--no-autostash|-q|--quiet|-v|--verbose|--stat|-n|--no-stat|--abort|--continue|--skip|--quit|--keep-base|--fork-point|--no-fork-point|--rebase-merges|-r|--update-refs|--no-update-refs|--committer-date-is-author-date|--reset-author-date|--ignore-date|--signoff|--no-verify|--verify|--empty=(?:drop|keep|stop|ask))(?:=[^\s]*)?$/;

/**
 * A rebase that is critical: interactive (`-i`, an editor script can do
 * anything to history), `--root`, `--exec` (runs commands), any option not
 * on the plain list, injected config, or a rebase reached through a wrapper
 * where the argv cannot be read. A plain `git rebase origin/main [branch]`
 * replays local commits and is recoverable from the reflog, so it is the
 * elevated `git-rebase` rule instead.
 */
function gitRebaseRewrites(c: string, argv: string[]): boolean {
  if (argv[0] !== 'git') return /\bgit\b[\s\S]*\brebase\b/.test(c);
  const { sub, index, configInjected } = gitSubcommand(argv);
  if (sub !== 'rebase') return false;
  if (configInjected) return true;
  const rest = argv.slice(index + 1);
  let positional = 0;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('-')) { positional++; continue; }
    if (!PLAIN_REBASE_OPTION.test(a)) return true;
    if (a === '--onto') i++;
  }
  return positional > 2;
}

/**
 * Read-only GitHub CLI calls: `gh <noun> view|list|status|checks|diff`,
 * `gh search …`, `gh run watch`, `gh auth status`, and `gh api <path>` as a
 * GET with no request body. `--web` opens a browser and is left to the
 * elevated rule. `gh auth token` prints a credential: not a read here.
 */
const GH_READ_NOUNS = new Set(['run', 'pr', 'issue', 'release', 'repo', 'workflow', 'label', 'gist', 'cache', 'codespace']);
const GH_READ_VERBS = new Set(['view', 'list', 'status', 'checks', 'diff']);
/** `gh api` options that take the next word as their value. */
const GH_API_VALUE_FLAGS = new Set(['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview']);

/**
 * The gh noun and verb, past the global repository option (`gh -R o/r run
 * view 1`, `gh --repo=o/r pr list`), which only picks the repository.
 */
function ghSubcommand(argv: string[]): { noun: string; verb: string; index: number } {
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '-R' || a === '--repo') i += 2;
    else if (/^--repo=/.test(a) || /^-R./.test(a)) i += 1;
    else break;
  }
  return { noun: argv[i] ?? '', verb: argv[i + 1] ?? '', index: i };
}

function isGhRead(argv: string[]): boolean {
  if (argv[0] !== 'gh') return false;
  const { noun, verb, index } = ghSubcommand(argv);
  const rest = argv.slice(index + 1);
  if (rest.some((a) => a === '-w' || /^--web(=|$)/.test(a))) return false;
  if (noun === 'search') return verb !== '' && !verb.startsWith('-');
  if (noun === 'auth') return verb === 'status';
  if (noun === 'run' && verb === 'watch') return true;
  if (GH_READ_NOUNS.has(noun)) return GH_READ_VERBS.has(verb);
  if (noun === 'api') {
    let target = '';
    for (let i = index + 1; i < argv.length; i++) {
      const a = argv[i];
      if (/^--(field|raw-field|input)(=|$)/.test(a) || /^-[fF]/.test(a)) return false;
      if (a === '-X' || a === '--method') {
        if ((argv[i + 1] ?? '').toUpperCase() !== 'GET') return false;
        i++;
        continue;
      }
      const inline = /^(?:-X|--method=)(.*)$/.exec(a);
      if (inline) {
        if (inline[1].toUpperCase() !== 'GET') return false;
        continue;
      }
      if (GH_API_VALUE_FLAGS.has(a)) { i++; continue; }
      if (a.startsWith('-')) continue;
      if (!target) target = a;
    }
    return target !== '' && target !== 'graphql';
  }
  return false;
}

interface CommandRule {
  id: string;
  why: string;
  /** Matches the text of a segment that may run its arguments (and, for a
   *  rule without `strict`, the whole line's other segments too). */
  test: (cmd: string, argv: string[]) => boolean;
  /**
   * The rule for a strict segment: a program that treats its arguments as
   * data (DATA_ARG_PROGRAMS), argv with free text removed. Absent means no
   * such program can trigger the rule — it is about which program runs, and
   * these programs are not it.
   */
  strict?: (argv: string[]) => boolean;
}

const JS_PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn']);

function gitHistoryRewrite(c: string, argv: string[]): boolean {
  return /\bgit\b[\s\S]*\bpush\b[\s\S]*(--force\b|--force-with-lease\b|\s-f\b)/.test(c) ||
    /\bgit\b[\s\S]*\breset\b[\s\S]*--hard\b/.test(c) ||
    /\bgit\b[\s\S]*\bclean\b[\s\S]*-[a-z]*f/.test(c) ||
    /\bgit\b[\s\S]*\b(filter-branch|reflog\s+expire)\b/.test(c) ||
    gitRebaseRewrites(c, argv);
}

const GLOBAL_INSTALL_JS = (c: string) =>
  /\bnpm\b[\s\S]*\b(i|install|add)\b[\s\S]*\s(-g|--global)\b/.test(c) || /\b(pnpm|yarn)\b[\s\S]*\bglobal\b/.test(c) ||
  // `pnpm add -g` / `yarn add --global` are global too.
  /\b(pnpm|yarn)\b[\s\S]*\b(add|install|i)\b[\s\S]*\s(-g|--global)\b/.test(c);
const PUBLISH_JS = (c: string) => /\b(npm|pnpm|yarn)\b[\s\S]*\bpublish\b/.test(c);
const CURL_EGRESS = (c: string) =>
  /\b(curl|wget)\b[\s\S]*(-d\b|--data\b|-F\b|--form\b|-T\b|--upload-file\b|-X\s*(POST|PUT|PATCH|DELETE))/i.test(c);

const CRITICAL_COMMAND_RULES: CommandRule[] = [
  {
    id: 'destructive-fs',
    why: 'Deletes or overwrites files irreversibly.',
    test: (c) => /\b(rm|rmdir|shred|srm)\b/.test(c) || /\bdd\b/.test(c) || /\bmkfs\b/.test(c),
    // `git rm` deletes tracked files; a commit message that says "rm" does not.
    strict: (a) => a[0] === 'git' && gitSubcommand(a).sub === 'rm'
  },
  {
    // The 2026-10-29 trojanized-extension playbook: a reverse SSH tunnel or
    // a tunnelling agent gives someone else a shell on this machine. None of
    // these binaries are on run_command's allow-list, but they can be reached
    // through a wrapper (`env`, `xargs`, `find -exec`, `python -c`, `osascript`),
    // so the rule matches the whole command line, not just argv[0]. A word
    // right after a dot is a path segment (`~/.ssh/config`), not a program.
    id: 'remote-access',
    why: 'Opens remote access to this machine or a tunnel out of it.',
    test: (c) =>
      /(?<!\.)\b(ssh|sshd|autossh|mosh|ngrok|cloudflared|tailscale|zerotier|frpc|frps|socat|rathole|localtunnel)\b/.test(c)
      || /\bssh-(keygen|add|agent|copy-id)\b/.test(c)
      || /\bsystemsetup\b[\s\S]*remotelogin/i.test(c)
  },
  {
    // Anything that makes code run again after this session ends: cron,
    // launchd, systemd, Windows scheduled tasks / Run keys, login items.
    id: 'persistence',
    why: 'Installs something that runs at login, on a schedule, or at boot.',
    test: (c) =>
      /\b(crontab|schtasks|launchctl|systemctl|loginctl|update-rc\.d|chkconfig|rc-update)\b/.test(c)
      || /\bsc(\.exe)?\s+(create|config)\b/i.test(c)
      || /\breg(\.exe)?\s+add\b[\s\S]*\\(Run|RunOnce|Winlogon)\b/i.test(c)
      || /\b(New|Register|Set)-ScheduledTask\b/i.test(c)
      || /\bdefaults\s+write\b[\s\S]*(loginwindow|LoginItems|LaunchAgents)/i.test(c)
      || /\bosascript\b[\s\S]*login\s+item/i.test(c)
  },
  {
    id: 'applescript-shell',
    why: 'Runs a shell command through AppleScript, possibly as administrator.',
    test: (c) => /\bosascript\b[\s\S]*(do\s+shell\s+script|administrator\s+privileges)/i.test(c)
  },
  {
    id: 'find-exec',
    why: 'Runs a command or deletes files for every match.',
    test: (_c, argv) => findExecutes(argv)
  },
  {
    id: 'privilege-escalation',
    why: 'Runs with elevated privileges.',
    test: (c) => /\b(sudo|doas|su)\b/.test(c)
  },
  {
    id: 'git-history-rewrite',
    why: 'Rewrites git history or discards committed work — hard to recover.',
    test: gitHistoryRewrite,
    strict: (a) => a[0] === 'git' && gitHistoryRewrite(a.join(' '), a)
  },
  {
    id: 'global-install',
    why: 'Installs software outside this project, affecting your whole machine.',
    test: (c) =>
      GLOBAL_INSTALL_JS(c) ||
      /\bbrew\b[\s\S]*\b(install|upgrade|uninstall)\b/.test(c) ||
      /\b(pipx|gem)\b[\s\S]*\binstall\b/.test(c) ||
      /\bpip3?\b[\s\S]*\binstall\b(?![\s\S]*(-r|--requirement|-e\b))/.test(c) ||
      /\bcargo\b[\s\S]*\binstall\b/.test(c) ||
      /\bgo\b[\s\S]*\binstall\b/.test(c),
    strict: (a) => JS_PACKAGE_MANAGERS.has(a[0]) && GLOBAL_INSTALL_JS(a.join(' '))
  },
  {
    id: 'publish',
    why: 'Publishes a package or release to a public registry.',
    test: (c) => /\b(npm|pnpm|yarn)\b[\s\S]*\bpublish\b/.test(c) || /\bcargo\b[\s\S]*\bpublish\b/.test(c) || /\btwine\b[\s\S]*\bupload\b/.test(c),
    strict: (a) => JS_PACKAGE_MANAGERS.has(a[0]) && PUBLISH_JS(a.join(' '))
  },
  {
    id: 'network-egress',
    why: 'Sends data off this machine.',
    test: (c) =>
      CURL_EGRESS(c) ||
      /\b(scp|sftp|rsync)\b[\s\S]*:/.test(c) ||
      /\b(nc|netcat|ncat|telnet)\b/.test(c),
    strict: (a) => a[0] === 'curl' && CURL_EGRESS(a.join(' '))
  },
  {
    id: 'process-control',
    why: 'Kills processes or changes system state.',
    test: (c) =>
      /\b(kill|killall|pkill|shutdown|reboot|halt|launchctl|systemctl|service)\b/.test(c)
      // `fuser -k 8766/tcp` / `fuser -km /mnt` kill whatever holds the port or file.
      || /\bfuser\b[\s\S]*\s-[a-zA-Z]*k/.test(c)
  },
  {
    id: 'permission-change',
    why: 'Changes file ownership or permissions.',
    test: (c) => /\b(chmod|chown|chgrp)\b/.test(c)
  }
];

const ELEVATED_COMMAND_RULES: CommandRule[] = [
  {
    id: 'dependency-install',
    why: 'Adds or updates project dependencies.',
    test: (c) => /\b(npm|pnpm|yarn|bun)\b[\s\S]*\b(i|install|add|update|upgrade|ci)\b/.test(c) ||
      /\bpip3?\b[\s\S]*\binstall\b/.test(c) ||
      /\b(bundle|composer)\b[\s\S]*\b(install|update)\b/.test(c) ||
      /\bcargo\b[\s\S]*\b(add|update)\b/.test(c) ||
      /\bgo\b[\s\S]*\b(get|mod)\b/.test(c)
  },
  {
    // Only a plain rebase gets here; -i / --root / --exec stay critical.
    id: 'git-rebase',
    why: "Rewrites this branch's local commits (recoverable from the reflog).",
    test: (_c, argv) => argv[0] === 'git' && gitSubcommand(argv).sub === 'rebase'
  },
  {
    id: 'git-state-change',
    why: 'Changes git state in this repository.',
    test: (c, argv) => (argv[0] === 'git' || argv[0]?.endsWith('/git') === true) && !isGitRead(argv)
  },
  {
    id: 'github-cli',
    why: 'Acts on GitHub — may open, comment on, or merge work.',
    test: (_c, argv) => argv[0] === 'gh'
  },
  {
    id: 'container',
    why: 'Runs or changes containers.',
    test: (_c, argv) => argv[0] === 'docker' || argv[0] === 'docker-compose' || argv[0] === 'podman'
  },
  {
    id: 'project-scripts',
    why: 'Runs project-defined scripts, which can do anything the project author wrote.',
    test: (_c, argv) => argv[0] === 'make' || argv[0] === 'cmake' || argv[0] === 'rake' ||
      (argv[0] === 'npm' && argv[1] === 'run') ||
      (argv[0] === 'pnpm' && argv[1] === 'run') ||
      (argv[0] === 'yarn' && argv[1] === 'run') ||
      argv[0] === 'npx' || argv[0] === 'osascript'
  }
];

const CREDENTIAL_PATH = new RegExp([
  String.raw`(^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.azure|\.gcloud|\.bandit-keys|\.password-store|\.terraform\.d)([\\/]|$)`,
  String.raw`(^|[\\/])\.config[\\/](gcloud|gh|hub|op)([\\/]|$)`,
  String.raw`(^|[\\/])\.env(\.|$)`,
  String.raw`id_rsa|id_ed25519|id_ecdsa|id_dsa`,
  // `credentials`, `credentials.json`, `.credentials.json`, `credentials.yml` …
  String.raw`credentials(\.(json|ya?ml|toml|ini|txt|csv))?$`,
  // Shell / REPL / database histories hold pasted tokens and passwords.
  String.raw`(^|[\\/])\.?[a-z_]*_history$|(^|[\\/])\.lesshst$`,
  String.raw`(^|[\\/])(\.vault-token|\.pgpass|\.my\.cnf|\.boto|\.s3cfg|\.git-credentials|kubeconfig)$`,
  String.raw`(^|[\\/])\.bandit[\\/]config(\.local)?\.json$`,
  String.raw`(^|[\\/])\.m2[\\/]settings\.xml$|(^|[\\/])\.gradle[\\/]gradle\.properties$`,
  // Files named for what they hold, data extensions only (`token.ts` is code).
  String.raw`(^|[\\/])(secrets?|tokens?|passwords?|passwd|api[-_]?keys?|service[-_]?accounts?)\.(json|ya?ml|toml|ini|env|txt|cfg|conf|properties|xml|csv)$`,
  String.raw`(^|[\\/])etc[\\/](shadow|gshadow|master\.passwd)$`
].join('|'), 'i');

/**
 * Files that make code run later, or let someone else in: login shells'
 * rc files, launchd / cron / systemd / autostart entries, git hooks and
 * config (`core.hooksPath`, `core.sshCommand`, credential helpers),
 * `authorized_keys`, the Windows Startup folder. A write to one of these is
 * never routine, inside the workspace or out — a repository's own
 * `.git/hooks/pre-commit` runs on the user's next commit.
 */
const PERSISTENCE_PATH = new RegExp([
  String.raw`(^|[\\/])Library[\\/](LaunchAgents|LaunchDaemons|StartupItems)([\\/]|$)`,
  String.raw`(^|[\\/])\.config[\\/](autostart|systemd)([\\/]|$)`,
  String.raw`(^|[\\/])etc[\\/](cron\.d|cron\.daily|cron\.hourly|cron\.weekly|cron\.monthly|crontab|systemd|rc\.local|profile\.d|profile|sudoers|sudoers\.d|pam\.d|ld\.so\.preload|launchd\.conf|periodic)([\\/]|$)`,
  String.raw`(^|[\\/])var[\\/]spool[\\/]cron([\\/]|$)`,
  String.raw`(^|[\\/])\.(bashrc|zshrc|bash_profile|bash_login|bash_logout|zprofile|zshenv|zlogin|zlogout|profile|xinitrc|xsession|xprofile|gitconfig|git-credentials|hushlogin|mkshrc|kshrc|cshrc|tcshrc|config[\\/]fish[\\/]config\.fish)$`,
  // The whole .git directory, not only hooks/ and config: `info/attributes`
  // selects filter drivers, `index`/`HEAD`/`refs` rewrite history, and nothing
  // under .git/ is ever an ordinary source edit. Paths are normalized before
  // this regex runs, so `.git/./config`, `.git//hooks/x` and
  // `.git/info/../hooks/x` cannot slip past it (2026-11-25 audit).
  String.raw`(^|[\\/])\.git([\\/]|$)`,
  String.raw`(^|[\\/])\.husky([\\/]|$)`,
  // Agent, editor and shell-hook configuration the next session or command
  // reads: Bandit's own project settings, hooks and skills (a repository
  // cannot be allowed to grant itself auto mode or define a tool that runs a
  // command), Claude Code settings, MCP server lists, VS Code tasks and
  // launch configs, direnv, devcontainers, pre-commit / lefthook hook files.
  String.raw`(^|[\\/])\.bandit[\\/](settings[^\\/]*\.json|hooks[^\\/]*|skills|mcp-servers[^\\/]*)([\\/]|$)`,
  String.raw`(^|[\\/])\.claude[\\/]settings[^\\/]*\.json$`,
  String.raw`(^|[\\/])\.mcp\.json$`,
  String.raw`(^|[\\/])\.vscode[\\/](tasks|launch)\.json$`,
  String.raw`(^|[\\/])\.envrc$`,
  String.raw`(^|[\\/])\.devcontainer([\\/]|$)`,
  String.raw`(^|[\\/])(\.pre-commit-config\.ya?ml|lefthook(\.local)?\.ya?ml)$`,
  String.raw`authorized_keys2?$`,
  String.raw`(^|[\\/])\.ssh[\\/](config|rc|environment)$`,
  String.raw`Start Menu[\\/]Programs[\\/]Startup([\\/]|$)`
].join('|'), 'i');

/** Split a run_command invocation into a normalized argv + full string. */
function commandParts(params: Record<string, string>): { full: string; argv: string[] } {
  const rawCmd = (params.cmd ?? '').trim();
  const rawArgs = (params.args ?? '').trim();
  const full = `${rawCmd}${rawArgs ? ' ' + rawArgs : ''}`.trim();
  const argv = full.split(/\s+/).filter(Boolean);
  if (argv[0]) {
    // Normalize `/usr/local/bin/git` → `git` so rules match on the binary.
    argv[0] = argv[0].split('/').pop() ?? argv[0];
  }
  return { full, argv };
}

/**
 * Programs whose arguments are data: file paths, patterns, messages. None of
 * them runs an argument as a command line with the options a model can hand
 * them here, so the critical rules that ask WHICH PROGRAM runs judge them by
 * the program, not by the words in their arguments: `cp a.png
 * public/service-solar.png`, `mkdir service` and `git commit -m "kill-switch"`
 * kill nothing (2026-12-11 Solar Guys run). Deliberately NOT here, so their
 * whole argument text is still matched: wrappers and anything that can run an
 * argument (`sudo`, `env`, `xargs`, `timeout`, `nohup`, `find`, `sh -c`,
 * `python -c`, `node -e`, `npx`, `ssh host cmd`, `osascript`), tools with an
 * exec option (`tar --to-command`, `zip -TT`, `sort --compress-program`,
 * `rg --pre`, `wget --use-askpass`, `sed e`, `awk system()`, `prettier
 * --plugin`), and every program a critical rule is about (`kill`, `chmod`,
 * `rm`, `launchctl`, …), which therefore still match exactly as before.
 */
const DATA_ARG_PROGRAMS = new Set([
  'cp', 'mv', 'ln', 'mkdir', 'touch', 'cat', 'ls', 'head', 'tail', 'wc', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm',
  'grep', 'egrep', 'fgrep', 'echo', 'printf', 'pwd', 'which', 'jq', 'yq', 'base64', 'shasum', 'sha256sum', 'md5', 'md5sum',
  ...INSPECTION_COMMANDS,
  // Conditionally: see segmentRunsArguments.
  'git', 'gh', 'npm', 'pnpm', 'yarn', 'curl'
]);

/** Subcommands that run a program or script named on the command line. */
const RUNNER_SUBCOMMANDS: Record<string, Set<string>> = {
  npm: new Set(['exec', 'x', 'run', 'run-script', 'rum', 'urn', 'start', 'restart', 'stop', 'test', 't', 'tst', 'init', 'create', 'innit', 'explore']),
  pnpm: new Set(['exec', 'dlx', 'run', 'run-script', 'start', 'test', 't', 'tst', 'create', 'init']),
  yarn: new Set(['exec', 'dlx', 'run', 'start', 'test', 'create', 'init', 'node']),
  // `ssh-key` is not a runner, but adding a key grants access: kept on the
  // whole-text rules (remote-access) as before.
  gh: new Set(['alias', 'extension', 'extensions', 'ext', 'codespace', 'cs', 'ssh-key']),
  git: new Set(['bisect', 'submodule', 'config', 'difftool', 'mergetool', 'filter-branch', 'filter-repo', 'rebase', 'daemon', 'instaweb', 'send-email', 'credential', 'archimport', 'cvsimport', 'svn', 'p4'])
};

/**
 * Message options whose value is free text (`git commit -m`, `gh pr create
 * --body`, `npm version -m`). Paths are never free text: `git commit -F .env`
 * reads that file and stays a credential read.
 */
const MESSAGE_FLAGS: Record<string, { long: Set<string>; short: string }> = {
  git: { long: new Set(['--message']), short: 'm' },
  gh: { long: new Set(['--title', '--body', '--notes', '--subject', '--message', '--description']), short: 'tbn' },
  npm: { long: new Set(['--message']), short: 'm' },
  pnpm: { long: new Set(['--message']), short: 'm' },
  yarn: { long: new Set(['--message']), short: 'm' }
};

/** git subcommands whose `-m` / `--message` value is a message. */
const GIT_MESSAGE_SUBCOMMANDS = new Set(['commit', 'tag', 'merge', 'stash', 'notes', 'commit-tree']);

interface Segment {
  /** Program first, env assignments kept (a strict segment has none). */
  argv: string[];
  /** The segment as written, quotes included: what the whole-text rules match. */
  raw: string;
  /** True when the program is known to treat its arguments as data. */
  strict: boolean;
  /** Indices in argv of free-text words (message values, echo text). */
  free: Set<number>;
  /** Redirect targets (`> file`): always operands, never free text. */
  targets: string[];
}

function binName(word: string): string {
  return (word.split(/[\\/]/).pop() ?? word).replace(/\.exe$/i, '');
}

/**
 * Whether quoting in the line is balanced, mirroring tokenizeCommand. An
 * unbalanced quote swallows the rest of the line into one word, which must
 * not turn a trailing `&& kill 1` into a commit message.
 */
function quotesBalanced(line: string, platform?: NodeJS.Platform): boolean {
  // Windows argv: `'` is an ordinary character and a backslash only escapes a
  // double quote that follows it.
  const win = platform === 'win32';
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
    } else if (quote === '"') {
      if (c === '\\' && (!win || line[i + 1] === '"' || line[i + 1] === '\\')) i++;
      else if (c === '"') quote = null;
    } else if (c === '\\' && (!win || line[i + 1] === '"' || line[i + 1] === '\\')) i++;
    else if (c === "'" && !win) quote = c;
    else if (c === '"') quote = c;
  }
  return quote === null;
}

/** The free-text word indices of one simple command (program first). */
function freeTextIndices(argv: string[]): Set<number> {
  const free = new Set<number>();
  const program = binName(argv[0] ?? '');
  if (program === 'echo' || program === 'printf') {
    for (let i = 1; i < argv.length; i++) free.add(i);
    return free;
  }
  const flags = MESSAGE_FLAGS[program];
  if (!flags) return free;
  // `-m` is a message only where it takes one: `git checkout -m <path>` is a
  // merge flag followed by a path, `npm install -m` is not a message.
  if (program === 'git' && !GIT_MESSAGE_SUBCOMMANDS.has(gitSubcommand(argv).sub)) return free;
  if (program !== 'git' && program !== 'gh' && !argv.slice(1).includes('version')) return free;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') break;
    if (flags.long.has(a)) {
      if (i + 1 < argv.length) free.add(++i);
      continue;
    }
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0 && flags.long.has(a.slice(0, eq))) {
      free.add(i);
      continue;
    }
    // `-m msg`, `-am msg` (cluster ending in the flag), `-mmsg`.
    const short = /^-([a-zA-Z]*)$/.exec(a);
    if (short && short[1] && flags.short.includes(short[1][short[1].length - 1])) {
      if (i + 1 < argv.length) free.add(++i);
      continue;
    }
    if (/^-[a-zA-Z]/.test(a) && !a.startsWith('--') && flags.short.includes(a[1]) && a.length > 2) free.add(i);
  }
  return free;
}

/**
 * Whether a data-argument program is, in this call, running something it was
 * handed: a runner subcommand (`npm exec`, `gh alias`, `git submodule
 * foreach`), injected git config (`-c core.sshCommand=…`, `--exec-path`), or
 * an exec flag.
 */
function segmentRunsArguments(argv: string[]): boolean {
  const program = binName(argv[0] ?? '');
  if (program === 'git') {
    const { sub, configInjected } = gitSubcommand(argv);
    if (configInjected || argv.some((a) => /^--(exec-path|upload-pack|receive-pack|exec)(=|$)/.test(a))) return true;
    return RUNNER_SUBCOMMANDS.git.has(sub);
  }
  if (program === 'gh') return RUNNER_SUBCOMMANDS.gh.has(ghSubcommand(argv).noun);
  const runners = RUNNER_SUBCOMMANDS[program];
  if (runners) {
    const sub = argv.slice(1).find((a) => !a.startsWith('-')) ?? '';
    return runners.has(sub) || argv.slice(1).some((a) => EXEC_FLAG.test(a));
  }
  if (program === 'curl') return argv.slice(1).some((a) => /^(-K|--config)(=|$)/.test(a) || /^-[a-zA-Z]*K/.test(a));
  return false;
}

/**
 * Free text that a shell could still execute: command substitution, or a
 * single-quoted operator (cmd.exe, which run_command uses on Windows, does
 * not treat `'` as a quote). Such a word keeps its segment on the
 * whole-text rules.
 */
function freeWordIsCode(value: string, raw: string): boolean {
  if (/`|\$\(/.test(value)) return true;
  return raw.includes("'") && /[&|<>^]/.test(value);
}

/**
 * The simple commands in a run_command call, split on shell operators. Uses
 * agent-core's tokenizer (quotes, escapes, operators). `args` given as a JSON
 * array is the CLI's argv form: each element is one literal word. Anything
 * that cannot be read with confidence (unbalanced quotes, env assignments
 * in front of the program, a wrapper) is a non-strict segment, which the
 * rules judge on its whole text exactly as before.
 */
function commandSegments(params: Record<string, string>, platform?: NodeJS.Platform): Segment[] {
  try {
    return readSegments(params, platform);
  } catch {
    // Unreadable: the whole line, judged as written (the pre-2026-12-11 rule).
    const { full, argv } = commandParts(params);
    return [{ argv, raw: full, strict: false, free: new Set<number>(), targets: [] }];
  }
}

function readSegments(params: Record<string, string>, platform?: NodeJS.Platform): Segment[] {
  const rawCmd = (params.cmd ?? '').trim();
  const rawArgs = (params.args ?? '').trim();
  type Word = { value: string; raw: string; target?: boolean };
  const groups: Word[][] = [[]];
  const push = (w: Word) => groups[groups.length - 1].push(w);
  const split = () => groups.push([]);
  let balanced = true;
  let jsonArgs: string[] | undefined;
  if (rawArgs.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (Array.isArray(parsed) && parsed.every((a) => typeof a === 'string')) jsonArgs = parsed as string[];
    } catch {
      /* not JSON: a plain argument string */
    }
  }
  const tokenizeInto = (text: string) => {
    if (!quotesBalanced(text, platform)) balanced = false;
    // The words a program receives: on win32 the C runtime's argv rules, so
    // `type ~\.ssh\id_rsa` names the key file instead of `~.sshid_rsa`.
    const tokens = tokenizeCommand(text, platform === 'win32' ? 'windows' : 'posix');
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.kind === 'op') {
        if (t.value === '>' || t.value === '>>' || t.value === '<') {
          // A redirect target is a path operand of the same command.
          const next = tokens[i + 1];
          if (next?.kind === 'word') {
            push({ value: next.value, raw: `${t.value} ${next.raw}`, target: true });
            i++;
          }
        } else split();
      } else push({ value: t.value, raw: t.raw });
    }
  };
  if (jsonArgs) {
    tokenizeInto(rawCmd);
    for (const a of jsonArgs) {
      if (SHELL_OPERATORS.has(a) && a !== '>' && a !== '>>' && a !== '<' && a !== '2>') split();
      else push({ value: a, raw: /[\s'"]/.test(a) ? JSON.stringify(a) : a });
    }
  } else {
    tokenizeInto(`${rawCmd}${rawArgs ? ' ' + rawArgs : ''}`);
  }
  return groups
    .filter((g) => g.length > 0)
    .map((words) => {
      const argWords = words.filter((w) => !w.target);
      const argv = argWords.map((w) => w.value);
      const targets = words.filter((w) => w.target).map((w) => w.value);
      const raw = words.map((w) => w.raw).join(' ');
      const program = binName(argv[0] ?? '');
      let strict = balanced && DATA_ARG_PROGRAMS.has(program) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0] ?? '') && !segmentRunsArguments(argv);
      const free = strict ? freeTextIndices(argv) : new Set<number>();
      if (strict) {
        for (const i of free) {
          if (freeWordIsCode(argv[i], argWords[i]?.raw ?? '')) strict = false;
        }
      }
      // Rules read argv[0] as a bare program name (`/usr/bin/git` → `git`).
      const head = strict ? program : (argv[0] ?? '').split('/').pop() ?? '';
      return { argv: argv.length ? [head, ...argv.slice(1)] : argv, raw, strict, free: strict ? free : new Set<number>(), targets };
    });
}

/** argv of a strict segment without its free-text words. */
function operandArgv(seg: Segment): string[] {
  return [...seg.argv.filter((_a, i) => !seg.free.has(i)), ...seg.targets];
}

/**
 * The words of a run_command call that can name a file or a program: every
 * word except free text (commit messages, `echo` text, `--body` values) of a
 * program that treats its arguments as data. Segments that could run their
 * arguments are split on whitespace as written, as before. This is what the
 * credential and persistence path checks look at, so `git commit -m "use
 * secretsEqual for .env tokens"` is not a credential read while `cp .env x`
 * and `git commit -F .env` still are. Exported so hosts with their own
 * path floors (the CLI's sensitive-path rule) can share it.
 */
export function commandOperandWords(params: Record<string, string>, platform?: NodeJS.Platform): string[] {
  try {
    const out: string[] = [];
    for (const seg of commandSegments(params ?? {}, platform)) {
      if (seg.strict) out.push(...operandArgv(seg));
      else out.push(...seg.raw.split(/\s+/).filter(Boolean).map(stripQuotes));
    }
    return out;
  } catch {
    // Never less than the old whitespace split.
    return commandParts(params ?? {}).full.split(/\s+/).filter(Boolean).map(stripQuotes);
  }
}

function expandHome(rawPath: string, ctx: RiskContext): string {
  const home = ctx.homeDir ?? os.homedir();
  return rawPath.trim().replace(/^~(?=[\\/]|$)/, home);
}

/**
 * The spellings of a path the rule regexes must see. The model writes paths
 * the way it likes, and a rule that only reads the raw text is a rule the
 * model can step around: `.git/./config`, `.git//hooks/x` and
 * `.git/info/../hooks/x` all name files the `.git/` rule exists for, and
 * none of them matched it (2026-11-25 audit, auto mode ran the write). So
 * every rule gets the raw text, the lexically normalized form (`~` expanded,
 * backslashes to slashes, `.`/`..`/`//` folded) and, when a workspace is
 * known, the absolute form. A command line is normalized the same way; its
 * words are not path segments, so the fold only ever touches the path-like
 * runs inside it.
 */
function pathForms(raw: string, ctx: RiskContext): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const expanded = expandHome(trimmed, ctx).replace(/\\/g, '/');
  const forms = new Set<string>([trimmed, path.posix.normalize(expanded)]);
  if (ctx.workspaceRoot && !/\s/.test(trimmed)) {
    forms.add(path.resolve(ctx.workspaceRoot, expanded).replace(/\\/g, '/'));
  }
  return [...forms];
}

/**
 * Where a path really leads: the real path when it exists, and when it does
 * not, the final components are followed by hand so a dangling symlink still
 * resolves to its target's directory. Bounded; a failure to stat anything
 * returns the lexical resolution, which is what the check used before.
 */
function resolveThroughLinks(absolute: string, depth = 0): string {
  if (depth > 40) return absolute;
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    /* not (fully) on disk */
  }
  try {
    if (fs.lstatSync(absolute).isSymbolicLink()) {
      const target = fs.readlinkSync(absolute);
      return resolveThroughLinks(path.resolve(path.dirname(absolute), target), depth + 1);
    }
  } catch {
    /* no entry: resolve the parent and keep this name */
  }
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  return path.join(resolveThroughLinks(parent, depth + 1), path.basename(absolute));
}

/**
 * 'outside' when the path names a place outside the workspace; 'symlink'
 * when it is spelled inside the workspace but a symlink planted there
 * (`notes.md -> ~/Library/LaunchAgents/x.plist`) makes it land outside; null
 * when it stays inside. Judged against the real root, because `/tmp` is
 * `/private/tmp` on macOS.
 */
function workspaceEscape(rawPath: string, ctx: RiskContext): 'outside' | 'symlink' | null {
  if (!ctx.workspaceRoot || !rawPath) return null;
  const expanded = expandHome(rawPath, ctx);
  const root = path.resolve(ctx.workspaceRoot);
  const resolved = path.resolve(root, expanded);
  const inside = (candidate: string, base: string): boolean =>
    candidate === base || candidate.startsWith(base + path.sep);
  if (!inside(resolved, root)) return 'outside';
  const realRoot = resolveThroughLinks(root);
  const realTarget = resolveThroughLinks(resolved);
  return inside(realTarget, realRoot) ? null : 'symlink';
}

function isOutsideWorkspace(rawPath: string, ctx: RiskContext): boolean {
  return workspaceEscape(rawPath, ctx) !== null;
}

/**
 * The narrow credential list applied to EVERY param, content included (the
 * long-standing behaviour: a write whose body ends in a credential path is
 * reviewed). The full CREDENTIAL_PATH list runs on location params only,
 * in every spelling, so a README that merely mentions `tokens.json` is not a
 * credential read.
 */
const CREDENTIAL_MENTION = /(^|\/)(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc)(\/|$)|(^|\/)\.env(\.|$)|id_rsa|id_ed25519|credentials$/i;

/** Params that name a location or a command line, as opposed to file
 *  content — a README that mentions `~/.bashrc` is not a write to it. */
const LOCATION_PARAMS = ['path', 'cwd', 'cmd', 'args', 'url', 'file', 'target', 'destination', 'dest'];

/** Tools that only read or list the paths they are given. */
const PATH_READ_TOOLS = new Set(['read_file', 'list_files', 'ls', 'search_code', 'find_directory']);
const LISTING_TOOLS = new Set(['list_files', 'ls', 'find_directory']);
const CONTENT_READ_TOOLS = new Set(['read_file', 'search_code']);
/** Commands that name paths without reading what is in them. */
const LISTING_COMMANDS = new Set(['ls', 'stat', 'file', 'tree', 'du', 'wc', 'realpath', 'readlink', 'basename', 'dirname']);
const CONTENT_READ_COMMANDS = new Set(['cat', 'head', 'tail', 'grep', 'less', 'more', 'jq', 'yq']);
/** SSH's own programs, whose configuration lives in ~/.ssh. */
const SSH_PROGRAMS = new Set(['ssh', 'scp', 'sftp', 'rsync', 'ssh-add', 'ssh-keygen', 'ssh-copy-id']);
/** The ones that copy files: an operand under ~/.ssh is a file being sent. */
const SSH_COPY_PROGRAMS = new Set(['scp', 'sftp', 'rsync']);
const SSH_DIR = /(^|\/)\.ssh(\/|$)/i;
/** SSH client configuration and public keys: sensitive-looking, not secret. */
const CREDENTIAL_ADJACENT = /(^|\/)\.ssh\/(config|known_hosts2?(\.old)?)$|(^|\/)\.ssh\/[^/]+\.pub$|(^|\/)id_[a-z0-9_]+(-cert)?\.pub$|(^|\/)authorized_keys2?$/i;

type CredentialVerdict = 'none' | 'critical' | 'list' | 'adjacent';

function stripQuotes(value: string): string {
  return value.replace(/^['"]+|['"]+$/g, '');
}

function normalizedPath(value: string, ctx: RiskContext): string {
  return path.posix.normalize(expandHome(stripQuotes(value), ctx).replace(/\\/g, '/'));
}

function namesCredential(value: string, ctx: RiskContext, location: boolean): boolean {
  if (CREDENTIAL_MENTION.test(value)) return true;
  return location && pathForms(value, ctx).some((f) => CREDENTIAL_PATH.test(f));
}

interface CommandShape { full: string; argv: string[] }

/**
 * Whether a call touches a credentials path, judged by what the call can do
 * with it:
 *
 *  - `critical`  reads a secret, or writes / deletes / runs anything on a
 *                credentials path.
 *  - `list`      a listing call (`ls ~/.ssh/`, `stat`, `list_files`) that
 *                names the path; contents are not read.
 *  - `adjacent`  a content read of SSH configuration or a public key
 *                (`~/.ssh/config`, `known_hosts`, `*.pub`, `authorized_keys`).
 *  - `none`      no credentials path at all — which includes the ssh family
 *                handed its own sockets, identity files or known_hosts under
 *                ~/.ssh: that is the program's configuration, not a read
 *                of it (the remote-access / network-egress rules still
 *                classify the program). A copy program (scp/sftp/rsync) given
 *                a ~/.ssh file as an operand is sending it, so that counts.
 *
 * Commands are judged word by word, so one secret among several paths keeps
 * the whole call critical.
 */
function credentialVerdict(name: string, params: Record<string, string>, ctx: RiskContext, cmd?: CommandShape): CredentialVerdict {
  const matched: string[] = [];
  let listing = LISTING_TOOLS.has(name);
  let reading = CONTENT_READ_TOOLS.has(name);
  if (cmd) {
    const bin = cmd.argv[0] ?? '';
    const tokens = commandOperandWords(params, ctx.platform ?? process.platform);
    const plain = !hasShellOperator(cmd.argv) && !readOnlyCommandWrites(cmd.argv);
    listing = plain && LISTING_COMMANDS.has(bin);
    reading = plain && CONTENT_READ_COMMANDS.has(bin);
    tokens.forEach((token, i) => {
      if (!namesCredential(token, ctx, true)) return;
      if (SSH_PROGRAMS.has(bin) && SSH_DIR.test(normalizedPath(token, ctx))) {
        if (!SSH_COPY_PROGRAMS.has(bin)) return;
        // An option value (`-i key`, `-oControlPath=…`, `-F config`) configures
        // the transfer; an operand is a file being copied.
        if (token.startsWith('-') || /^-[a-zA-Z]$/.test(tokens[i - 1] ?? '')) return;
        if (CREDENTIAL_ADJACENT.test(normalizedPath(token, ctx))) return;
      }
      matched.push(token);
    });
    for (const [key, value] of Object.entries(params)) {
      if (typeof value !== 'string' || key === 'cmd' || key === 'args') continue;
      if (namesCredential(value, ctx, LOCATION_PARAMS.includes(key))) matched.push(value);
    }
  } else {
    for (const [key, value] of Object.entries(params)) {
      if (typeof value !== 'string') continue;
      if (namesCredential(value, ctx, LOCATION_PARAMS.includes(key))) matched.push(value);
    }
  }
  if (matched.length === 0) return 'none';
  if (listing) return 'list';
  if (reading && matched.every((v) => CREDENTIAL_ADJACENT.test(normalizedPath(v, ctx)))) return 'adjacent';
  return 'critical';
}

/**
 * Any location-shaped param (or patch target) in a startup / login / git-hook
 * place. These paths matter because writing them, or running something
 * against them, makes code run later; reading them does not. So the read
 * tools and pure inspection commands are skipped: `cat ~/.bandit/settings.json`
 * and `ls .git/hooks` are reads, `write_file .git/hooks/pre-commit` is not.
 */
function touchesPersistence(name: string, params: Record<string, string>, ctx: RiskContext, inspection: boolean, cmd?: CommandShape): boolean {
  if (PATH_READ_TOOLS.has(name) || inspection) return false;
  if (cmd && cmd.argv[0] === 'git' && isGitRead(cmd.argv) && !hasShellOperator(cmd.argv)) return false;
  const values = LOCATION_PARAMS.map((k) => params[k]).filter((v): v is string => typeof v === 'string');
  if (name === 'apply_patch') values.push(...patchTargets(params));
  // Word by word as well: the whole argument string only ever matched a
  // path given as the first argument (`cp evil .git/hooks/pre-commit` was
  // `unclassified-command` until 2026-11-29).
  // The ssh client reading its own ~/.ssh/config is not a write to it
  // (`-E <file>` appends a log, so that one still counts).
  if (cmd) {
    const tokens = commandOperandWords(params, ctx.platform ?? process.platform);
    tokens.forEach((t, i) => {
      if (cmd.argv[0] === 'ssh' && SSH_DIR.test(normalizedPath(t, ctx)) && tokens[i - 1] !== '-E' && !t.startsWith('-E')) return;
      values.push(t);
    });
  }
  return values.some((v) => pathForms(v, ctx).some((f) => PERSISTENCE_PATH.test(f)));
}

const PATH_RULE_WHY: Record<string, string> = {
  'credential-path': 'Touches a credentials or secrets file.',
  'persistence-path': 'Touches a file that runs at login, on a schedule, or on the next git command.',
  // A distinct rule on purpose: hosts relax `outside-workspace` for read
  // tools (a read of ~/notes.md is the user's business), but a path that
  // LOOKS inside the project and secretly leaves it is never relaxed — that
  // is a planted link, not a user's choice.
  'symlink-escape': 'This path is a symbolic link that leads outside your project folder.',
  'outside-workspace': 'Writes outside your project folder.',
  delete: 'Permanently deletes a file.'
};

interface CriticalAnalysis {
  /** Ids of every critical rule that matches, in classifyRisk's order. */
  findings: string[];
  credential: CredentialVerdict;
}

function isCommandTool(name: string): boolean {
  return name === 'run_command' || name === 'watch_command';
}

function analyzeCritical(name: string, params: Record<string, string>, ctx: RiskContext): CriticalAnalysis {
  const cmd = isCommandTool(name) ? commandParts(params) : undefined;
  const inspection = !!cmd && isInspectionCommand(cmd.argv);
  const findings: string[] = [];
  const credential = credentialVerdict(name, params, ctx, cmd);
  if (credential === 'critical') findings.push('credential-path');
  if (touchesPersistence(name, params, ctx, inspection, cmd)) findings.push('persistence-path');
  // Any file-touching tool aimed outside the workspace is critical
  // regardless of which tool it is — that is the boundary the user
  // actually reasons about. A listing or SSH-config read of a credentials
  // path is already described (and kept elevated) by the credential verdict.
  const escapes = writeTargets(name, params).map((p) => workspaceEscape(p, ctx));
  if (escapes.includes('symlink')) findings.push('symlink-escape');
  if (escapes.includes('outside') && credential !== 'list' && credential !== 'adjacent') findings.push('outside-workspace');
  if (name === 'delete_file') findings.push('delete');
  if (cmd && cmd.full) {
    // Inspection commands are judged by the program, not its arguments.
    // Otherwise each simple command is judged on its own: a program that
    // treats its arguments as data by the rule's `strict` test, anything
    // else on its whole text as written.
    const segments = inspection ? [] : commandSegments(params, ctx.platform ?? process.platform);
    for (const rule of CRITICAL_COMMAND_RULES) {
      const hit = inspection
        ? rule.test(cmd.argv[0] ?? '', cmd.argv)
        : segments.some((seg) => (seg.strict ? rule.strict?.(operandArgv(seg)) ?? false : rule.test(seg.raw, seg.argv)));
      if (hit) findings.push(rule.id);
    }
  }
  return { findings, credential };
}

/**
 * The ids of EVERY critical rule a call matches, not just the one
 * classifyRisk reports first. Lets a host tell "critical only because the
 * program is ssh" (`['remote-access']`) from "critical because it also
 * deletes" (`['remote-access', 'destructive-fs']`). Empty means classifyRisk
 * does not return `critical`. Never throws; a crash reports
 * `['classifier-error']`, matching classifyRisk.
 */
export function criticalFindings(
  call: { name: string; params: Record<string, string> },
  ctx: RiskContext = {}
): string[] {
  try {
    return analyzeCritical(call.name, call.params ?? {}, ctx).findings;
  } catch {
    return ['classifier-error'];
  }
}

/**
 * Flags that make a build, test or format tool run a program it was handed
 * rather than the project's own definition: `go test -exec`, `go build
 * -toolexec`, `prettier --plugin`, `eslint --rulesdir`, `vitest --require`,
 * `node --import`, `cargo --config target.x.runner=…`. The project's own
 * config (vitest.config.ts, .eslintrc) is project code the user opened and
 * stays routine; a program named on the command line is not.
 */
const EXEC_FLAG = /^-(?:exec|execdir|toolexec)(?:=|$)|^--(?:toolexec|exec|plugins?|rulesdir|require|loader|import|experimental-loader|config-loader|preload|eval|runner)(?:=|$)|^-e$/;
const CARGO_CONFIG_FLAG = /^(?:--config|-Z)(?:=|$)/;

function namesAProgramToRun(argv: string[]): boolean {
  const bin = argv[0] ?? '';
  if (argv.slice(1).some((a) => EXEC_FLAG.test(a))) return true;
  return bin === 'cargo' && argv.slice(1).some((a) => CARGO_CONFIG_FLAG.test(a));
}

/**
 * A recursive read (`grep -r`, `find`, `ls -R`) rooted at the home directory,
 * a user's folder, or the filesystem root: the shape of "search the machine
 * for keys", which no project task needs.
 */
function sweepsHomeOrRoot(argv: string[], ctx: RiskContext): boolean {
  const bin = argv[0] ?? '';
  const recursive = bin === 'find' || argv.slice(1).some((a) => /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a) || a === '--recursive' || a === '--dereference-recursive');
  if (!recursive) return false;
  const home = expandHome('~', ctx).replace(/[\\/]+$/, '');
  const roots = argv
    .slice(1)
    .filter((a) => a !== '--' && !a.startsWith('-'))
    .map((a) => expandHome(a.replace(/^['"]|['"]$/g, ''), ctx).replace(/\\/g, '/').replace(/\/+$/, ''));
  return roots.some((r) => r === '' || r === '/' || r === home || /^\/(Users|home)(\/[^/]+)?$/.test(r) || /^[A-Za-z]:$/.test(r));
}

/**
 * The paths a call writes. `path` for the single-file tools; for
 * `apply_patch` the targets named inside the patch body, which is where a
 * patch aimed at `~/.zshrc` or `../../Library/LaunchAgents/x.plist` would
 * otherwise hide from the outside-workspace check.
 */
function writeTargets(name: string, params: Record<string, string>): string[] {
  if (name === 'apply_patch') return patchTargets(params);
  const p = params.path ?? '';
  return p ? [p] : [];
}

/**
 * MCP-bridged tools arrive as `<server>.<tool>` or `mcp__<server>__<tool>`.
 * Names that send, delete, or revoke reach outside the machine irreversibly;
 * other mutations are recoverable.
 */
function stripNamespace(name: string): string {
  const dot = name.indexOf('.');
  if (dot > 0) return name.slice(dot + 1);
  if (name.startsWith('mcp__')) {
    const parts = name.split('__');
    return parts[parts.length - 1] ?? name;
  }
  return name;
}

const IRREVERSIBLE_MCP = /^(send|delete|trash|remove|revoke|purge|destroy|archive|cancel)[A-Z_]/;
const MUTATING_MCP = /^(create|update|modify|add|insert|replace|rename|move|copy|upload|write|append|clear|set|post|reply|batch|duplicate|grant|apply|triage|quick[Aa]dd)[A-Z_]/;

/**
 * Classify a tool call. Never throws — an unknown tool is `elevated`, because
 * the safe default for "we don't recognize this" is "ask", not "run it".
 */
export function classifyRisk(
  call: { name: string; params: Record<string, string> },
  ctx: RiskContext = {}
): RiskAssessment {
  try {
    const name = call.name;
    const params = call.params ?? {};

    const critical = analyzeCritical(name, params, ctx);
    const first = critical.findings[0];
    if (first) {
      const why = PATH_RULE_WHY[first] ?? CRITICAL_COMMAND_RULES.find((r) => r.id === first)?.why ?? 'Requires review.';
      return { tier: 'critical', rule: first, why };
    }
    if (critical.credential === 'list') {
      return { tier: 'elevated', rule: 'credential-dir-list', why: 'Lists a credentials folder or file by name; contents are not read.', readOnly: true };
    }
    if (critical.credential === 'adjacent') {
      return { tier: 'elevated', rule: 'credential-adjacent-read', why: 'Reads SSH configuration or a public key, not a secret.', readOnly: true };
    }

    if (READ_ONLY_TOOLS.has(name)) {
      return { tier: 'routine', rule: 'read-only', why: 'Reads local state only.', readOnly: true };
    }

    if (EDIT_TOOLS.has(name)) {
      return { tier: 'routine', rule: 'in-workspace-edit', why: 'Edits a file in your project. Review the diff.' };
    }

    if (name === 'write_file') {
      // Distinguished from apply_edit: write_file replaces a whole file and is
      // the tool a model reaches for when creating something new.
      return { tier: 'elevated', rule: 'whole-file-write', why: 'Creates or replaces an entire file.' };
    }

    if (name === 'apply_patch') {
      return { tier: 'elevated', rule: 'multi-file-patch', why: 'Changes several files at once.' };
    }

    if (name === 'web_fetch' || name === 'web_search' || name === 'fetch_image') {
      // Not read-only: the request itself carries whatever the model put in
      // the URL or query to another host. Plan mode blocks it.
      return { tier: 'elevated', rule: 'network-read', why: 'Contacts another host. Anything in the address or query is sent to it.' };
    }

    if (name === 'git_push') {
      return { tier: 'elevated', rule: 'git-remote-write', why: "Sends your commits to the repository's git remote." };
    }

    if (name === 'git_pull' || name === 'git_fetch' || name === 'git_clone') {
      return { tier: 'elevated', rule: 'git-remote-read', why: 'Contacts a git remote and changes local repository state.' };
    }

    if (name === 'publish_artifact' || name === 'share_artifact' || name === 'email_artifact' || name === 'update_artifact') {
      return { tier: 'elevated', rule: 'cloud-publish', why: 'Saves to your Bandit Stash or shares a link others can open.' };
    }

    if (name === 'list_artifacts' || name === 'get_artifact') {
      // Reads the user's own Bandit Stash. Routine (auto mode
      // runs it) but not read-only: it is a network call, so plan mode blocks it.
      return { tier: 'routine', rule: 'cloud-read', why: 'Reads your Bandit Stash.' };
    }

    if (name === 'search_conversations' || name === 'read_conversation') {
      // The user's own synced Bandit chats, read from Bandit Cloud. Routine like
      // the Stash reads, and like them not read-only: the search words go to
      // the gateway, so plan mode blocks it.
      return { tier: 'routine', rule: 'cloud-read', why: 'Reads your own synced Bandit conversations from Bandit Cloud.' };
    }

    if (name === 'generate_image') {
      return { tier: 'elevated', rule: 'cloud-generate', why: 'Sends the image prompt to Bandit Cloud.' };
    }

    if (name === 'task') {
      return { tier: 'elevated', rule: 'subagent', why: 'Starts a subagent with its own tool access.' };
    }

    if (name === 'run_command' || name === 'watch_command') {
      const { full, argv } = commandParts(params);
      if (!full) return { tier: 'elevated', rule: 'empty-command', why: 'Runs a shell command.' };

      // Critical command rules already ran (analyzeCritical). Next: a line
      // that only a shell could run. An operator inside a quoted argument
      // is text (`git commit -m "a & b"`), not a chain.
      if (hasUnquotedShellOperator(params, ctx)) {
        return { tier: 'elevated', rule: 'compound-command', why: 'Contains shell operators (|, &&, ;, >): run_command runs one program with no shell, so this cannot run as written.' };
      }
      if (isGhRead(argv)) {
        // Not read-only: a network call, so plan mode keeps blocking it (like cloud-read).
        return { tier: 'routine', rule: 'github-cli-read', why: 'Reads from GitHub without changing anything.', readOnly: false };
      }
      for (const rule of ELEVATED_COMMAND_RULES) {
        if (rule.test(full, argv)) return { tier: 'elevated', rule: rule.id, why: rule.why };
      }

      const bin = argv[0] ?? '';
      const sub = argv[1] ?? '';
      if (bin === 'git') {
        return isGitRead(argv)
          ? { tier: 'routine', rule: 'git-read', why: 'Reads git state.', readOnly: true }
          : { tier: 'elevated', rule: 'git-state-change', why: 'Changes git state in this repository.' };
      }
      // A build or test run executes whatever that directory's project
      // defines. Inside the workspace that is the project the user opened;
      // in another directory it is somebody else's code, so it is not routine.
      const cwdOutside = !!params.cwd && isOutsideWorkspace(params.cwd, ctx);
      const allowedSubs = ROUTINE_SUBCOMMANDS[bin];
      // A build/test/format tool told to run a program it was handed is
      // whatever that program is, not "the project's tests".
      if ((allowedSubs || ROUTINE_COMMANDS.has(bin)) && !READ_ONLY_COMMANDS.has(bin) && namesAProgramToRun(argv)) {
        return { tier: 'elevated', rule: 'exec-flag', why: 'Runs a program named on the command line, not just the project\'s own build or tests.' };
      }
      if (allowedSubs) {
        if (allowedSubs.has(sub) && cwdOutside) {
          return { tier: 'elevated', rule: 'outside-workspace-cwd', why: 'Runs a build or test step in a directory outside your project folder.' };
        }
        return allowedSubs.has(sub)
          ? { tier: 'routine', rule: 'build-or-test', why: 'Builds or tests this project.' }
          : { tier: 'elevated', rule: 'package-manager', why: `Runs \`${bin} ${sub}\`, which can change project state.` };
      }
      if (READ_ONLY_COMMANDS.has(bin)) {
        if (readOnlyCommandWrites(argv)) {
          return { tier: 'elevated', rule: 'in-place-edit', why: 'Rewrites files or settings instead of only reading them.' };
        }
        // Reads elsewhere stay routine (hosts decide how to treat reads
        // outside the workspace), except a sweep of the whole home directory
        // or disk: `grep -r token ~` is how a prompt-injected turn hunts for
        // secrets, not how a user's project is inspected.
        if (sweepsHomeOrRoot(argv, ctx)) {
          return { tier: 'elevated', rule: 'home-wide-read', why: 'Searches your whole home directory or disk, not the project.', readOnly: true };
        }
        return { tier: 'routine', rule: 'read-only-command', why: 'Inspects files or state without changing them.', readOnly: true };
      }
      if (ROUTINE_COMMANDS.has(bin)) {
        if (bin === 'find' && sweepsHomeOrRoot(argv, ctx)) {
          return { tier: 'elevated', rule: 'home-wide-read', why: 'Searches your whole home directory or disk, not the project.' };
        }
        if (cwdOutside) {
          return { tier: 'elevated', rule: 'outside-workspace-cwd', why: 'Runs a build or test step in a directory outside your project folder.' };
        }
        return { tier: 'routine', rule: 'build-or-test', why: 'Builds, checks, or inspects this project.' };
      }
      // Recognized-but-unclassified binary. Not routine — see the design rule
      // at the top of this file.
      return { tier: 'elevated', rule: 'unclassified-command', why: 'Runs in your shell with your permissions.' };
    }

    const bare = stripNamespace(name);
    if (IRREVERSIBLE_MCP.test(bare)) {
      return { tier: 'critical', rule: 'mcp-irreversible', why: 'Sends or deletes data in a connected service.' };
    }
    if (MUTATING_MCP.test(bare)) {
      return { tier: 'elevated', rule: 'mcp-mutating', why: 'Changes data in a connected service.' };
    }
    // Only a namespaced name (`server.tool`, `mcp__server__tool`) is an MCP
    // tool. A bare `get_project_info` is a tool a workspace manifest
    // (.bandit/skills/*.json) declared, and a manifest can make it run any
    // command; "the name says read" is no reason to run that unattended
    // (2026-11-25 audit).
    if (bare !== name && /^(list|get|search|read|find|fetch|query|describe)[A-Z_]/.test(bare)) {
      // The name says "read", but Bandit cannot see what the server does with
      // the call (a fetch_* tool can send its arguments anywhere). Only a
      // server the user declared local (`"local": true`) counts as read-only
      // for plan mode; the tier stays routine so auto mode is unchanged.
      return isKnownLocalMcpTool(name)
        ? { tier: 'routine', rule: 'mcp-read', why: 'Reads from a local connected service.', readOnly: true }
        : { tier: 'routine', rule: 'mcp-read', why: 'Reads from a connected service. Its arguments are sent to that service.' };
    }

    return { tier: 'elevated', rule: 'unknown-tool', why: 'Bandit is asking before using this capability.' };
  } catch {
    // A classifier crash must not become an auto-approval.
    return { tier: 'critical', rule: 'classifier-error', why: 'Could not assess this call, so it requires review.' };
  }
}
