/**
 * Graph turn — the host-agnostic "plan → govern → run → answer" sequence, so
 * every app runs a graph turn the same way (Phase 11, apps half).
 *
 * Before this, the sequence lived only in the CLI. The IDE, Desktop and the
 * cloud runner now call `runGraphTurn` with their own chat factory, tool
 * registry and permission gate; the function owns nothing a host cares about
 * (no disk, no terminal, no network of its own). What it adds on top of
 * `runGraph`:
 *
 *  - the planner call and strict proposal parsing (model proposes, host runs);
 *  - the org policy (policy.ts): disabled / node cap / concurrency cap /
 *    read-only, in watch or enforce mode, reported as `graph:policy`;
 *  - `graph:planning`, `graph:not_graph`, `graph:plan` and `graph:node_result`
 *    events (runView.ts) so a UI can draw the DAG, inspect a node and resume;
 *  - a JSON run record after every node settles, the same shape as the CLI's
 *    .bandit/graph-run.json, so a run started in one app resumes in another.
 *
 * Every event carries `runId`, so a host that multiplexes several turns on one
 * stream can route graph events to the right card.
 */
import { runGraph, type RunGraphOptions } from './scheduler';
import { composeGates, type ToolGate } from './envelopes';
import { DEFAULT_PROTECTED_PATHS, classifyExternalSideEffect, isWriteNode } from './writes';
import { defaultNodePrompt, wrapLoopAsNode, type LoopNodeDeps } from './loopNode';
import { buildPlannerPrompt, materializeProposal, parseGraphProposal, userRequestSection, type ProposalNode } from './planner';
import { wantsArtifactDeliverable } from './routing';
import {
  graphFingerprint,
  type GraphCheckpoint,
  type GraphRunResult,
  type GraphSpec,
  type NodeEnvelope,
  type NodeExecutor,
  type NodeResult,
  type NodeRunContext,
} from './types';
import type { ChatFn } from '../tools/tool-types';
import {
  GRAPH_POLICY_DEFAULTS,
  graphPolicyViolations,
  resolveGraphLimits,
  type GraphLimits,
  type GraphPolicy,
  type GraphPolicyDefaults,
  type GraphPolicyViolation,
} from './policy';
import type { GraphPlanNode } from './runView';

/** Persisted run: spec + latest checkpoint + per-node prompts. A superset of
 *  the CLI's GraphRunFile (adds runId/task), so either side can resume it. */
export interface GraphRunRecord {
  version: 1;
  savedAt: string;
  runId?: string;
  task?: string;
  spec: GraphSpec;
  checkpoint: GraphCheckpoint;
  nodePrompts: Record<string, string>;
}

/** Validate a record read back from storage. Never throws. */
export function parseGraphRunRecord(raw: unknown): { ok: true; record: GraphRunRecord } | { ok: false; error: string } {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'run record is not valid JSON' };
    }
  }
  const r = value as Partial<GraphRunRecord> | null;
  if (!r || r.version !== 1 || !r.spec || !Array.isArray(r.spec.nodes) || !r.checkpoint || !r.nodePrompts) {
    return { ok: false, error: 'not a graph run record' };
  }
  if (r.checkpoint.specFingerprint !== graphFingerprint(r.spec)) {
    return { ok: false, error: 'run record is corrupt (checkpoint does not match its spec)' };
  }
  const missing = r.spec.nodes.filter((n) => typeof r.nodePrompts![n.id] !== 'string').map((n) => n.id);
  if (missing.length > 0) return { ok: false, error: `run record has no prompts for: ${missing.join(', ')}` };
  return { ok: true, record: r as GraphRunRecord };
}

/** Everything a host supplies. */
export interface GraphTurnHost extends Pick<LoopNodeDeps, 'registry' | 'ctx' | 'loopOptions' | 'systemPrompt' | 'coverage' | 'pathCanon'> {
  /** Fresh ChatFn per node (gets the node's context, incl. its model
   *  assignment) and once for the planner (no context = session model). */
  chatFactory: (nodeCtx?: NodeRunContext) => ChatFn | Promise<ChatFn>;
  /** Tool names a read-only node may use. Must exist in `registry`. */
  readOnlyTools: string[];
  /** Tools the SINK node may add when the deliverable is a shareable page
   *  (e.g. publish_artifact). Empty/absent = sink stays read-only. */
  publishTools?: string[];
  /** Appended to a sink node's prompt when it gets `publishTools`. */
  sinkPublishInstruction?: string;
  /** Host-owned envelope per proposed node. Default: read-only tools for
   *  every node. Return undefined for "whatever the host gate allows" (a
   *  write-capable node). Org policy `readOnlyOnly` (enforce) overrides it. */
  envelopeFor?: (node: ProposalNode) => NodeEnvelope | undefined;
  /**
   * Write mode (writes.ts). Hosts pass this only when their `graph.writes`
   * setting is on; absent = every node stays read-only, as before. The host
   * also keeps its own permission gate in `loopOptions.beforeToolExecute`:
   * every node call still passes it. On top of it the engine adds the write
   * scope envelope and a side-effect gate (push, publish, tag, deploy, send,
   * MCP tools) that only `confirmSideEffect` can let through.
   */
  writes?: GraphTurnWrites;
}

