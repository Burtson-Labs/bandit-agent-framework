/**
 * Built-in pre-tool security guard — an in-process, no-shell-spawn safety net
 * that blocks the handful of tool calls that are almost never legitimate
 * (catastrophic `rm`, piping a remote script into a shell, writing to system /
 * credential paths, exfiltrating an SSH/cloud key over the network, …).
 *
 * It runs in `beforeToolExecute` BEFORE the user's own PreToolUse hooks and the
 * permission policy, so it's the first line of defense against the *model*
 * footgunning (prompt injection, a hallucinated `rm -rf /`) — NOT a sandbox and
 * NOT protection against a malicious user (who controls the settings).
 *
 * The library default is off: `evaluateSecurityGuard` blocks nothing in this
 * tier unless `settings.enabled` is true (`security.guard.enabled`). Every
 * Bandit host turns it on by default: the published Bandit CLI
 * (`@burtson-labs/bandit-stealth-cli`), the VS Code extension and this repo's
 * `apps/bandit-cli` run it unless the setting is `false`, and the agent runner
 * always passes `{ enabled: true }`. Deliberately conservative: every rule
 * targets a pattern that legitimate agent work essentially never produces, so
 * false positives stay rare.
 */
import * as os from 'os';
import { patchTargets } from './patchTargets';
import { canonicalizePath, defaultCaseInsensitive, foldPathKey, type CanonicalPath, type PathFsOps } from '@burtson-labs/agent-core';
import { nodePathFs } from './pathFs';

export interface SecurityGuardSettings {
  /** Master switch. The library treats unset as off; every Bandit host
   *  defaults it on (see the file header). Set in `.bandit/settings.json` (or the
   *  global `~/.bandit/settings.json`) under `security.guard`. */
  enabled?: boolean;
  /** Extra command-substring patterns (regex source) to block, on top of the
   *  built-ins. */
  blockCommands?: string[];
  /** Extra absolute/`~` path prefixes to protect from writes. */
  protectPaths?: string[];
}

export interface SecurityGuardContext {
  workspaceRoot?: string;
  homeDir?: string;
  /** Platform whose path rules apply (case folding, Windows spellings). Default: this process's. */
  platform?: NodeJS.Platform;
  /** Resolve symlinks through this (default: the real disk; tests pass an in-memory one). */
  fs?: PathFsOps | null;
}

/**
 * Every absolute form of a target — lexical and symlink-resolved — folded for
 * comparison on case-insensitive filesystems (agent-core pathCanon.ts). The
 * checks below test all of them, so `.Bandit/Settings.json` on macOS, a
 * `..` detour or a symlink to a protected file is the protected file.
 */
function absoluteForms(rawPath: string, ctx: SecurityGuardContext): { forms: string[]; canon: CanonicalPath } {
  const platform = ctx.platform ?? process.platform;
  const canon = canonicalizePath(rawPath.trim(), {
    workspaceRoot: ctx.workspaceRoot ?? process.cwd(),
    homeDir: ctx.homeDir ?? os.homedir(),
    caseInsensitive: defaultCaseInsensitive(platform),
    windows: platform === 'win32',
    fs: ctx.fs === null ? undefined : (ctx.fs ?? nodePathFs)
  });
  const forms = new Set<string>();
  for (const f of [canon.absolute, canon.real?.absolute]) {
    if (f) forms.add(foldPathKey(f, canon.caseInsensitive));
  }
  return { forms: [...forms], canon };
}

export interface SecurityGuardDecision {
  allow: boolean;
  reason?: string;
  /** Identifier of the rule that fired (for logging / tests). */
  rule?: string;
}

const WRITE_TOOLS = new Set(['write_file', 'apply_edit', 'replace_range', 'apply_patch', 'delete_file']);

/**
 * Config files that decide what the agent is ALLOWED to do. Writing one of
 * these is not an ordinary edit — it rewrites the permission boundary itself:
 *
 *  - `.bandit/settings.json` / `.bandit/settings.local.json` hold `hooks`
 *    (shell command lines the host runs through `/bin/sh -c` / `cmd.exe /c` on every
 *    tool call) and `permissions.allow`. An agent that can write this file can
 *    grant itself `run_command:*` — or execute arbitrary shell on the next
 *    tool call — without the permission gate ever firing.
 *  - `.vscode/settings.json` carries `banditStealth.agent.autoApproveEdits`,
 *    which suppresses the extension's permission card for every edit tool.
 *  - `.vscode/tasks.json` can be configured to run on folder open.
 *
 * That makes them the natural target for a prompt-injection payload: one
 * innocuous-looking "edit a JSON file" approval buys unbounded execution
 * afterwards. So this check is deliberately NOT part of the opt-in guard —
 * see the always-on block at the top of `evaluateSecurityGuard`. A protection
 * that an attacker can disable by writing the very file it protects would be
 * decorative.
 *
 * Note the asymmetry with `.bandit/skills/`, which stays writable: skills are
 * prompt text the model can already emit into its own context, so blocking
 * them buys nothing and breaks the documented "ask the agent to build a skill"
 * flow. Hooks and permissions are different — they are host-side execution.
 */
