/**
 * Permission policy for tool execution.
 *
 * Hosts (CLI, VS Code extension) consult the policy BEFORE a tool runs.
 * The policy returns one of:
 *   - 'allow' : proceed without prompting
 *   - 'ask'   : prompt the user (host decides how — modal, [y/N], etc.)
 *   - 'deny'  : abort, model sees a blocked-tool result
 *
 * Patterns can target a tool by name ("write_file") or a tool+arg filter
 * ("write_file:src/**", "run_command:npm test*"). Glob matching uses the
 * same minimal engine as host-kit/mentions — *, **, ?, and {a,b}.
 *
 * Config shape in .bandit/settings.json:
 *
 *   {
 *     "permissions": {
 *       "allow": ["read_file", "list_files", "search_code", "write_file:docs/**"],
 *       "deny":  ["run_command:rm *"],
 *       "ask":   ["write_file", "run_command"]
 *     }
 *   }
 *
 * Evaluation order: deny > allow > ask > default.
 * Default for the known read-only local tools (READ_ONLY_TOOLS) and for
 * read-named tools of an MCP server marked `"local": true` is 'allow'.
 * Default for EVERYTHING else is 'ask' — a tool Bandit cannot vouch for as
 * read-only is not run on a name alone.
 *
 * Until 2026-10-31 the default was the other way round: only five named
 * tools asked and anything else ran. That let `watch_command` (the same
 * allow-list as run_command), `test_run` (the repository's own test script),
 * the local-git writers and any tool a workspace skill defined — including
 * one that runs a command — execute in the default `ask` mode with no card.
 * Auto mode is unaffected by the inversion: `decidePermission` still runs
 * `routine` calls unprompted, and read-only names stay routine.
 */

import {
  allowCandidates,
  canonicalizePath,
  commandWrites,
  denyCandidates,
  foldPathKey,
  normalizePathPattern,
  pathGlobOverlaps,
  type CommandPathOp,
  type PathCanonOptions
} from '@burtson-labs/agent-core';

export type PermissionDecision = 'allow' | 'ask' | 'deny';

export interface PermissionPolicy {
  allow: string[];
  deny: string[];
  ask: string[];
}

/**
 * Local tools that inspect and change nothing. The only built-in names that
 * run without a prompt by default, and the names plan mode lets through
 * (riskTiers.ts reads the same set). A tool that executes anything — a test
 * runner, a git writer, a subagent, a workspace skill's command — is not
 * here on purpose; it asks until the user or the mode says otherwise.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read_file', 'list_files', 'ls', 'search_code', 'find_directory',
  'read_memory', 'todo_write', 'check_task', 'list_tasks', 'ask_user',
  // Built-in git readers. `git status|log|diff` via run_command is already
  // routine (ROUTINE_GIT); the dedicated tools fell through to unknown-tool and
  // were sent to the auto-mode reviewer or the permission prompt.
  'git_status', 'git_log', 'git_diff',
  // Host read tools: session task and dev-server inspection (CLI), the
  // repository's test-file listing and semantic index (agent-core skills),
  // the diff review and the IDE's self-description.
  'check_monitor', 'list_servers', 'server_output', 'list_test_files',
  'semantic_search', 'review_changes', 'explain', 'stealth_about', 'read_pdf'
]);

/** Tools that mutate state or execute code and therefore require ask-by-default. */
const DANGEROUS_TOOLS = new Set(['write_file', 'apply_edit', 'replace_range', 'apply_patch', 'run_command']);

/**
 * Built-in tools that contact another host or publish data, and therefore ask
 * by default. The model chooses their arguments, so anything it puts in a URL,
 * a search query or a pushed commit leaves the machine; a prompt injection in a
 * file or a fetched page could use that. Asking keeps that a user decision.
 * Explicit allow rules and the auto/dangerous modes still apply as before.
 *
 * Captured 2026-10-21 (egress audit): web_fetch, fetch_image, git_push and
 * publish_artifact all ran without a prompt in the default `ask` mode,
 * because the evaluator defaulted to 'allow' for anything not in
 * DANGEROUS_TOOLS.
 */