/** What a host supplies to let graph nodes change files. */
export interface GraphTurnWrites {
  /** Check names the host can run; offered to the planner for verify nodes.
   *  None = writes can't be verified, so none are offered. */
  checks: string[];
  /** Runs named checks (through the host's own gate). */
  runChecks: NonNullable<RunGraphOptions['runChecks']>;
  /** Content hashes, for write records and re-verifying resume. */
  hashFiles: NonNullable<RunGraphOptions['hashFiles']>;
  /** Changed working-tree paths (git status), for the stray-change check. */
  workspaceChanges?: RunGraphOptions['workspaceChanges'];
  /** Workspace root (normalizes edit paths). */
  workspaceRoot: string;
  /** Tools a write node may use: read tools, edit tools, test tools. */
  writeTools: string[];
  /** Gate files no node may change. Default DEFAULT_PROTECTED_PATHS. */
  protectedPaths?: readonly string[];
  /** The host's decision on an external side effect from a node — normally
   *  an approval card. Absent = refused. Must not auto-approve. */
  confirmSideEffect?: (call: { name: string; params: Record<string, string> }, what: string) => Promise<boolean>;
  /** Appended guidance for a write node's prompt (its scope etc.). */
  writeNodePrompt?: (node: { id: string; prompt: string; writes: string[] }) => string;
  /** Contract retries per write node (capped at MAX_CONTRACT_RETRIES). Default 1. */
  retries?: number;
}

/** A gate that refuses external side effects unless the host confirms. */
export function sideEffectGate(confirm?: GraphTurnWrites['confirmSideEffect']): ToolGate {
  return async (call) => {
    const what = classifyExternalSideEffect(call);
    if (!what) return { allow: true };
    if (confirm && (await confirm(call, what))) return { allow: true };
    return {
      allow: false,
      reason: `graph node: this ${what}. Inside a graph that needs the user's decision and was not approved — do not retry it; report it as a step for the user.`,
    };
  };
}

export interface RunGraphTurnOptions {
  task: string;
  host: GraphTurnHost;
  /** The org's `graph` policy section, already fetched by the host. */
  policy?: GraphPolicy;
  defaults?: GraphPolicyDefaults;
  signal?: AbortSignal;
  /** Every graph:* event (stamped with runId). */
  emitEvent?: (type: string, payload?: unknown) => void;
  /** Persistence hook — called after every node settles and at the end.
   *  Best-effort: a throw is swallowed. */
  onRecord?: (record: GraphRunRecord) => void;
  /** Resume this record instead of planning: done nodes restore, the rest
   *  re-run (failures included). */
  resume?: GraphRunRecord;
  runId?: string;
}

export type GraphTurnOutcome =
  /** The graph ran; `answer` holds the sink outputs (may be partial on failure). */
  | 'ran'
  /** The planner said direct/loop — run the turn normally. */
  | 'not-graph'
  /** The planner's proposal was invalid (or over the node cap) — run normally. */
  | 'rejected'
  /** Org policy (enforce mode) forbids graph runs — run normally. */
  | 'disabled';

export interface GraphTurnResult {
  outcome: GraphTurnOutcome;
  runId: string;
  answer: string;
  /** Present when the graph ran. */
  result?: GraphRunResult;
  record?: GraphRunRecord;
  /** Planner reason or rejection errors, for logs. */
  reason?: string;
  /** Every policy rule this run broke (watch) or was held to (enforce). */
  violations: GraphPolicyViolation[];
  limits: GraphLimits;
}

