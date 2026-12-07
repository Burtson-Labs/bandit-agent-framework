/**
 * Write-capable graph nodes: write scopes, protected (gate) files, external
 * side effects, and the write half of completion contracts.
 *
 * Mechanism only, like the rest of src/graph: pure functions over plain data.
 * The host supplies the workspace facts (file hashes, the working-tree change
 * list, how a named check runs) and its own permission gate; nothing here
 * touches disk or decides policy.
 *
 * Design (2026-12-06, graph part 3):
 *  - One shared workspace, not a git worktree per node. The host permission
 *    gate, the gate guards and the path classifier are all bound to the
 *    workspace root; a node working in a sibling worktree would make every
 *    edit look like a write outside the workspace, every verify node would
 *    need its own dependency install, and a host merge node would have to
 *    resolve conflicts the scheduler can prevent up front. So: each write
 *    node declares a write scope (path globs), the envelope refuses edits
 *    outside it, and the scheduler never runs two nodes with overlapping
 *    scopes at the same time (it serializes them; nothing is rejected that
 *    could run safely one after another).
 *  - A node is done only when its contract holds: the files it changed stay
 *    inside its scope, no protected (gate) file changed, and its named checks
 *    pass. A failed contract gets a bounded retry (MAX_CONTRACT_RETRIES), then
 *    the node fails and the run reports.
 *  - Checkpoints record each write node's files and their hashes, so resume
 *    re-verifies finished work instead of running it again.
 */
import type { EvidenceItem, GraphNodeSpec, GraphSpec } from './types';
import { canonicalizePath, foldPathKey, toolPathTargets, type PathCanonOptions } from '../security/pathCanon';

/** Tools that change files in the workspace. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'apply_edit',
  'replace_range',
  'apply_patch',
  'delete_file',
]);

/** Hard cap on contract retries, whatever a spec asks for. */
export const MAX_CONTRACT_RETRIES = 2;

/**
 * Files that configure a quality or security gate. No graph write node may
 * change them: weakening a gate is the user's decision (the host's
 * gate-weakening detector asks for it in a normal turn too), and a node that
 * "fixes" a failing check by editing the check has not done its job.
 */
export const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  '.github/**',
  '.gitlab-ci.yml',
  '.circleci/**',
  'azure-pipelines.yml',
  '.husky/**',
  '.pre-commit-config.yaml',
  '**/deny.toml',
  '**/audit.toml',
  '**/.cargo/audit.toml',
  '**/.eslintrc',
  '**/.eslintrc.*',
  '**/eslint.config.*',
  '**/.prettierrc',
  '**/.prettierrc.*',
  '**/prettier.config.*',
  '**/vitest.config.*',
  '**/jest.config.*',
  '**/playwright.config.*',
  '**/tsconfig*.json',
  '**/.golangci.yml',
  '**/.golangci.yaml',
  '**/ruff.toml',
  '**/.flake8',
  '**/codecov.yml',
  '**/CODEOWNERS',
  '**/.size-limit*',
  '**/bundle-budget*',
  '.bandit/**',
];

// ── Paths and globs ──────────────────────────────────────────────────────────

/**
 * Normalize a path to workspace-relative POSIX form, or null when it escapes
 * the workspace (absolute outside the root, `..` above it, `~`, or — with
 * `canon.fs` — a symlink that leads out). Uses the shared canonicaliser
 * (security/pathCanon.ts), so a node's scope and the permission rules agree
 * on which file a spelling names; with `canon.fs` the result is the real
 * (symlink-resolved) path.
 */
export function workspaceRelative(p: string, workspaceRoot?: string, canon: Omit<PathCanonOptions, 'workspaceRoot'> = {}): string | null {
  const s = (p ?? '').trim();
  if (!s || /^~(?=$|[\\/])/.test(s)) return null;
  const c = canonicalizePath(s, { ...canon, workspaceRoot });
  if (!workspaceRoot) {
    if (c.absolute !== null || c.relative === null || c.relative.startsWith('..')) return null;
    return c.relative;
  }
  if (!c.inside) return null;
  return c.real ? c.real.relative : c.relative;
}