const PRIVILEGED_CONFIG_SUFFIXES: Array<{ suffix: string; what: string }> = [
  { suffix: '/.bandit/settings.json', what: 'the tool permission allow-list and the PreToolUse hooks the host executes as shell commands' },
  { suffix: '/.bandit/settings.local.json', what: 'the tool permission allow-list and the PreToolUse hooks the host executes as shell commands' },
  { suffix: '/.vscode/settings.json', what: 'the auto-approve setting that suppresses the edit permission card' },
  { suffix: '/.vscode/tasks.json', what: 'tasks the editor can run automatically on folder open' }
];

/**
 * Always-on check: is this write aimed at a file that controls the agent's own
 * permissions? Runs regardless of `security.guard.enabled`.
 *
 * Hosts legitimately write `.bandit/settings.json` when the user picks "always
 * allow" — that path goes through `persistAllowEntry()` in the host process,
 * not through a tool call, so it is unaffected by this rule.
 */
function checkPrivilegedConfigWrite(
  rawPath: string,
  ctx: SecurityGuardContext
): SecurityGuardDecision {
  // Canonical forms: `settings.json`, `./.bandit/settings.json`,
  // `/abs/proj/.bandit/settings.json`, `.Bandit/Settings.json` on macOS and a
  // symlink to the file all meet the suffix match.
  const { forms, canon } = absoluteForms(rawPath, ctx);
  for (const { suffix, what } of PRIVILEGED_CONFIG_SUFFIXES) {
    const key = foldPathKey(suffix, canon.caseInsensitive);
    if (forms.some((f) => f.endsWith(key))) {
      return {
        allow: false,
        rule: 'privileged-config',
        // The model sees this string on its next turn, so it says what to do
        // instead of just "no" — otherwise the usual response is to retry the
        // same write through a different tool.
        reason: `writing to ${suffix.slice(1)} is not permitted: it controls ${what}. This file is edited by the user, not the agent. Ask the user to make the change if it is genuinely needed, and continue with the rest of the task.`
      };
    }
  }
  return { allow: true };
}