export const NETWORK_TOOLS: ReadonlySet<string> = new Set([
  'web_fetch',
  'web_search',
  'fetch_image',
  // Git remote operations (agent-core core/git skill).
  'git_push',
  'git_pull',
  'git_fetch',
  'git_clone',
  // Bandit Stash (formerly Artifacts) and image generation.
  'publish_artifact',
  'share_artifact',
  'email_artifact',
  'update_artifact',
  'delete_artifact',
  'restore_artifact',
  'list_artifacts',
  'get_artifact',
  'generate_image',
  // Conversation recall: the user's own synced Bandit chats, from Bandit Cloud.
  'search_conversations',
  'read_conversation'
]);

/**
 * MCP servers the user has declared local (`"local": true` on a stdio entry in
 * mcp-servers.json). Their read-named tools keep running without a prompt;
 * every other MCP tool asks by default, because Bandit cannot see what a
 * server does with a call. Populated by loadMcpServersConfig.
 */
const localMcpServers = new Set<string>();

/** Record which configured MCP servers are declared local. */
export function setMcpServerLocal(serverName: string, local: boolean): void {
  if (local) localMcpServers.add(serverName);
  else localMcpServers.delete(serverName);
}

/** Server name of a namespaced MCP tool (`server.tool` / `mcp__server__tool`), or null. */
export function mcpServerOf(toolName: string): string | null {
  if (toolName.startsWith('mcp__')) {
    const parts = toolName.split('__');
    return parts.length >= 3 && parts[1] ? parts[1] : null;
  }
  const dot = toolName.indexOf('.');
  return dot > 0 ? toolName.slice(0, dot) : null;
}

/** True for a namespaced MCP tool whose server is declared local. */
export function isKnownLocalMcpTool(toolName: string): boolean {
  const server = mcpServerOf(toolName);
  return server !== null && localMcpServers.has(server);
}

/**
 * Does this tool reach the network or publish? Built-in network tools, and
 * any MCP tool whose server is not declared local. Hosts use this for the
 * ask-by-default rule, the offline switch and the approval card's wording.
 */
export function isNetworkTool(toolName: string): boolean {
  if (NETWORK_TOOLS.has(toolName)) return true;
  return mcpServerOf(toolName) !== null && !isKnownLocalMcpTool(toolName);
}

/**
 * Mutating-tool name patterns used to gate MCP-bridged tools that
 * aren't in the static DANGEROUS_TOOLS set. Catches tools whose names
 * imply they change state outside Bandit's process — Gmail filters,
 * Calendar events, Drive files, etc. — so the user sees a permission
 * card before the agent silently archives 200 emails or creates a
 * filter that auto-trashes mail.
 *
 * Captured 2026-05-25: bandit-logic ran createFilter +
 * modifyMessageLabels + trashMessage without any permission prompt
 * because they're all MCP-bridged tools and the evaluator defaulted
 * to 'allow' for anything not in DANGEROUS_TOOLS. The user had no
 * idea the inbox was being changed until after the fact.
 *
 * Read-only patterns (list*, get*, search*, read*) are deliberately
 * NOT in this list — auto-allowing those keeps the agent able to
 * browse without prompt-spam. The principle: ask before write,
 * allow read by default.
 */
const MUTATING_PATTERNS: RegExp[] = [
  /^create[A-Z_]/,        // createFilter, createLabel, createEvent, createFolder, create_event
  /^update[A-Z_]/,        // updateDraft, updateEvent, updateSpreadsheet
  /^modify[A-Z_]/,        // modifyMessageLabels, modify_message_labels
  /^delete[A-Z_]/,        // deleteEvent, deleteFile, deleteFilter
  /^remove[A-Z_]/,        // removeLabel, removeMember
  /^trash[A-Z_]/,         // trashMessage
  /^archive[A-Z_]/,       // archiveMessage
  /^move[A-Z_]/,          // moveFile, moveMessage
  /^send[A-Z_]/,          // sendEmail, sendDraft, sendMessage
  /^post[A-Z_]/,          // postMessage, postComment
  /^add[A-Z_]/,           // addComment, addMember (catches additive mutations too)
  /^insert[A-Z_]/,        // insertText, insertEvent
  /^replace[A-Z_]/,       // replaceTableRowData, findAndReplace
  /^rename[A-Z_]/,        // renameSheet, renameTab, renameFile
  /^duplicate[A-Z_]/,     // duplicateSheet
  /^batch[A-Z_]/,         // batchWrite, batchUpdate
  /^write[A-Z_]/,         // writeSpreadsheet
  /^append[A-Z_]/,        // appendTableRows, appendToGoogleDoc, appendSpreadsheetRows
  /^clear[A-Z_]/,         // clearSpreadsheetRange
  /^copy[A-Z_]/,          // copyFile, copySheetTo (creates a new resource)
  /^upload[A-Z_]/,        // uploadFile
  /^revoke[A-Z_]/,        // revokeAccess
  /^grant[A-Z_]/,         // grantPermission
  /^triage[A-Z_]/,        // triageInbox (writes label/state)
  /^apply[A-Z_]/,         // applyTextStyle, applyParagraphStyle (modifies docs)
  /^set[A-Z_]/,           // setCellBorders, setRowHeights, setColumnWidths
  /^protect[A-Z_]/,       // protectRange
  /^group[A-Z_]/,         // groupRows
  /^ungroup[A-Z_]/,       // ungroupAllRows
  /^freeze[A-Z_]/,        // freezeRowsAndColumns
  /^auto[Rr]esize/,       // autoResizeColumns / autoResizeRows
  /^reply[A-Z_]/,         // replyToComment, replyToSheetsComment
  /^cancel[A-Z_]/,        // cancelEvent
  /^quick[Aa]dd/,         // quickAddEvent
];