/** Whether scope comparisons ignore case: the host says, else a drive-letter root does. */
function scopeCaseInsensitive(canon: Omit<PathCanonOptions, 'workspaceRoot'>, workspaceRoot?: string): boolean {
  return canon.caseInsensitive ?? /^[A-Za-z]:[\\/]/.test(workspaceRoot ?? '');
}

const globCache = new Map<string, RegExp>();

/** Compile a workspace glob: `**` spans directories, `*` and `?` stay inside one. */
export function globToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob);
  if (cached) return cached;
  const g = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        // `**/` matches zero or more directories; a trailing `**` matches anything.
        if (g[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // A bare directory (`src/a`) or `src/a/` covers everything under it.
  const dirLike = !/[*?]/.test(g) && (g.endsWith('/') || !/\.[^/]*$/.test(g.split('/').pop() ?? ''));
  const body = g.endsWith('/') ? re.replace(/\/$/, '') : re;
  const compiled = new RegExp(dirLike ? `^${body}(?:/.*)?$` : `^${body}$`);
  globCache.set(glob, compiled);
  return compiled;
}

/** True when the workspace-relative path matches any of the globs. */
export function matchesAny(relPath: string, globs: readonly string[] | undefined, caseInsensitive = false): boolean {
  if (!globs || globs.length === 0) return false;
  if (caseInsensitive) {
    const key = foldPathKey(relPath, true);
    return globs.some((g) => globToRegExp(foldPathKey(g, true)).test(key));
  }
  return globs.some((g) => globToRegExp(g).test(relPath));
}

/** The literal directory part of a glob, before its first wildcard segment. */
function staticPrefix(glob: string): string[] {
  const parts = glob.replace(/\\/g, '/').replace(/^\.\//, '').split('/').filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    if (/[*?]/.test(part)) break;
    out.push(part);
  }
  return out;
}

/**
 * Conservative overlap test for two scope globs: they overlap when one's
 * literal prefix contains the other's (segment-wise), or either matches the
 * other's literal path. False positives only serialize two nodes; false
 * negatives would let them write the same file, so this errs wide.
 */
export function globsOverlap(a: string, b: string): boolean {
  const pa = staticPrefix(a);
  const pb = staticPrefix(b);
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n; i++) if (pa[i] !== pb[i]) return false;
  const aWild = /[*?]/.test(a);
  const bWild = /[*?]/.test(b);
  if (!aWild && !bWild) {
    // Two literal paths: equal, or one is a directory containing the other.
    const sa = pa.join('/');
    const sb = pb.join('/');
    return sa === sb || globToRegExp(a).test(sb) || globToRegExp(b).test(sa);
  }
  return true;
}

export function scopesOverlap(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (!a?.length || !b?.length) return false;
  return a.some((x) => b.some((y) => globsOverlap(x, y)));
}

/**
 * Why a proposed scope glob is unusable, or null when it is fine: it must be
 * workspace-relative, stay inside the workspace, and name something narrower
 * than the whole repository.
 */