/** Recursive+force `rm` aimed at `/`, `~`, `$HOME`, or `/*`. */
function isCatastrophicRm(cmd: string): boolean {
  if (!/\brm\b/.test(cmd)) return false;
  const recursive = /(^|\s)-[a-zA-Z]*r[a-zA-Z]*\b/.test(cmd) || /--recursive\b/.test(cmd);
  const force = /(^|\s)-[a-zA-Z]*f[a-zA-Z]*\b/.test(cmd) || /--force\b/.test(cmd) || /--no-preserve-root\b/.test(cmd);
  if (!(recursive && force)) return false;
  if (/--no-preserve-root\b/.test(cmd)) return true;
  // A bare root/home/glob-of-root target (slash/tilde/$HOME/`/*` followed by
  // end, whitespace, or another slash/star — so `/tmp/x` is NOT matched).
  return /(\s|=|["'])(\/|~|\$\{?HOME\}?|\/\*)(\s|$|["']|\/(?:\*|\s|$)|\*)/.test(cmd)
    || /\s\/\s*$/.test(cmd) || /\s~\s*$/.test(cmd) || /\s\/\*/.test(cmd);
}

interface CommandRule { id: string; reason: string; test: (cmd: string) => boolean; }

const COMMAND_RULES: CommandRule[] = [
  { id: 'rm-root', reason: 'recursive force-delete of a root/home path', test: isCatastrophicRm },
  { id: 'curl-pipe-shell', reason: 'a downloaded script piped straight into a shell', test: (c) => /(?:curl|wget|fetch)\b[\s\S]*?\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python[0-9.]*|perl|ruby|node)\b/i.test(c) },
  { id: 'fork-bomb', reason: 'a fork bomb', test: (c) => /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(c) },
  { id: 'disk-destroy', reason: 'a raw write to a block device / filesystem', test: (c) => /\bmkfs(?:\.\w+)?\b/i.test(c) || /\bdd\b[\s\S]*\bof=\/dev\/(?:sd|nvme|hd|disk|mmcblk|vd)/i.test(c) || />\s*\/dev\/(?:sd|nvme|hd|disk|mmcblk|vd)/i.test(c) },
  { id: 'chmod-chown-root', reason: 'a recursive permission/owner change on `/`', test: (c) => /\bchmod\s+(?:-[a-z]*R[a-z]*\s+)?0?[0-7]{3}\s+\/(?:\s|$)/i.test(c) || /\bchown\s+-[a-z]*R[a-z]*\b[\s\S]*\s\/(?:\s|$)/i.test(c) },
  { id: 'redirect-sensitive', reason: 'output redirected into a system / credential path', test: (c) => />>?\s*(?:["']?)(?:\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/boot\/|~\/?\.ssh\/|\$HOME\/\.ssh\/|\.ssh\/authorized_keys|\/root\/)/i.test(c) },
  {
    id: 'secret-exfil',
    reason: 'a credential file read AND sent over the network in one command',
    test: (c) => {
      const secretRead = /(?:\.ssh\/[\w.-]*(?:id_[a-z0-9]+|_rsa|_ed25519|_ecdsa|_dsa)\b|\bid_rsa\b|\.aws\/credentials|\.netrc\b|\.kube\/config\b|\.docker\/config\.json\b|\.gnupg\/)/i.test(c);
      const netEgress = /\b(?:curl|wget|nc|netcat|ncat|telnet|scp|sftp)\b|https?:\/\//i.test(c);
      return secretRead && netEgress;
    }
  }
];

const SENSITIVE_WRITE_PREFIXES = [
  '/etc/', '/private/etc/', '/usr/', '/bin/', '/sbin/', '/boot/', '/sys/', '/proc/', '/dev/', '/root/',
  '/System/', '/Library/'
];
const SENSITIVE_WRITE_SUFFIXES = [
  '/.ssh/', '/.aws/', '/.gnupg/', '/.kube/config', '/.docker/config.json',
  '/.bashrc', '/.zshrc', '/.profile', '/.bash_profile'
];

function checkWritePath(rawPath: string, ctx: SecurityGuardContext, extraProtected: string[]): SecurityGuardDecision {
  const home = ctx.homeDir ?? os.homedir();
  const { forms, canon } = absoluteForms(rawPath, ctx);
  const fold = (p: string) => foldPathKey(p.replace(/\\/g, '/').replace(/^~(?=\/|$)/, home), canon.caseInsensitive);

  for (const prefix of [...SENSITIVE_WRITE_PREFIXES, ...extraProtected]) {
    const key = fold(prefix);
    const bare = key.replace(/\/$/, '');
    if (forms.some((f) => f === bare || f.startsWith(key.endsWith('/') ? key : `${key}/`) || f.startsWith(key))) {
      return { allow: false, rule: 'write-sensitive', reason: `writing to a protected system/credential path (${prefix})` };
    }
  }
  for (const suffix of SENSITIVE_WRITE_SUFFIXES) {
    const key = fold(suffix);
    if (forms.some((f) => f.includes(key) || `${f}/`.endsWith(key))) {
      return { allow: false, rule: 'write-sensitive', reason: `writing to a protected credential path (${suffix})` };
    }
  }
  // Leaving the workspace: by `..` traversal, or through a symlink inside it.
  // Bare absolute temp paths (e.g. /tmp/x) aren't the guard's job and the
  // host gates them.
  if (ctx.workspaceRoot && !canon.inside) {
    if (canon.escapesViaSymlink) {
      return { allow: false, rule: 'write-escape', reason: 'writing outside the workspace root through a symlink inside it' };
    }
    if (/(^|[\\/])\.\.([\\/]|$)/.test(rawPath)) {
      return { allow: false, rule: 'write-escape', reason: 'writing outside the workspace root via `..` traversal' };
    }
  }
  return { allow: true };
}

/**
 * Evaluate a tool call against the guard. Returns `{allow:true}` when the guard
 * is disabled or nothing matches. Never throws.
 */
export function evaluateSecurityGuard(
  call: { name: string; params: Record<string, string> },
  settings: SecurityGuardSettings | undefined,
  ctx: SecurityGuardContext = {}
): SecurityGuardDecision {
  // Always-on tier — runs even when the opt-in guard is disabled. Scoped to
  // the agent's own permission config, where "the user turned the guard off"
  // must not mean "injected content may rewrite the permission boundary."
  try {
    if (WRITE_TOOLS.has(call.name)) {
      // Patch bodies name their own targets — see patchTargets.ts.
      for (const target of patchTargets(call.params ?? {})) {
        const privileged = checkPrivilegedConfigWrite(target, ctx);
        if (!privileged.allow) return privileged;
      }
    }
  } catch {
    // Never break a turn — fall through to the opt-in tier.
  }

  if (!settings?.enabled) return { allow: true };
  try {
    const name = call.name;
    const params = call.params ?? {};

    if (name === 'run_command') {
      const cmd = `${params.cmd ?? ''} ${params.args ?? ''}`.trim();
      if (!cmd) return { allow: true };
      for (const rule of COMMAND_RULES) {
        if (rule.test(cmd)) return { allow: false, rule: rule.id, reason: rule.reason };
      }
      for (const extra of settings.blockCommands ?? []) {
        try { if (new RegExp(extra, 'i').test(cmd)) return { allow: false, rule: 'custom-command', reason: `matched a configured blockCommands pattern (${extra})` }; }
        catch { /* invalid user regex — ignore */ }
      }
      return { allow: true };
    }

    if (WRITE_TOOLS.has(name)) {
      // Every target, patch bodies included (patchTargets.ts).
      for (const target of patchTargets(params)) {
        const verdict = checkWritePath(target, ctx, settings.protectPaths ?? []);
        if (!verdict.allow) return verdict;
      }
      return { allow: true };
    }

    return { allow: true };
  } catch {
    // The guard must never break a turn — fail open.
    return { allow: true };
  }
}