/**
 * Strip the MCP namespace prefix (e.g. "burtson-labs.createFilter" →
 * "createFilter") before pattern-testing. Tools registered via
 * mcpToolToAgentTool get a "<server>.<tool>" naming convention; the
 * mutating-verb test operates on the tool name itself.
 */
function stripMcpNamespace(toolName: string): string {
  const dotIdx = toolName.indexOf('.');
  if (dotIdx > 0) return toolName.slice(dotIdx + 1);
  // mcp__server__tool naming convention (alternate)
  const underIdx = toolName.indexOf('__');
  if (underIdx > 0 && toolName.startsWith('mcp__')) {
    const after = toolName.slice(underIdx + 2);
    const next = after.indexOf('__');
    return next > 0 ? after.slice(next + 2) : after;
  }
  return toolName;
}

/**
 * Does this tool's name look like a mutating operation?
 * Used as the default-ask gate for MCP-bridged tools that aren't
 * declared in the in-tree DANGEROUS_TOOLS set.
 */
function looksMutating(toolName: string): boolean {
  const bareName = stripMcpNamespace(toolName);
  return MUTATING_PATTERNS.some((re) => re.test(bareName));
}

export const emptyPolicy = (): PermissionPolicy => ({ allow: [], deny: [], ask: [] });

/**
 * Merge two policies. Used to combine workspace settings with session
 * overrides (e.g. the user's "always allow for this session" choices).
 */
export function mergePolicies(a: PermissionPolicy, b: PermissionPolicy): PermissionPolicy {
  return {
    allow: [...new Set([...a.allow, ...b.allow])],
    deny: [...new Set([...a.deny, ...b.deny])],
    ask: [...new Set([...a.ask, ...b.ask])]
  };
}

/**
 * Tools whose primary parameter is a file or directory path. Their rules are
 * matched on the canonical path (agent-core security/pathCanon.ts), never on
 * the raw spelling: `./security/x`, `security/../security/x`,
 * `/abs/ws/security/x`, `security\\x` and — with `fs` — a symlink into
 * `security/` all meet `write_file:security/**`.
 */
export const PATH_PERMISSION_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'write_file',
  'apply_edit',
  'replace_range',
  'apply_patch',
  'delete_file',
  'list_files',
  'ls',
  'read_pdf',
  'find_directory',
  'move_file',
  'rename_file',
  'copy_file',
  'create_directory',
  'mkdir',
  'edit_notebook',
  'notebook_edit',
  'view_image'
]);

/**
 * How the host canonicalises paths for rule matching. `workspaceRoot` makes
 * relative and absolute spellings meet; `fs` (nodePathFs) resolves symlinks;
 * `caseInsensitive` folds case (macOS, Windows). `paths` lists every target
 * the call touches (an apply_patch body names several; `toolPathTargets`):
 * a deny on any target denies, an allow must cover every target.
 */
export interface PermissionPathContext extends PathCanonOptions {
  paths?: string[];
}