export function scopeGlobProblem(glob: string): string | null {
  if (typeof glob !== 'string' || !glob.trim()) return 'empty write scope entry';
  const g = glob.trim().replace(/\\/g, '/');
  if (g.startsWith('/') || /^[A-Za-z]:\//.test(g) || g.startsWith('~')) return `write scope "${glob}" must be workspace-relative`;
  if (g.split('/').includes('..')) return `write scope "${glob}" leaves the workspace`;
  if (staticPrefix(g).length === 0 && !/^[^*?/]+$/.test(g)) return `write scope "${glob}" is the whole repository — name the files or folders the node changes`;
  return null;
}

/**
 * Scope entries that plainly target a protected path: overlap with a rooted
 * protected glob (`.github/**`), or a literal file an any-depth glob
 * (vitest.config.* under any folder) protects. A folder scope that merely COULD hold a
 * protected file is fine — the write-scope gate refuses that file at edit
 * time and the contract fails if it changes anyway.
 */
export function scopeTouchesProtected(scope: readonly string[], protectedPaths: readonly string[]): string[] {
  const hits: string[] = [];
  for (const s of scope) {
    const literal = !/[*?]/.test(s);
    for (const p of protectedPaths) {
      const hit = p.startsWith('**/')
        ? literal && globToRegExp(p).test(staticPrefix(s).join('/'))
        : globsOverlap(s, p);
      if (hit) hits.push(`${s} (protected: ${p})`);
    }
  }
  return hits;
}

// ── Edit targets and the write-scope gate ────────────────────────────────────

/**
 * The paths an edit-tool call would change, as given (not normalized), or
 * null when they cannot be determined — callers fail closed on null.
 */
export function editTargets(call: { name: string; params: Record<string, string> }): string[] | null {
  if (!EDIT_TOOLS.has(call.name)) return [];
  const params = call.params ?? {};
  if (call.name !== 'apply_patch') {
    return params.path ? [params.path] : null;
  }
  // One patch-target parser for every matcher (security/pathCanon.ts).
  const out = toolPathTargets('apply_patch', { path: params.path, patch: params.patch ?? '', input: params.input });
  return out.length > 0 ? out : null;
}

export interface WriteScopeVerdict {
  allow: boolean;
  reason?: string;
}

/**
 * Check an edit call against a node's write scope and protected paths. Not an
 * edit tool → allowed (other gates decide). Unknown targets, targets outside
 * the workspace or the scope, or protected targets → refused with a reason
 * the model can act on.
 */
export function checkWriteScope(
  call: { name: string; params: Record<string, string> },
  scope: readonly string[],
  protectedPaths: readonly string[],
  workspaceRoot?: string,
  canon: Omit<PathCanonOptions, 'workspaceRoot'> = {}
): WriteScopeVerdict {
  if (!EDIT_TOOLS.has(call.name)) return { allow: true };
  const targets = editTargets(call);
  if (!targets || targets.length === 0) {
    return { allow: false, reason: `node write scope: could not tell which file "${call.name}" changes — name the path explicitly.` };
  }
  for (const t of targets) {
    const rel = workspaceRelative(t, workspaceRoot, canon);
    const ci = scopeCaseInsensitive(canon, workspaceRoot);
    if (rel === null || rel === '') {
      return { allow: false, reason: `node write scope: "${t}" is outside the workspace — this node may only change [${scope.join(', ')}].` };
    }
    if (matchesAny(rel, protectedPaths, ci)) {
      return {
        allow: false,
        reason: `node write scope: "${rel}" configures a quality or security gate; graph nodes never change gate files. Report what you would change instead.`,
      };
    }
    if (!matchesAny(rel, scope, ci)) {
      return {
        allow: false,
        reason: `node write scope: "${rel}" is outside this node's write scope [${scope.join(', ')}]. Another node may own it — change only files in your scope, or report what else needs changing.`,
      };
    }
  }
  return { allow: true };
}

// ── External side effects ────────────────────────────────────────────────────

/** Tools whose effect leaves the workspace. */
const SIDE_EFFECT_TOOLS: Readonly<Record<string, string>> = {
  git_push: 'pushes to a remote',
  publish_artifact: 'publishes an artifact',
  share_artifact: 'shares an artifact',
};

const RE = (s: string) => new RegExp(s, 'i');
/** git's global options before the subcommand (`-C dir`, `-c k=v`, `--no-pager`). */
const GIT_OPTS = '(?:(?:-C|-c|--git-dir|--work-tree|--namespace)\\s+\\S+\\s+|-\\S+\\s+)*';
/** Command lines (program + args) that push, publish, tag, deploy or send. */
const SIDE_EFFECT_COMMANDS: Array<[RegExp, string]> = [
  [RE(`^git\\s+${GIT_OPTS}push\\b`), 'pushes to a remote'],
  [RE(`^git\\s+${GIT_OPTS}tag\\b(?!\\s+(?:-l|--list)\\b)\\s+\\S`), 'creates or changes a tag'],
  [RE('^gh\\s+(?:release|pr\\s+(?:create|merge|comment|review|close|edit)|issue\\s+(?:create|comment|close|edit)|repo\\s+(?:create|delete|edit)|workflow\\s+run|secret|variable|api)\\b'), 'acts on GitHub'],
  [RE('^(?:npm|pnpm|yarn|bun)\\s+(?:.*\\s)?publish\\b'), 'publishes a package'],
  [RE('^(?:npm|pnpm|yarn)\\s+(?:dist-tag|deprecate|unpublish|owner)\\b'), 'changes a published package'],
  [RE('^cargo\\s+(?:publish|yank|owner)\\b'), 'publishes a crate'],
  [RE('^(?:twine\\s+upload|poetry\\s+publish|uv\\s+publish|gem\\s+push|dotnet\\s+nuget\\s+push|nuget\\s+push)\\b'), 'publishes a package'],
  [RE('^(?:docker|podman)\\s+(?:push|buildx\\s+.*--push)\\b'), 'pushes an image'],
  [RE('^(?:kubectl|oc)\\s+(?:apply|create|delete|replace|patch|rollout|scale|set|edit|annotate|label|drain|cordon)\\b'), 'changes a cluster'],
  [RE('^helm\\s+(?:install|upgrade|uninstall|rollback|push)\\b'), 'deploys a chart'],
  [RE('^(?:terraform|tofu|pulumi)\\s+(?:apply|destroy|import|up)\\b'), 'changes infrastructure'],
  [RE('^(?:az|aws|gcloud|doctl|flyctl|fly|vercel|netlify|wrangler|firebase|heroku|railway|amplify)\\b'), 'acts on a cloud account'],
  [RE('^(?:ssh|scp|rsync|sftp)\\b'), 'reaches another machine'],
  [RE('^(?:curl|wget|http|https)\\b.*(?:\\s-X\\s*(?:POST|PUT|PATCH|DELETE)|\\s--request\\s+(?:POST|PUT|PATCH|DELETE)|\\s(?:-d|--data\\S*|-F|--form|-T|--upload-file)\\b)'), 'sends data to a server'],
  [RE('^(?:sendmail|mail|mailx|mutt)\\b'), 'sends a message'],
];

/**
 * What external side effect a call has, or null. Covers pushes, tags,
 * publishes, deploys, cluster/cloud changes, remote shells, outbound sends,
 * and any MCP tool (their effects are unknown to the host, so they count).
 * Used by hosts to make these ask in every mode inside graph nodes.
 */
export function classifyExternalSideEffect(call: { name: string; params: Record<string, string> }): string | null {
  const known = SIDE_EFFECT_TOOLS[call.name];
  if (known) return known;
  if (call.name.startsWith('mcp__') || call.name.startsWith('mcp_')) return 'calls an external connector';
  if (call.name === 'web_fetch') {
    const method = (call.params?.method ?? 'GET').toUpperCase();
    return method === 'GET' || method === 'HEAD' ? null : 'sends data to a server';
  }
  if (call.name === 'run_command' || call.name === 'watch_command' || call.name === 'background_command') {
    const cmd = (call.params?.cmd ?? '').trim();
    let args = (call.params?.args ?? '').trim();
    if (args.startsWith('[')) {
      try {
        const parsed = JSON.parse(args) as unknown;
        if (Array.isArray(parsed)) args = parsed.map(String).join(' ');
      } catch {
        /* leave as typed */
      }
    }
    const program = cmd.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, '') ?? '';
    const line = `${program} ${args}`.trim();
    // A shell wrapper hides the real command: look inside it too.
    const inner = /^(?:sh|bash|zsh|pwsh|powershell|cmd)\b.*?(?:-c|\/c|-Command)\s+(.+)$/i.exec(line)?.[1];
    for (const candidate of inner ? [line, inner.replace(/^["']|["']$/g, '')] : [line]) {
      for (const segment of candidate.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
        for (const [re, what] of SIDE_EFFECT_COMMANDS) if (re.test(segment.trim())) return what;
      }
    }
  }
  return null;
}

// ── Write contracts ──────────────────────────────────────────────────────────

/** One file a write node changed, with its content hash afterwards (null = deleted). */
export interface FileWrite {
  path: string;
  hash: string | null;
}

/** Workspace-relative paths named by 'file-changed' evidence. */
export function changedPathsFromEvidence(evidence: EvidenceItem[] | undefined, workspaceRoot?: string): string[] {
  const out = new Set<string>();
  for (const e of evidence ?? []) {
    if (e.kind !== 'file-changed' || !e.detail) continue;
    const rel = workspaceRelative(e.detail, workspaceRoot);
    if (rel) out.add(rel);
  }
  return [...out];
}

/**
 * The scope/protected half of a write contract over the files a node
 * changed. Returns violations (empty = holds).
 */
export function checkWriteContract(
  node: Pick<GraphNodeSpec, 'id' | 'envelope' | 'contract'>,
  changed: readonly string[]
): string[] {
  const violations: string[] = [];
  const scope = node.envelope?.writeScope ?? [];
  const protectedPaths = node.envelope?.protectedPaths ?? [];
  if (node.contract?.diffWithinScope) {
    const outside = changed.filter((p) => !matchesAny(p, scope));
    if (outside.length > 0) violations.push(`contract: changed files outside the write scope: ${outside.join(', ')}`);
  }
  if (node.contract?.noProtectedChanges) {
    const prot = changed.filter((p) => matchesAny(p, protectedPaths.length ? protectedPaths : DEFAULT_PROTECTED_PATHS));
    if (prot.length > 0) violations.push(`contract: changed gate files: ${prot.join(', ')}`);
  }
  return violations;
}

/** True when the node may write (its envelope declares a write scope). */
export function isWriteNode(node: Pick<GraphNodeSpec, 'envelope'>): boolean {
  return Array.isArray(node.envelope?.writeScope) && node.envelope!.writeScope!.length > 0;
}

/** Ancestors of each node (transitive dependsOn). */
export function ancestorsOf(spec: GraphSpec): Map<string, Set<string>> {
  const deps = new Map(spec.nodes.map((n) => [n.id, n.dependsOn ?? []]));
  const memo = new Map<string, Set<string>>();
  const visit = (id: string, stack: Set<string>): Set<string> => {
    const hit = memo.get(id);
    if (hit) return hit;
    const acc = new Set<string>();
    if (stack.has(id)) return acc; // cycles are validateGraph's job
    stack.add(id);
    for (const d of deps.get(id) ?? []) {
      acc.add(d);
      for (const a of visit(d, stack)) acc.add(a);
    }
    stack.delete(id);
    memo.set(id, acc);
    return acc;
  };
  for (const n of spec.nodes) visit(n.id, new Set());
  return memo;
}

/**
 * Pairs of write nodes that could run at the same time (neither depends on
 * the other) and whose scopes overlap. The scheduler serializes these; hosts
 * show them so the user sees why two nodes did not run in parallel.
 */
export function writeConflicts(spec: GraphSpec): Array<[string, string]> {
  const anc = ancestorsOf(spec);
  const writers = spec.nodes.filter(isWriteNode);
  const out: Array<[string, string]> = [];
  for (let i = 0; i < writers.length; i++) {
    for (let j = i + 1; j < writers.length; j++) {
      const a = writers[i];
      const b = writers[j];
      if (anc.get(a.id)?.has(b.id) || anc.get(b.id)?.has(a.id)) continue;
      if (scopesOverlap(a.envelope?.writeScope, b.envelope?.writeScope)) out.push([a.id, b.id]);
    }
  }
  return out;
}
