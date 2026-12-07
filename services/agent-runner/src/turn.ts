/**
 * One cloud turn = the framework's own ToolUseLoop, hosted server-side.
 *
 * This is the point of the service: the gateway's bespoke plan→diff
 * pipeline is replaced by the SAME loop the CLI and IDE run, so a turn
 * behaves identically everywhere. The runner is deliberately "just
 * another host" — a ToolExecutionContext rooted at the prepared
 * workspace, a provider, and the loop.
 *
 * Sandboxing posture (v1): tools are jailed to workspacePath by path
 * checks here; process isolation comes from deployment (one runner per
 * pod). Per-turn jailing is the roadmap, and is WHY the runner is a
 * separate service in the first place — see the ADR.
 *
 * Cancellation (COMP-004): the caller passes the request's AbortSignal and
 * the turn honours it cooperatively — the loop and the graph scheduler both
 * take the same signal, the planner call bails between chunks, and the tool
 * gate denies everything once it fires. A client that hangs up therefore
 * stops costing model calls and, more importantly, stops writing files into
 * a workspace nobody is watching any more.
 */
import * as fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import {
  classifyGraphShaped,
  createCoreToolRegistry,
  createToolUseLoop,
  normalizeGraphPolicy,
  runGraphTurn,
  type GraphPolicy,
  type ToolExecutionContext,
} from '@burtson-labs/agent-core';
import { chatFnFor } from './providers.js';
import type { EgressAllowance } from './egress.js';
import { providerFetchFor } from './providers.js';
import { parseNativeToolsMode, resolveToolChannel, type NativeToolsMode } from './toolChannel.js';
import { buildToolGate, parsePermissionMode, type PermissionMode } from './toolGate.js';
import { buildNudgePrompt, decideNudge, maxNudgesFromEnv, type Finding } from './giveUp.js';
import type { RunnerEvent, TurnRequest } from './contract.js';

const RUNNER_VERSION = '1.0.0';

/** Read/search tools a read-only graph node may use. */
const RUNNER_READ_ONLY_TOOLS = ['read_file', 'list_files', 'ls', 'find_directory', 'search_code'];

/** Graph routing in the runner: off unless RUNNER_GRAPH=1 (or true). */
export function runnerGraphEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|on)$/i.test((env.RUNNER_GRAPH ?? '').trim());
}

/** Operator-level graph policy (RUNNER_GRAPH_POLICY, JSON) — applies when
 *  the gateway sends none with the turn. Malformed JSON = no policy. */