/**
 * Evaluate the policy for a tool invocation. Returns the decision.
 *
 * @param toolName     Tool being invoked (e.g. "write_file")
 * @param primary      The first meaningful param value (path, cmd, url…)
 *                     used for fine-grained pattern matching. Empty
 *                     string if unknown.
 * @param policy       Merged workspace + session policy.
 * @param primaryFull  Optional fuller representation of the invocation
 *                     used for pattern matching alongside `primary`.
 *                     For `run_command` the host should pass the full
 *                     command line ("git push origin main") so glob
 *                     patterns like `run_command:git *` and
 *                     `run_command:rm *` work intuitively. When
 *                     omitted (default) only `primary` is consulted —
 *                     preserves the original semantics for callers
 *                     that don't need the wider match.
 * @param pathCtx      For path tools (PATH_PERMISSION_TOOLS, or any call
 *                     with `pathCtx.paths`): how to canonicalise. Without
 *                     it a path tool's primary is still normalised
 *                     lexically (`./`, `..`, `//`, `\\`); pass the
 *                     workspace root, `fs` and case folding for the rest.
 */
export function evaluatePermission(
  toolName: string,
  primary: string,
  policy: PermissionPolicy,
  primaryFull?: string,
  pathCtx?: PermissionPathContext
): PermissionDecision {
  const targets = pathTargetsOf(toolName, primary, pathCtx);
  if (targets) {
    const canon = targets.map((t) => canonicalizePath(t, pathCtx ?? {}));
    if (canon.some((c) => matchesPathRule(toolName, denyCandidates(c), policy.deny, c.caseInsensitive, true, pathCtx))) return 'deny';
    if (canon.every((c) => matchesPathRule(toolName, allowCandidates(c), policy.allow, c.caseInsensitive, false, pathCtx))) return 'allow';
    if (canon.some((c) => matchesPathRule(toolName, denyCandidates(c), policy.ask, c.caseInsensitive, true, pathCtx))) return 'ask';
    return defaultDecision(toolName);
  }
  // Deny has highest precedence — explicit deny wins over explicit allow.
  if (matchesAny(toolName, primary, policy.deny, primaryFull)) return 'deny';
  // A command that writes a file: its canonical command line meets command
  // deny rules (`run_command:rm security/*` vs `rm ./security/x`), and the
  // files it writes meet the workspace's file deny rules
  // (`write_file:security/**` vs `echo x > security/../security/x`).
  // Protective only: these never allow anything.
  // Every path operand counts (rm, mv/cp/ln/rsync sources AND destinations,
  // find -delete), by every spelling, as a pattern when it is one (`sec*`,
  // `$X`), and with everything below it when the command is recursive.
  if (COMMAND_TOOLS.has(toolName) && primaryFull) {
    const writes = commandWrites(primaryFull, pathCtx ?? {});
    if (writes.variants.some((v) => matchesAny(toolName, primary, policy.deny, v))) return 'deny';
    if (commandTouchesPathRule(writes.ops, policy.deny, pathCtx)) return 'deny';
    if (writes.variants.some((v) => matchesAny(toolName, primary, policy.ask, v))) return 'ask';
    if (commandTouchesPathRule(writes.ops, policy.ask, pathCtx)) return 'ask';
  }
  if (matchesAny(toolName, primary, policy.allow, primaryFull)) return 'allow';
  if (matchesAny(toolName, primary, policy.ask, primaryFull)) return 'ask';
  return defaultDecision(toolName);
}

/**
 * Does any of `patterns` match this call, with the same semantics as
 * `evaluatePermission`? `as: 'allow'` tests only the canonical path (what an
 * allow rule may match); `as: 'deny'` tests every spelling (deny and ask
 * rules). Hosts that ask "did the user write a rule for this?" use it instead
 * of probing evaluatePermission with a list moved into another slot, which
 * would give an allow list deny semantics.
 */
export function permissionRuleMatches(
  toolName: string,
  primary: string,
  patterns: string[],
  as: 'allow' | 'deny',
  primaryFull?: string,
  pathCtx?: PermissionPathContext
): boolean {
  const targets = pathTargetsOf(toolName, primary, pathCtx);
  if (targets) {
    const canon = targets.map((t) => canonicalizePath(t, pathCtx ?? {}));
    return as === 'allow'
      ? canon.every((c) => matchesPathRule(toolName, allowCandidates(c), patterns, c.caseInsensitive, false, pathCtx))
      : canon.some((c) => matchesPathRule(toolName, denyCandidates(c), patterns, c.caseInsensitive, true, pathCtx));
  }
  if (matchesAny(toolName, primary, patterns, primaryFull)) return true;
  if (as === 'deny' && COMMAND_TOOLS.has(toolName) && primaryFull) {
    const writes = commandWrites(primaryFull, pathCtx ?? {});
    return writes.variants.some((v) => matchesAny(toolName, primary, patterns, v)) || commandTouchesPathRule(writes.ops, patterns, pathCtx);
  }
  return false;
}