const newRunId = (): string => `graph-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const sinkIdsOf = (nodes: Array<{ id: string; dependsOn?: string[] }>): Set<string> => {
  const dependedUpon = new Set(nodes.flatMap((n) => n.dependsOn ?? []));
  return new Set(nodes.filter((n) => !dependedUpon.has(n.id)).map((n) => n.id));
};

/** Ids of nodes whose envelope reaches beyond the read-only tool list. */
function writeNodesOf(spec: GraphSpec, readOnlyTools: string[]): string[] {
  const ro = new Set(readOnlyTools);
  return spec.nodes
    .filter((n) => {
      const allow = n.envelope?.allowTools;
      if (!allow) return true; // no allowlist = everything the host gate allows
      return allow.some((t) => !ro.has(t));
    })
    .map((n) => n.id);
}

const preview = (text: string | undefined, max = 280): string | undefined =>
  text === undefined ? undefined : text.length > max ? `${text.slice(0, max)}…` : text;

const outputText = (output: unknown): string | undefined =>
  output === undefined || output === null ? undefined : typeof output === 'string' ? output : JSON.stringify(output);

/** The sinks' outputs joined — a graph turn's answer. */
export function graphAnswer(spec: GraphSpec, result: { nodes: Record<string, NodeResult> }): string {
  const sinks = sinkIdsOf(spec.nodes);
  return spec.nodes
    .filter((n) => sinks.has(n.id))
    .map((n) => result.nodes[n.id]?.output)
    .filter((out): out is string => typeof out === 'string' && out.trim().length > 0)
    .join('\n\n')
    .trim();
}

/**
 * Plan (or resume), apply policy, run, and return the answer. Never routes a
 * turn the user can't get back: every non-'ran' outcome means "run this turn
 * normally". Throws only on cancellation-unrelated programming errors from
 * the host's own callbacks; a cancelled run returns outcome 'ran' with
 * result.status 'cancelled'.
 */
export async function runGraphTurn(opts: RunGraphTurnOptions): Promise<GraphTurnResult> {
  const runId = opts.runId ?? opts.resume?.runId ?? newRunId();
  const host = opts.host;
  const limits = resolveGraphLimits(opts.policy, opts.defaults ?? GRAPH_POLICY_DEFAULTS);
  const emit = (type: string, payload?: Record<string, unknown>): void => {
    try {
      opts.emitEvent?.(type, { runId, ...(payload ?? {}) });
    } catch {
      /* a UI callback must never break the run */
    }
  };
  const base = { runId, answer: '', limits };

  // 1 — org switch. Enforce: don't route at all. Watch: say so and continue.
  const switchViolations = graphPolicyViolations(opts.policy);
  if (!limits.allowed) {
    emit('graph:policy', { mode: limits.mode, enforced: true, violations: switchViolations });
    return { ...base, outcome: 'disabled', violations: switchViolations };
  }

  // 2 — a plan: the persisted one (resume) or a fresh proposal.
  let spec: GraphSpec;
  let nodePrompts: Record<string, string>;
  let executors: Record<string, NodeExecutor>;
  let reason: string | undefined;
  const task = opts.resume?.task ?? opts.task;
  // Write mode is on only when the host supplies it, offers at least one
  // check, and policy does not hold the run to read-only nodes (enforce).
  const writes = host.writes && host.writes.checks.length > 0 && !limits.readOnlyOnly ? host.writes : undefined;
  const loopDeps: LoopNodeDeps = {
    registry: host.registry,
    ctx: host.ctx,
    chatFactory: host.chatFactory,
    loopOptions: writes
      ? {
          ...(host.loopOptions ?? {}),
          beforeToolExecute: composeGates(sideEffectGate(writes.confirmSideEffect), host.loopOptions?.beforeToolExecute),
        }
      : host.loopOptions,
    systemPrompt: host.systemPrompt,
    coverage: host.coverage,
    pathCanon: host.pathCanon,
  };
  // A verify node (checks, no writes) runs no model turn: its contract is
  // the host's checks, so it can't talk itself into a pass.
  const executorFor = (n: { id: string; envelope?: NodeEnvelope; contract?: { checks?: string[] } }): NodeExecutor =>
    n.contract?.checks?.length && !isWriteNode(n)
      ? () => ({ output: `checks: ${n.contract!.checks!.join(', ')}`, summary: `ran ${n.contract!.checks!.join(', ')}` })
      : wrapLoopAsNode(loopDeps, defaultNodePrompt(nodePrompts[n.id] ?? ''));
  if (opts.resume) {
    spec = opts.resume.spec;
    nodePrompts = { ...opts.resume.nodePrompts };
    const writeRun = spec.nodes.some(isWriteNode) || spec.nodes.some((n) => n.contract?.checks?.length);
    if (writeRun && !writes) {
      const why = limits.readOnlyOnly
        ? 'this run changes files and your organization allows read-only graph nodes only'
        : 'this run changes files and the host has graph writes off';
      emit('graph:not_graph', { kind: 'rejected', reason: why });
      return { ...base, outcome: 'rejected', reason: why, violations: switchViolations };
    }
    executors = Object.fromEntries(spec.nodes.map((n) => [n.id, executorFor(n)]));
    // A tightened policy applies on resume too: envelopes re-derive below.
  } else {
    emit('graph:planning', { task });
    const chat = await host.chatFactory();
    let plannerText = '';
    const plannerLimits = {
      maxNodes: limits.maxNodes,
      ...(writes
        ? { writes: { checks: writes.checks, protectedPaths: writes.protectedPaths ?? DEFAULT_PROTECTED_PATHS } }
        : {}),
    };
    for await (const chunk of chat([{ role: 'user', content: buildPlannerPrompt(task, plannerLimits) }])) {
      if (opts.signal?.aborted) break;
      plannerText += chunk;
    }
    if (opts.signal?.aborted) {
      emit('graph:not_graph', { kind: 'cancelled', reason: 'stopped before the plan was ready' });
      return { ...base, outcome: 'not-graph', reason: 'cancelled', violations: switchViolations };
    }
    const parsed = parseGraphProposal(plannerText, plannerLimits);
    if (!parsed.ok || !parsed.proposal) {
      const why = parsed.errors.join('; ');
      emit('graph:not_graph', { kind: 'rejected', reason: why });
      return { ...base, outcome: 'rejected', reason: why, violations: switchViolations };
    }
    if (parsed.proposal.kind !== 'graph' || !parsed.proposal.nodes?.length) {
      emit('graph:not_graph', { kind: parsed.proposal.kind, reason: parsed.proposal.reason });
      return { ...base, outcome: 'not-graph', reason: parsed.proposal.reason, violations: switchViolations };
    }
    reason = parsed.proposal.reason;
    const proposalNodes: ProposalNode[] = parsed.proposal.nodes;
    nodePrompts = Object.fromEntries(
      proposalNodes.map((n) => [
        n.id,
        n.writes?.length && writes?.writeNodePrompt
          ? `${n.prompt}${writes.writeNodePrompt({ id: n.id, prompt: n.prompt, writes: n.writes })}`
          : n.prompt,
      ])
    );
    const baseEnvelope = host.envelopeFor ?? (() => ({ allowTools: host.readOnlyTools }));
    const built = materializeProposal(parsed.proposal, {
      makeExecutor: () => () => ({}),
      envelopeFor: (node) => (node.writes?.length && writes ? { allowTools: writes.writeTools } : baseEnvelope(node)),
      writeRetries: writes?.retries,
      protectedPaths: writes?.protectedPaths,
    });
    spec = built.spec;
    executors = Object.fromEntries(spec.nodes.map((n) => [n.id, executorFor(n)]));
  }

  // 3 — envelopes. Sinks may publish a shareable page, unless policy says
  // read-only only (enforce) — in watch mode that is reported, not blocked.
  const sinks = sinkIdsOf(spec.nodes);
  const publishTools = host.publishTools ?? [];
  const artifactIntent = publishTools.length > 0 && wantsArtifactDeliverable(task);
  const wantsPublish = (id: string): boolean => artifactIntent && sinks.has(id);
  const requestedSpec: GraphSpec = {
    nodes: spec.nodes.map((n) => ({
      ...n,
      envelope:
        wantsPublish(n.id) && !isWriteNode(n) ? { allowTools: [...host.readOnlyTools, ...publishTools] } : n.envelope,
    })),
  };
  const requestedConcurrency = opts.defaults?.maxConcurrency ?? GRAPH_POLICY_DEFAULTS.maxConcurrency;
  const violations = [
    ...switchViolations,
    ...graphPolicyViolations(opts.policy, {
      nodes: requestedSpec.nodes.length,
      maxConcurrency: requestedConcurrency,
      writeNodes: writeNodesOf(requestedSpec, host.readOnlyTools),
    }).filter((v) => v.rule !== 'disabled'),
  ];
  const enforceReadOnly = limits.readOnlyOnly;
  spec = enforceReadOnly
    ? { nodes: requestedSpec.nodes.map((n) => ({ ...n, envelope: { allowTools: host.readOnlyTools } as NodeEnvelope })) }
    : requestedSpec;
  // A sink that can't publish must not be told to, so the publish
  // instruction is only appended when the envelope actually allows it.
  if (!opts.resume) {
    // Every read sink answers the user's request itself, not only the
    // planner's paraphrase of it (userRequestSection).
    for (const n of spec.nodes) {
      if (sinks.has(n.id) && !isWriteNode(n)) {
        nodePrompts[n.id] += userRequestSection(task);
        executors[n.id] = executorFor(n);
      }
    }
  }
  if (!enforceReadOnly && !opts.resume) {
    for (const n of spec.nodes) {
      if (wantsPublish(n.id) && !isWriteNode(n) && host.sinkPublishInstruction)
        nodePrompts[n.id] += host.sinkPublishInstruction;
    }
    // Rebuild the sink executors so they see the appended instruction.
    for (const n of spec.nodes) {
      if (wantsPublish(n.id) && !isWriteNode(n)) executors[n.id] = executorFor(n);
    }
  }
  const maxConcurrency = Math.max(1, Math.min(limits.maxConcurrency, requestedConcurrency));
  if (opts.policy || violations.length > 0) {
    emit('graph:policy', { mode: limits.mode, enforced: limits.mode === 'enforce', violations });
  }

  // 4 — announce the plan, then run.
  const roSet = new Set(host.readOnlyTools);
  const planNodes: GraphPlanNode[] = spec.nodes.map((n) => ({
    id: n.id,
    label: n.label ?? n.id,
    dependsOn: n.dependsOn ?? [],
    readOnly:
      !isWriteNode(n) && (n.envelope?.allowTools ?? []).every((t) => roSet.has(t)) && Boolean(n.envelope?.allowTools),
    prompt: preview(nodePrompts[n.id]),
    contract: n.contract,
    ...(n.model?.model ? { model: n.model.model } : {}),
  }));
  emit('graph:plan', { task, reason, nodes: planNodes, maxConcurrency, resumed: Boolean(opts.resume) });

  const saveRecord = (checkpoint: GraphCheckpoint): GraphRunRecord => {
    const record: GraphRunRecord = {
      version: 1,
      savedAt: new Date().toISOString(),
      runId,
      task,
      spec,
      checkpoint,
      nodePrompts,
    };
    try {
      opts.onRecord?.(record);
    } catch {
      /* persistence must never stall or kill the run */
    }
    return record;
  };
  let lastRecord: GraphRunRecord | undefined;
  const reported = new Map<string, string>();
  const onCheckpoint: RunGraphOptions['onCheckpoint'] = (checkpoint) => {
    lastRecord = saveRecord(checkpoint);
    for (const [id, r] of Object.entries(checkpoint.nodes)) {
      if (r.state === 'pending' || r.state === 'running') continue;
      const key = `${r.state}:${r.endedAt ?? ''}`;
      if (reported.get(id) === key) continue;
      reported.set(id, key);
      emit('graph:node_result', {
        id,
        state: r.state,
        summary: r.summary,
        output: preview(outputText(r.output), 8000),
        evidence: r.evidence,
        error: r.error,
        contractViolations: r.contractViolations,
        durationMs: r.durationMs,
        ...(r.writes ? { writes: r.writes } : {}),
        ...(r.attempts && r.attempts > 1 ? { attempts: r.attempts } : {}),
      });
    }
  };
  // Nodes restored from a resume are already settled — don't re-report them.
  for (const [id, r] of Object.entries(opts.resume?.checkpoint.nodes ?? {})) {
    if (r.state === 'done') reported.set(id, `${r.state}:${r.endedAt ?? ''}`);
  }

  const result = await runGraph(spec, executors, {
    maxConcurrency,
    signal: opts.signal,
    resumeFrom: opts.resume?.checkpoint,
    onCheckpoint,
    ...(writes
      ? {
          runChecks: writes.runChecks,
          hashFiles: writes.hashFiles,
          workspaceChanges: writes.workspaceChanges,
          workspaceRoot: writes.workspaceRoot,
        }
      : {}),
    emitEvent: (type, payload) => emit(type, (payload ?? {}) as Record<string, unknown>),
  });
  return {
    ...base,
    outcome: 'ran',
    answer: graphAnswer(spec, result),
    result,
    record: lastRecord,
    reason,
    violations,
  };
}