function graphPolicyFromEnv(): GraphPolicy | undefined {
  const raw = process.env.RUNNER_GRAPH_POLICY;
  if (!raw) return undefined;
  try {
    return normalizeGraphPolicy(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * Base system prompt for cloud turns.
 *
 * The loop previously ran with NO system prompt — bare tool definitions —
 * so models fell back to chat-assistant timidity: asked to "bump the chart
 * version", one found Chart.yaml, read the version, and then ASKED which
 * version to use instead of doing the obvious patch bump. Twice. A cloud
 * turn has nobody at the keyboard and its review surface is the pull
 * request, so decisiveness is the correct default and this prompt says so.
 */
const RUNNER_SYSTEM_PROMPT = `You are Bandit, an autonomous coding agent working inside a cloned repository. Nobody is at the keyboard during your turn, and everything you change is reviewed later as a pull request — so act, don't ask.

Be decisive:
- When a detail is unambiguous or has a strong convention, choose it, do it, and state the choice you made. "Bump the version" means increment the patch number (0.9.40 → 0.9.41) unless told otherwise.
- Prefer completing the requested change over describing what you could do or asking which variant is wanted.
- For implementation requests, make a first focused edit as soon as you have enough evidence. Do not spend the entire turn auditing unrelated files.
- A change request is complete only after at least one edit succeeds and you run the most relevant available verification. Never replace the requested work with a report titled "What I didn't get to."
- If the same operation fails twice for the same reason, stop retrying it, choose another route, and continue the goal.
- If something genuinely blocks you (missing file, contradictory instructions), finish everything you can, then say exactly what was blocked and why.
- You do not commit, push or open pull requests: when your turn ends, Bandit captures your edits from the working tree and the user opens the pull request from them. A request to "make a pull request" is satisfied by making the change — never a reason to stop.
- A vague location ("the file where the OAuth logic is") is yours to resolve: search_code (lowercase patterns match any case; alternation like "apple|google" works), read the best match, edit it.

Ground every statement in files you actually read with your tools. Keep edits minimal, correct, and consistent with the surrounding code.`;

/** A read-only answer can satisfy an audit or explanation. These verbs mean
 * the user instead asked for a workspace mutation, so zero artifacts cannot
 * truthfully be called completion. */
export function requiresWorkspaceMutation(prompt: string): boolean {
  const text = prompt.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text) return false;
  if (/\b(audit|review|explain|investigate|diagnose|find out|why|what|where|how)\b/.test(text) &&
      !/\b(fix|implement|change|edit|update|add|remove|refactor|make|build|create|write)\b/.test(text)) {
    return false;
  }
  return /\b(fix|implement|edit|update|add|remove|refactor|build|create|write|apply|make)\b/.test(text) ||
    /\b(code changes?|mobile improvements?|changes? please)\b/.test(text);
}

function emitTerminal(
  req: TurnRequest,
  artifacts: number,
  assistantText: string,
  hitLimit: boolean,
  emit: (e: RunnerEvent) => void,
  stats: { iterations: number; toolCalls: number; toolChannel?: 'native' | 'text'; nudges?: number } = {
    iterations: 0,
    toolCalls: 0,
  },
): void {
  const nudges = stats.nudges ?? 0;
  if (artifacts === 0 && requiresWorkspaceMutation(req.prompt)) {
    emit({
      type: 'turn.error',
      taskId: req.taskId,
      code: 'NO_CHANGES_FOR_MUTATION',
      message: hitLimit
        ? 'The iteration/tool budget was exhausted before any requested file change landed.'
        : noChangeMessage(assistantText, nudges, stats.toolCalls),
      hitLimit,
      ...(nudges ? { nudges } : {}),
    });
    return;
  }
  emit({
    type: 'turn.completed',
    taskId: req.taskId,
    artifacts,
    noChangeReason:
      artifacts === 0
        ? hitLimit
          ? 'Iteration limit reached before any file changed.'
          : 'The agent answered without needing to change files.'
        : undefined,
    assistantText,
    hitLimit,
    iterations: stats.iterations,
    toolCalls: stats.toolCalls,
    ...(stats.toolChannel ? { toolChannel: stats.toolChannel } : {}),
    ...(nudges ? { nudges } : {}),
  });
}

/**
 * The failure a person reads when a change request ends without an edit.
 * It carries the model's own last reply: the gateway publishes no assistant
 * message for a failed run, so this is the only place a stated blocker (or
 * a question it should not have asked) reaches the transcript.
 */
export function noChangeMessage(assistantText: string, nudges: number, toolCalls: number): string {
  const base = 'The model ended an implementation request without changing any files';
  const after = nudges > 0
    ? ` after ${toolCalls} tool call(s) and ${nudges} reminder(s) to make the change`
    : ` after ${toolCalls} tool call(s)`;
  const reply = (assistantText ?? '').replace(/\s+/g, ' ').trim();
  const clipped = reply.length > 300 ? `${reply.slice(0, 300)}…` : reply;
  return `${base}${after}.${clipped ? ` Its last reply: "${clipped}"` : ''}`;
}

/**
 * Absolute path inside the workspace, or a thrown error — never a path
 * outside, and never a silent re-root.
 *
 * Two realities this must respect:
 *  - Core tools resolve relative paths against workspaceRoot BEFORE calling
 *    the context, so absolute paths inside the root are the common case and
 *    must pass through untouched (the first version re-rooted them, sending
 *    /tmp/ws/hello.md to /tmp/ws/tmp/ws/hello.md).
 *  - macOS tmpdirs arrive as /var/... which is a symlink of /private/var/...;
 *    containment is checked against both spellings.
 */
function resolveInWorkspace(root: string, p: string): string {
  const roots = new Set<string>([path.resolve(root)]);
  try {
    roots.add(realpathSync(path.resolve(root)));
  } catch {
    /* root vanished — the check below will throw with a clear message */
  }
  const primary = [...roots][0];
  const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(primary, p);
  for (const r of roots) {
    if (abs === r || abs.startsWith(r + path.sep)) return abs;
  }
  throw new Error(`path escapes workspace: ${p}`);
}

/**
 * A write the runner's own user may not make (EACCES/EPERM/EROFS) is a
 * platform fault, not a model mistake: on 16 Nov 2026 the gateway's root-owned
 * clone left every apply_edit failing with a raw "EACCES ... /app/app_data/..."
 * the model could only puzzle over (`ls -l`, "owned by root"), until two give-up
 * nudges later the turn ended NO_CHANGES_FOR_MUTATION. Say plainly what is
 * wrong, without the internal mount path, and tell the model not to retry.
 */
export function describeWriteFailure(err: unknown, relPath: string): Error {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new Error(
      `the workspace is not writable by the agent runner (${code} on ${relPath}). ` +
        'This is a platform problem, not something a different tool or path will fix — ' +
        'do not retry the write; tell the user the cloud workspace is read-only.',
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

/** True when the runner's user can create files in the workspace root. */
export async function workspaceWritable(root: string): Promise<boolean> {
  try {
    await fs.access(root, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function makeContext(
  workspaceRoot: string,
  onArtifact: (p: string, kind: 'created' | 'modified' | 'deleted') => void,
  onSearch?: (pattern: string, output: string) => void,
): ToolExecutionContext {
  return {
    workspaceRoot,
    readFile: async (p) => fs.readFile(resolveInWorkspace(workspaceRoot, p), 'utf8'),
    writeFile: async (p, content) => {
      const abs = resolveInWorkspace(workspaceRoot, p);
      let existed = true;
      try {
        await fs.stat(abs);
      } catch {
        existed = false;
      }
      try {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content, 'utf8');
      } catch (err) {
        throw describeWriteFailure(err, path.relative(workspaceRoot, abs));
      }
      onArtifact(path.relative(workspaceRoot, abs), existed ? 'modified' : 'created');
    },
    deleteFile: async (p) => {
      const abs = resolveInWorkspace(workspaceRoot, p);
      try {
        await fs.rm(abs, { force: true });
      } catch (err) {
        throw describeWriteFailure(err, path.relative(workspaceRoot, abs));
      }
      onArtifact(path.relative(workspaceRoot, abs), 'deleted');
    },
    listFiles: async (pattern, cwd) => {
      // Glob-lite: the loop's core tools pass simple patterns; full glob
      // support arrives with the stealth-runtime fs adapter.
      const base = resolveInWorkspace(workspaceRoot, cwd ?? '.');
      const out: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          if (entry.name === '.git' || entry.name === 'node_modules') continue;
          const abs = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(abs);
          else out.push(path.relative(workspaceRoot, abs));
        }
      };
      await walk(base);
      const star = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      const rx = new RegExp(`^${star}$`);
      return pattern === '*' || pattern === '**' ? out : out.filter((f) => rx.test(f) || rx.test(path.basename(f)));
    },
    listDirectoryEntries: async (cwd) => {
      const base = resolveInWorkspace(workspaceRoot, cwd || '.');
      return (await fs.readdir(base, { withFileTypes: true })).map((e) =>
        e.isDirectory() ? `${e.name}/` : e.name,
      );
    },
    searchCode: async (pattern, cwd, fileGlob) => {
      // Jailed like every other file tool, and searched by RELATIVE path so
      // results read `AuthApi/Services/OAuthService.cs:12:` rather than the
      // runner's absolute mount path (the core tool passes the absolute
      // workspace root as the default cwd).
      const abs = resolveInWorkspace(workspaceRoot, cwd ?? '.');
      const rel = path.relative(workspaceRoot, abs);
      // A realpath spelling of the root (macOS /private/var) relativises to
      // "../.."; search by the absolute path then rather than mis-rooting.
      const target = rel.startsWith('..') ? abs : rel || '.';
      const res = await run('grep', grepArgs(pattern, target, fileGlob), workspaceRoot);
      const out = res.stdout.slice(0, 20_000);
      onSearch?.(pattern, out);
      return out;
    },
    runCommand: async (cmd, args, cwd) => {
      // v1 allowlist: the gateway has no per-turn permission UI a human is
      // watching, so arbitrary commands stay off until the policy layer
      // exists. Read-only inspection commands are enough for most turns.
      const allow = new Set(['ls', 'cat', 'grep', 'git', 'find', 'wc', 'head', 'tail']);
      if (!allow.has(cmd)) {
        return { stdout: '', stderr: `command '${cmd}' not permitted in cloud turns (v1 allowlist)`, exitCode: 126 };
      }
      return run(cmd, args, cwd ? resolveInWorkspace(workspaceRoot, cwd) : workspaceRoot);
    },
  };
}

/** Tools that change a file when they succeed. */
const EDIT_TOOLS = new Set(['write_file', 'apply_edit', 'replace_range', 'apply_patch', 'delete_file']);

/** Directories a code search never wants: VCS internals, dependencies, and
 *  build output (a .NET clone's bin/obj, a JS clone's dist). */
const SEARCH_EXCLUDED_DIRS = ['.git', 'node_modules', 'bin', 'obj', 'dist', 'build', '.next', 'coverage'];

/**
 * grep arguments for search_code.
 *
 *  - Smart case: a pattern with no capitals matches any case, the way
 *    ripgrep's --smart-case and the CLI behave. Models search for "apple"
 *    when the code says AppleAuth / SignInWithApple; a capital in the
 *    pattern is a deliberate choice and stays exact.
 *  - Extended regex (-E): models write `apple|google` and `foo(bar)?`,
 *    which basic grep reads as literals and silently matches nothing.
 *  - Binary files and build/dependency directories are skipped (-I and
 *    --exclude-dir) so the 20k-character cap is spent on source.
 *  - `-e` keeps a pattern that starts with "-" from being read as a flag.
 */
export function grepArgs(pattern: string, cwd: string, fileGlob?: string): string[] {
  const args = ['-rnIE'];
  if (!/[A-Z]/.test(pattern.replace(/\\[A-Za-z]/g, ''))) args.push('-i');
  for (const dir of SEARCH_EXCLUDED_DIRS) args.push(`--exclude-dir=${dir}`);
  args.push('--include', fileGlob ?? '*', '-e', pattern, cwd);
  return args;
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (code) => resolve({ stdout, stderr, exitCode: code ?? 1 }));
    child.on('error', (err) => resolve({ stdout: '', stderr: String(err), exitCode: 127 }));
  });
}

/** Human-readable cancellation cause, defaulting to the common one. */
function cancellationReason(signal: AbortSignal | undefined): string {
  const reason = signal?.reason as unknown;
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === 'string' && reason) return reason;
  return 'turn cancelled';
}