/** Tools whose primaryFull is a command line. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['run_command', 'watch_command', 'run_background_command']);
/** File-writing tools whose deny rules also cover a command writing the same file. */
const FILE_WRITE_TOOLS = ['write_file', 'apply_edit', 'replace_range', 'apply_patch', 'delete_file'];
/** Tools whose rules cover a command reading (copying) the same file. */
const READ_RULE_TOOLS = ['read_file'];

/**
 * Does any path operation of a command meet a file rule in `patterns`?
 * Writes and deletes meet the file-writing tools' rules, reads (cp / rsync
 * sources) meet `read_file` rules. A literal path is matched by every
 * spelling; a pattern operand (`security/*`, `sec*\/x`, `$X`) or a recursive
 * one (`rm -r dir`, `mv dir`, `rsync --delete src/ dir`) by overlap: it is
 * denied when it COULD name a path the rule covers, never allowed by default.
 */
export function commandTouchesPathRule(ops: readonly CommandPathOp[], patterns: string[], pathCtx?: PermissionPathContext): boolean {
  for (const op of ops) {
    const tools = op.role === 'read' ? READ_RULE_TOOLS : FILE_WRITE_TOOLS;
    const c = canonicalizePath(op.path, pathCtx ?? {});
    const candidates = denyCandidates(c);
    if (!op.glob && tools.some((tool) => matchesPathRule(tool, candidates, patterns, c.caseInsensitive, true, pathCtx, true))) return true;
    if (!op.glob && !op.recursive) continue;
    const forms = new Set<string>(candidates);
    if (op.recursive) {
      // The folder and everything in it; the workspace root (or a folder
      // holding it) reaches every relative rule.
      if (c.relative === '' || c.real?.relative === '' || holdsRoot(c, pathCtx)) forms.add('**');
      for (const f of [...forms]) if (f !== '**') forms.add(`${f.replace(/\/+$/, '')}/**`);
    }
    for (const tool of tools) {
      for (const ruleForm of pathRuleForms(tool, patterns, c.caseInsensitive, true, pathCtx)) {
        // A rule that matches anywhere (`**/.env`) overlaps every folder. For a
        // folder being deleted or read (archived, copied out, searched), look
        // at what is in it instead (bounded; over the bound, the overlap answer
        // stands). A folder being written into may receive new files, so the
        // overlap stands for writes.
        if (!op.glob && op.role !== 'write' && /^[*?[{]/.test(ruleForm)) {
          const found = treeMatches(c, ruleForm, pathCtx);
          if (found !== null) {
            if (found) return true;
            continue;
          }
        }
        for (const f of forms) if (pathGlobOverlaps(f, ruleForm, c.caseInsensitive)) return true;
      }
    }
  }
  return false;
}

const TREE_WALK_LIMIT = 5000;

/**
 * Does anything inside the folder `c` meet `ruleForm`? Symlinks are not
 * followed (rm -r removes the link; tar and cp -r keep it as a link). Null
 * when the host cannot list folders or the tree is larger than
 * TREE_WALK_LIMIT entries.
 */
function treeMatches(c: ReturnType<typeof canonicalizePath>, ruleForm: string, pathCtx?: PermissionPathContext): boolean | null {
  const fs = pathCtx?.fs;
  const start = c.real?.absolute ?? c.absolute;
  if (!fs?.readdir || !start) return null;
  if (fs.lstat(start) !== 'dir') return false;
  const re = globToRegex(ruleForm);
  const queue = [start];
  let seen = 0;
  while (queue.length) {
    const dir = queue.shift() as string;
    const names = fs.readdir(dir);
    if (names === null) return null;
    for (const name of names) {
      if (++seen > TREE_WALK_LIMIT) return null;
      const abs = `${dir.replace(/\/+$/, '')}/${name}`;
      if (denyCandidates(canonicalizePath(abs, pathCtx ?? {})).some((x) => re.test(x))) return true;
      if (fs.lstat(abs) === 'dir') queue.push(abs);
    }
  }
  return false;
}

/** The path (lexical or real) is the workspace root or a folder above it. */
function holdsRoot(c: ReturnType<typeof canonicalizePath>, pathCtx?: PermissionPathContext): boolean {
  if (!pathCtx?.workspaceRoot) return false;
  const root = canonicalizePath(pathCtx.workspaceRoot, { ...pathCtx, workspaceRoot: undefined });
  const roots = [root.absolute, root.real?.absolute].filter((x): x is string => !!x).map((r) => foldPathKey(r, c.caseInsensitive));
  const paths = [c.absolute, c.real?.absolute].filter((x): x is string => !!x).map((p) => foldPathKey(p, c.caseInsensitive));
  return paths.some((p) => roots.some((r) => r === p || r.startsWith(p === '/' ? '/' : `${p}/`)));
}

function pathTargetsOf(toolName: string, primary: string, pathCtx?: PermissionPathContext): string[] | null {
  const given = (pathCtx?.paths ?? []).filter((p) => typeof p === 'string' && p.trim());
  if (given.length) return given;
  return PATH_PERMISSION_TOOLS.has(toolName) && primary ? [primary] : null;
}

function defaultDecision(toolName: string): PermissionDecision {
  // Default: dangerous tools require explicit permission, read-only are OK.
  // MCP-bridged tools whose names imply they mutate external state
  // (createFilter, trashMessage, modifyMessageLabels, sendEmail, etc.)
  // also default to 'ask' — without this, every MCP tool gets auto-
  // allowed and the user has no chance to stop the agent before it
  // archives 200 emails or creates a forwarding rule.
  if (DANGEROUS_TOOLS.has(toolName)) return 'ask';
  if (looksMutating(toolName)) return 'ask';
  // Network-capable tools (web, image, git remote, artifacts) and MCP tools
  // from servers not declared local ask before they contact anything.
  if (isNetworkTool(toolName)) return 'ask';
  if (READ_ONLY_TOOLS.has(toolName)) return 'allow';
  // A read-named tool of an MCP server the user declared local.
  if (isKnownLocalMcpTool(toolName)) return 'allow';
  // Anything else — a test runner, a git writer, a subagent, a tool a
  // workspace skill defined — is not known to be read-only, so it asks.
  return 'ask';
}

/**
 * Path-rule match: the rule's path is normalised like the candidates
 * (separators, `./`, case). `protective` (deny/ask) also lets `dir/**`
 * cover `dir` itself, so deleting or listing the folder is caught too.
 */
function matchesPathRule(
  toolName: string,
  candidates: string[],
  patterns: string[],
  caseInsensitive: boolean,
  protective: boolean,
  pathCtx?: PermissionPathContext,
  pathRulesOnly = false
): boolean {
  if (!pathRulesOnly && patterns.some((raw) => raw.trim() === toolName)) return true;
  for (const form of pathRuleForms(toolName, patterns, caseInsensitive, protective, pathCtx)) {
    const re = globToRegex(form);
    if (candidates.some((c) => re.test(c))) return true;
  }
  return false;
}

/** The normalised path forms of `toolName:<path>` rules in `patterns`. */
function pathRuleForms(
  toolName: string,
  patterns: string[],
  caseInsensitive: boolean,
  protective: boolean,
  pathCtx?: PermissionPathContext
): string[] {
  const out: string[] = [];
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    const colon = pattern.indexOf(':');
    if (colon === -1) continue;
    if (pattern.slice(0, colon) !== toolName) continue;
    const arg = normalizePathPattern(pattern.slice(colon + 1), caseInsensitive);
    const forms = [arg];
    // The rule's literal folder, resolved the way the path was (symlinks,
    // `~`, the workspace root): `read_file:/tmp/x/*` meets a real path under
    // /private/tmp/x, and `/home/...` meets /System/Volumes/Data/home on macOS.
    const real = realPatternForm(pattern.slice(colon + 1), caseInsensitive, pathCtx);
    if (real && real !== arg) forms.push(real);
    if (protective) {
      for (const f of [...forms]) {
        const base = /^(.*[^/])\/\*\*?$/.exec(f);
        if (base) forms.push(base[1]);
      }
    }
    out.push(...forms);
  }
  return out;
}

/**
 * A rule's path with its literal leading folder canonicalised like a tool
 * path (agent-core pathCanon), glob tail kept. Null when the rule has no
 * literal folder or nothing changes.
 */
function realPatternForm(rawArg: string, caseInsensitive: boolean, pathCtx?: PermissionPathContext): string | null {
  // `~` and the workspace root resolve lexically; `fs` adds symlink resolution.
  if (!pathCtx) return null;
  const spelled = rawArg.trim().replace(/\\/g, '/');
  const parts = spelled.split('/');
  const firstGlob = parts.findIndex((seg) => /[*?{[]/.test(seg));
  const literal = (firstGlob === -1 ? parts.slice(0, -1) : parts.slice(0, firstGlob)).join('/');
  const tail = (firstGlob === -1 ? parts.slice(-1) : parts.slice(firstGlob)).join('/');
  if (!literal) return null;
  const c = canonicalizePath(literal, pathCtx);
  const abs = /^(?:\/|~|[A-Za-z]:\/)/.test(spelled);
  const base = abs ? (c.real?.absolute ?? c.absolute) : (c.real?.relative ?? c.relative);
  if (base === null || base === undefined) return null;
  return foldPathKey(base ? `${base.replace(/\/+$/, '')}/${tail}` : tail, caseInsensitive);
}

function matchesAny(
  toolName: string,
  primary: string,
  patterns: string[],
  primaryFull?: string
): boolean {
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    const colon = pattern.indexOf(':');
    if (colon === -1) {
      // Tool-only pattern: matches every invocation of that tool.
      if (pattern === toolName) return true;
      continue;
    }
    const toolPart = pattern.slice(0, colon);
    const argPart = pattern.slice(colon + 1);
    if (toolPart !== toolName) continue;
    // Try the wider form first when provided — this is what makes
    // patterns like `run_command:git *` and `run_command:rm *` work
    // (matching against "git push origin main", not just "git"). Fall
    // back to the narrow primary for grants stored at binary-only
    // scope and for non-run_command tools where primaryFull is
    // identical to primary.
    if (primaryFull && globMatch(argPart, primaryFull)) return true;
    if (globMatch(argPart, primary)) return true;
  }
  return false;
}

/**
 * Permission-pattern glob matcher.
 *
 * Unlike path-glob matchers, this one treats `*` as greedy (matching slashes
 * too) because permission patterns target heterogeneous inputs (commands,
 * URLs, paths) and users don't expect `/` to be segmenting. Keep `**` as an
 * alias for `*` for user convenience so both "write_file:src/**" and
 * "run_command:rm *" behave intuitively.
 */
function globMatch(pattern: string, input: string): boolean {
  const regex = globToRegex(pattern);
  return regex.test(input);
}

function globToRegex(glob: string): RegExp {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') { i++; }
      out += '.*';
    } else if (ch === '?') {
      out += '.';
    } else if (ch === '{') {
      const end = glob.indexOf('}', i);
      if (end === -1) { out += '\\{'; continue; }
      const opts = glob.slice(i + 1, end).split(',').map(escapeRegex).join('|');
      out += `(?:${opts})`;
      i = end;
    } else if (/[.+^$()|\\]/.test(ch)) {
      out += '\\' + ch;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * In-memory store for session-level "always allow" choices. Hosts instantiate
 * one per conversation so approvals reset when the user starts fresh.
 */
export class SessionPermissionStore {
  private readonly allow = new Set<string>();

  /** Remember an "always allow for this session" choice. */
  grant(toolName: string, primary?: string): void {
    this.allow.add(primary ? `${toolName}:${primary}` : toolName);
  }

  /**
   * Store a pre-computed policy rule verbatim.
   *
   * Prefer this over `grant()` for anything driven by a user choice: the rule
   * comes from `grantRuleFor()`, which is also what the permission card
   * renders, so the stored scope is exactly the scope the user was shown.
   * `grant()` builds the rule from a tool name and a raw primary, which is how
   * "always allow `npx create-vite my-app`" ended up persisting `run_command:npx`.
   */
  grantRule(rule: string): void {
    this.allow.add(rule);
  }

  /** Returns a policy fragment reflecting session grants only. */
  toPolicy(): PermissionPolicy {
    return { allow: [...this.allow], deny: [], ask: [] };
  }

  clear(): void {
    this.allow.clear();
  }

  size(): number {
    return this.allow.size;
  }
}