export async function runTurn(
  req: TurnRequest,
  emit: (e: RunnerEvent) => void,
  deps?: {
    /** Test seam: inject a scripted ChatFn instead of a live provider. */
    chat?: Awaited<ReturnType<typeof chatFnFor>>;
    /** Permission mode for the tool gate (SEC-005). Defaults to
     *  AGENT_RUNNER_PERMISSION_MODE, then `standard`. */
    permissionMode?: PermissionMode;
    /** Cancellation from the HTTP request (COMP-004). Aborting it stops the
     *  loop, the graph, and every subsequent tool call. */
    signal?: AbortSignal;
    /** Private targets a `public-only` provider may still reach. */
    egressAllowance?: EgressAllowance;
    /** Native tool-calls gate. Defaults to AGENT_RUNNER_NATIVE_TOOLS, then
     *  `off`. */
    nativeToolsMode?: NativeToolsMode;
    /** Test seam: force the channel instead of resolving it. */
    nativeTools?: boolean;
    /** Give-up nudges for a change request (giveUp.ts). Defaults to
     *  AGENT_RUNNER_MAX_NUDGES, then 2. */
    maxNudges?: number;
  },
): Promise<void> {
  const { taskId } = req;
  const signal = deps?.signal;
  const cancelledEvent = (): RunnerEvent => ({
    type: 'turn.error',
    taskId,
    code: 'TURN_CANCELLED',
    message: cancellationReason(signal),
  });

  emit({ type: 'turn.started', taskId, protocol: 1, runnerVersion: RUNNER_VERSION });
  if (signal?.aborted) {
    emit(cancelledEvent());
    return;
  }

  // A change request into a workspace this user cannot write can only end
  // NO_CHANGES_FOR_MUTATION after a wasted model loop. Fail it up front, with
  // a code the gateway and a person can act on. Read-only questions still run.
  if (requiresWorkspaceMutation(req.prompt) && !(await workspaceWritable(req.workspacePath))) {
    emit({
      type: 'turn.error',
      taskId,
      code: 'WORKSPACE_NOT_WRITABLE',
      message:
        'The cloud workspace is not writable by the agent runner, so no change can be made. ' +
        'This is a platform configuration problem (workspace file ownership), not the request.',
    });
    return;
  }

  let artifacts = 0;
  let toolCalls = 0;
  // What the turn has done, for the give-up nudge (giveUp.ts): executed
  // calls in order, and each search's FULL output — the event snippet is
  // 280 characters, which names two or three files out of twenty.
  const findings: Finding[] = [];
  const searchOutputs = new Map<string, string>();
  const pendingParams = new Map<string, Record<string, string>>();
  let editBlocked = false;
  const ctx = makeContext(
    req.workspacePath,
    (p, kind) => {
      artifacts += 1;
      emit({ type: 'artifact.changed', taskId, path: p, kind });
    },
    (pattern, output) => searchOutputs.set(pattern, output),
  );

  // SEC-005: every tool call — plain loop and graph nodes alike — passes the
  // host-kit-backed gate before it executes. Denials surface to the model as
  // the tool result and to the gateway as a failed tool.result event.
  const permissionMode =
    deps?.permissionMode ?? parsePermissionMode(process.env.AGENT_RUNNER_PERMISSION_MODE);
  const policyGate = buildToolGate(permissionMode, req.workspacePath);
  // COMP-004: once the turn is cancelled nothing else executes. The loop
  // also checks the signal at its own boundaries, but a tool call already
  // in flight when the client vanished must not be the one that writes.
  const toolGate: typeof policyGate = (call) =>
    signal?.aborted ? { allow: false, reason: cancellationReason(signal) } : policyGate(call);

  const registry = createCoreToolRegistry();
  const maxIterations = req.maxIterations ?? 10;

  // One fetch per turn for this provider: the capability probe and the
  // turn's requests share it, so both obey the same egress policy.
  const providerFetch = providerFetchFor(req.provider, { egressAllowance: deps?.egressAllowance });
  const nativeTools =
    deps?.nativeTools ??
    (
      await resolveToolChannel(
        req.provider,
        deps?.nativeToolsMode ?? parseNativeToolsMode(process.env.AGENT_RUNNER_NATIVE_TOOLS),
        providerFetch ?? fetch,
      )
    ).native;
  const toolChannel = nativeTools ? 'native' : 'text';

  const loop = createToolUseLoop(registry, ctx, {
    maxIterations,
    nativeTools,
    // The tool budget scales with the iteration budget: a 40-iteration turn
    // that reads a few files per round hit the flat 120 cap long before its
    // iterations ran out, and the cap ends the turn with hitLimit just like
    // the iteration cap does.
    maxTotalTools: Math.max(120, maxIterations * 8),
    messageTokenBudget: 24_000,
    // Serialise any batch that writes. Two apply_edits to one file in one
    // batch race on read-modify-write under Promise.all and the first edit
    // is lost while both report success (caught by the Stealth soak,
    // 2026-09-20). A zero budget trips the loop's serial gate for batches
    // carrying file content; read-only batches stay parallel.
    outputBudgetTokens: 0,
    beforeToolExecute: toolGate,
    signal,
    emitEvent: (type, payload) => {
      const p = (payload ?? {}) as Record<string, unknown>;
      // Loop event names verified against tool-use-loop.ts — it emits
      // tool_loop:tool_execute / tool_loop:tool_result (snippets already
      // secret-redacted by the loop).
      if (type === 'tool_loop:tool_execute') {
        toolCalls += 1;
        const params = (p.params as Record<string, string>) ?? {};
        pendingParams.set(String(p.name ?? 'unknown'), params);
        emit({
          type: 'tool.call',
          taskId,
          tool: String(p.name ?? 'unknown'),
          params,
        });
      } else if (type === 'tool_loop:tool_result') {
        const tool = String(p.name ?? 'unknown');
        const params = pendingParams.get(tool) ?? {};
        const snippet = String(p.outputSnippet ?? '');
        findings.push({
          tool,
          params,
          ok: !p.isError,
          summary: tool === 'search_code' ? (searchOutputs.get(params.pattern ?? '') ?? snippet) || snippet : snippet,
        });
        emit({
          type: 'tool.result',
          taskId,
          tool,
          ok: !p.isError,
          summary: snippet.slice(0, 400),
        });
      } else if (type === 'tool_loop:tool_error') {
        findings.push({
          tool: String(p.name ?? 'unknown'),
          params: pendingParams.get(String(p.name ?? 'unknown')) ?? {},
          ok: false,
          summary: String(p.error ?? p.message ?? 'tool error'),
        });
        emit({
          type: 'tool.result',
          taskId,
          tool: String(p.name ?? 'unknown'),
          ok: false,
          summary: String(p.error ?? p.message ?? 'tool error').slice(0, 400),
        });
      } else if (type === 'tool_loop:tool_blocked') {
        if (EDIT_TOOLS.has(String(p.name ?? ''))) editBlocked = true;
        // Gate denial (SEC-005): the loop emits tool_blocked instead of
        // tool_result, so map it here or denials are invisible upstream.
        emit({
          type: 'tool.result',
          taskId,
          tool: String(p.name ?? 'unknown'),
          ok: false,
          summary: `Blocked: ${String(p.reason ?? 'denied by policy')}`.slice(0, 400),
        });
      }
    },
  });

  const chat =
    deps?.chat ?? (await chatFnFor(req.provider, { egressAllowance: deps?.egressAllowance, fetchImpl: providerFetch }));

  // ── Graph route ────────────────────────────────────────────────────
  // Decomposable prompts run as a DAG: planner proposes nodes (one extra
  // completion), each node is its own small tool loop with a completion
  // contract, independent nodes run concurrently, and every lifecycle
  // transition streams up as graph.plan / graph.node events. Anything
  // that fails BEFORE the graph starts falls back to the plain loop —
  // routing must never cost the user a turn. Off by default since
  // 2026-12-07 (the graph bench: about 4x the tokens of a plain turn and no
  // better answers); RUNNER_GRAPH=1 turns it on, RUNNER_GRAPH=0 stays off.
  if (runnerGraphEnabled() && classifyGraphShaped(req.prompt).suggestsGraph) {
    // One shared sequence (agent-core runGraphTurn): plan → org graph
    // policy → run → answer. Every graph:* event streams up raw as
    // graph.event (the web folds them with reduceGraphEvent); graph.plan /
    // graph.node stay for older readers (remote-session page).
    const policy = normalizeGraphPolicy(req.graph) ?? graphPolicyFromEnv();
    let turn: Awaited<ReturnType<typeof runGraphTurn>> | null = null;
    try {
      turn = await runGraphTurn({
        task: req.prompt,
        policy,
        signal,
        host: {
          registry,
          ctx,
          chatFactory: () => chat,
          systemPrompt: RUNNER_SYSTEM_PROMPT,
          readOnlyTools: RUNNER_READ_ONLY_TOOLS,
          // readOnly hint → read/search envelope; other nodes get whatever the
          // runner's own gate allows (wrapLoopAsNode composes envelope first,
          // runner policy second).
          envelopeFor: (node) => (node.readOnly ? { allowTools: RUNNER_READ_ONLY_TOOLS } : undefined),
          loopOptions: {
            maxIterations: Math.max(4, Math.floor((req.maxIterations ?? 10) / 2)),
            nativeTools,
            beforeToolExecute: toolGate,
          },
        },
        emitEvent: (type, payload) => {
          const p = (payload ?? {}) as Record<string, unknown>;
          emit({ type: 'graph.event', taskId, event: type, data: p });
          const node = String(p.id ?? '');
          const label = typeof p.label === 'string' ? p.label : undefined;
          if (type === 'graph:plan') {
            const nodes = Array.isArray(p.nodes) ? (p.nodes as Array<{ id: string; label?: string; dependsOn?: string[] }>) : [];
            emit({
              type: 'graph.plan',
              taskId,
              nodes: nodes.map((n) => ({ id: n.id, label: n.label ?? n.id, dependsOn: n.dependsOn })),
            });
          } else if (type === 'graph:node_start') {
            emit({ type: 'graph.node', taskId, node, label, status: 'running' });
          } else if (type === 'graph:node_done' || type === 'graph:node_restored') {
            emit({ type: 'graph.node', taskId, node, label, status: 'done', summary: String(p.summary ?? '').slice(0, 400) });
          } else if (type === 'graph:node_failed') {
            emit({ type: 'graph.node', taskId, node, label, status: 'failed', summary: String(p.error ?? '').slice(0, 400) });
          } else if (type === 'graph:node_skipped' || type === 'graph:node_cancelled') {
            emit({ type: 'graph.node', taskId, node, label, status: 'skipped' });
          }
        },
      });
    } catch {
      turn = null; // planner unavailable — plain loop below
    }
    if (signal?.aborted) {
      emit(cancelledEvent());
      return;
    }

    if (turn?.outcome === 'ran' && turn.result && turn.record) {
      const graphResult = turn.result;
      const spec = turn.record.spec;
      // The sinks' synthesis is the answer; if they produced nothing, show
      // what each node did so the turn is never silently empty.
      let finalText = turn.answer;
      if (!finalText) {
        finalText =
          spec.nodes
            .map((node) => {
              const r = graphResult.nodes[node.id];
              const body = r?.summary ?? (typeof r?.output === 'string' ? r.output : r?.error ?? '');
              return `### ${node.label ?? node.id} — ${r?.state ?? 'pending'}\n${(body ?? '').toString().slice(0, 2000)}`;
            })
            .join('\n\n') || '(graph produced no output)';
      }
      emit({ type: 'assistant.delta', taskId, text: finalText });

      const failed = Object.values(graphResult.nodes).filter((r) => r.state === 'failed').length;
      if (graphResult.status === 'failed' && failed === spec.nodes.length) {
        emit({ type: 'turn.error', taskId, code: 'GRAPH_ALL_NODES_FAILED', message: `all ${failed} nodes failed` });
        return;
      }
      emitTerminal(req, artifacts, finalText, false, emit, { iterations: 0, toolCalls, toolChannel });
      return;
    }
  }

  let result = await loop.run(req.prompt, chat, RUNNER_SYSTEM_PROMPT);
  let iterations = result.iterations;
  // Give-up recovery (giveUp.ts): a change request that ends with no edit,
  // no stated blocker and budget left gets a specific reminder on the same
  // conversation, at most maxNudges times; then the honesty rule below
  // fails it exactly as before.
  const mutation = requiresWorkspaceMutation(req.prompt);
  const maxNudges = deps?.maxNudges ?? maxNudgesFromEnv();
  let nudges = 0;
  for (;;) {
    const verdict = decideNudge({
      mutation,
      artifacts,
      editBlocked,
      hitLimit: result.hitLimit,
      cancelled: Boolean(result.cancelled) || Boolean(signal?.aborted),
      finalResponse: result.finalResponse,
      nudgesUsed: nudges,
      maxNudges,
    });
    if (!verdict.nudge) break;
    nudges += 1;
    emit({ type: 'turn.nudged', taskId, nudge: nudges, of: maxNudges, reason: 'no-change' });
    const prompt = buildNudgePrompt({
      goal: req.prompt,
      findings,
      finalResponse: result.finalResponse,
      nudge: nudges,
      maxNudges,
    });
    // The loop drops any system entry from the seed and prepends its own,
    // so re-seeding with the full conversation is safe.
    result = await loop.runWithMessages(
      [...result.messages, { role: 'user', content: prompt }],
      chat,
      RUNNER_SYSTEM_PROMPT,
    );
    iterations += result.iterations;
  }
  if (result.cancelled || signal?.aborted) {
    // Terminal line even though nobody may be listening: the stream
    // contract says the last line is always completed or error, and a
    // cancelled turn is NOT a completed one.
    emit(cancelledEvent());
    return;
  }
  emit({ type: 'assistant.delta', taskId, text: result.finalResponse });
  emitTerminal(req, artifacts, result.finalResponse, result.hitLimit, emit, {
    iterations,
    toolCalls,
    toolChannel,
    nudges,
  });
}
