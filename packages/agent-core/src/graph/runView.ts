/**
 * Graph run view — one reducer that folds graph:* events into the state a UI
 * shows (Phase 7, apps half). The CLI, IDE, Desktop and web surface all feed
 * the events they receive through `reduceGraphEvent`, so a run looks and
 * behaves the same wherever it executed: a run started by the CLI in the IDE
 * terminal, by the IDE's own engine, or by the cloud runner.
 *
 * Event vocabulary (all optional except the scheduler's own):
 *   graph:planning      {runId, task}                  planner asked
 *   graph:not_graph     {runId, kind, reason}          planner declined → normal turn
 *   graph:plan          {runId, task, reason, nodes[], maxConcurrency, resumed}
 *   graph:policy        {runId, mode, enforced, violations[]}
 *   graph:start         scheduler (nodes, maxConcurrency, resumed)
 *   graph:node_start | node_done | node_failed | node_contract_violation |
 *   node_skipped | node_cancelled | node_restored      scheduler
 *   graph:node_result   {id, state, summary, output, evidence, error,
 *                        contractViolations, durationMs}  after each settle
 *   graph:done          scheduler (status, durationMs, counts)
 *
 * Pure and immutable: returns a new view, never mutates the old one.
 */
import type { CompletionContract, EvidenceItem, NodeState } from './types';
import type { GraphPolicyMode, GraphPolicyViolation } from './policy';

/** One node as hosts describe it in graph:plan. */
export interface GraphPlanNode {
  id: string;
  label?: string;
  dependsOn?: string[];
  /** Runs with read-only tools only. */
  readOnly?: boolean;
  /** Short preview of the node's instruction (hosts truncate). */
  prompt?: string;
  contract?: CompletionContract;
  /** Model the node runs on, when the host assigns one per node. */
  model?: string;
}

export interface GraphPlanPayload {
  runId?: string;
  task?: string;
  reason?: string;
  nodes: GraphPlanNode[];
  maxConcurrency?: number;
  resumed?: boolean;
}

export interface GraphNodeView {
  id: string;
  label: string;
  dependsOn: string[];
  readOnly: boolean;
  prompt?: string;
  contract?: CompletionContract;
  model?: string;
  state: NodeState;
  /** True when the node was restored from a checkpoint (not re-run). */
  restored?: boolean;
  summary?: string;
  output?: string;
  evidence?: EvidenceItem[];
  error?: string;
  contractViolations?: string[];
  startedAt?: number;
  durationMs?: number;
  /** Write nodes: true from graph:node_start's `write` flag. */
  write?: boolean;
  /** Executor runs so far (graph:node_retry bumps it). */
  attempts?: number;
  /** True while the host runs the node's named checks. */
  checking?: boolean;
  /** Files the node changed (graph:node_result `writes`). */
  writes?: Array<{ path: string; hash: string | null }>;
}

export type GraphRunViewStatus =
  | 'planning'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  /** Nothing failed, but some node's checks could not run: changes made, not verified. */
  | 'unverified'
  /** The host lost the run (crash, reload) before graph:done arrived. */
  | 'interrupted';

export interface GraphRunView {
  runId?: string;
  task?: string;
  reason?: string;
  status: GraphRunViewStatus;
  nodes: GraphNodeView[];
  maxConcurrency?: number;
  resumed?: boolean;
  policy?: { mode: GraphPolicyMode; enforced: boolean; violations: GraphPolicyViolation[] };
  startedAt?: number;
  durationMs?: number;
}

export const emptyGraphRunView = (): GraphRunView => ({ status: 'planning', nodes: [] });

/** True for any event this module understands. */
export const isGraphEvent = (type: string): boolean => type.startsWith('graph:');

const terminalRun = (s: GraphRunViewStatus): boolean =>
  s === 'completed' || s === 'failed' || s === 'cancelled' || s === 'unverified' || s === 'interrupted';

function planNode(n: GraphPlanNode): GraphNodeView {
  return {
    id: n.id,
    label: n.label ?? n.id,
    dependsOn: [...(n.dependsOn ?? [])],
    readOnly: n.readOnly !== false,
    prompt: n.prompt,
    contract: n.contract,
    model: n.model,
    state: 'pending',
  };
}

function patchNode(view: GraphRunView, id: string | undefined, patch: Partial<GraphNodeView>, label?: string): GraphRunView {
  if (!id) return view;
  const index = view.nodes.findIndex((n) => n.id === id);
  if (index === -1) {
    // An event for a node the plan never announced (host without graph:plan,
    // e.g. an older CLI). Add it so progress is still visible.
    const added: GraphNodeView = { id, label: label ?? id, dependsOn: [], readOnly: true, state: 'pending', ...patch };
    return { ...view, nodes: [...view.nodes, added] };
  }
  const nodes = view.nodes.slice();
  nodes[index] = { ...nodes[index], ...patch };
  return { ...view, nodes };
}

const clip = (value: unknown, max: number): string | undefined => {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

/** Fold one event into the view. Unknown events return the view unchanged. */
export function reduceGraphEvent(view: GraphRunView, type: string, payload?: unknown, now: number = Date.now()): GraphRunView {
  const p = (payload ?? {}) as Record<string, unknown>;
  const id = typeof p.id === 'string' ? p.id : undefined;
  const label = typeof p.label === 'string' ? p.label : undefined;
  switch (type) {
    case 'graph:planning':
      return {
        ...emptyGraphRunView(),
        runId: typeof p.runId === 'string' ? p.runId : undefined,
        task: typeof p.task === 'string' ? p.task : undefined,
        startedAt: now,
      };
    case 'graph:plan': {
      const plan = p as unknown as GraphPlanPayload;
      return {
        ...view,
        runId: plan.runId ?? view.runId,
        task: plan.task ?? view.task,
        reason: plan.reason ?? view.reason,
        status: 'running',
        nodes: (Array.isArray(plan.nodes) ? plan.nodes : []).map(planNode),
        maxConcurrency: plan.maxConcurrency ?? view.maxConcurrency,
        resumed: plan.resumed === true,
        startedAt: view.startedAt ?? now,
      };
    }
    case 'graph:policy':
      return {
        ...view,
        policy: {
          mode: p.mode === 'enforce' ? 'enforce' : 'watch',
          enforced: p.enforced === true,
          violations: Array.isArray(p.violations) ? (p.violations as GraphPolicyViolation[]) : [],
        },
      };
    case 'graph:start':
      return {
        ...view,
        status: 'running',
        maxConcurrency: typeof p.maxConcurrency === 'number' ? p.maxConcurrency : view.maxConcurrency,
        resumed: p.resumed === true || view.resumed,
        startedAt: view.startedAt ?? now,
      };
    case 'graph:node_start':
      return patchNode(
        view,
        id,
        {
          state: 'running',
          startedAt: now,
          error: undefined,
          contractViolations: undefined,
          ...(typeof p.model === 'string' ? { model: p.model } : {}),
          ...(p.write === true ? { write: true, readOnly: false } : {}),
        },
        label
      );
    case 'graph:node_retry':
      return patchNode(
        view,
        id,
        {
          attempts: typeof p.attempt === 'number' ? p.attempt : undefined,
          checking: false,
          contractViolations: Array.isArray(p.violations) ? (p.violations as string[]) : undefined,
        },
        label
      );
    case 'graph:node_checks':
      return patchNode(view, id, { checking: true }, label);
    case 'graph:node_done':
      return patchNode(view, id, { state: 'done', checking: false, summary: clip(p.summary, 400) }, label);
    case 'graph:node_restored':
      return patchNode(view, id, { state: 'done', restored: true, summary: clip(p.summary, 400) }, label);
    case 'graph:node_unverified':
      return patchNode(
        view,
        id,
        {
          state: 'unverified',
          checking: false,
          error: Array.isArray(p.unavailable) ? `not verified: ${(p.unavailable as string[]).join('; ')}` : 'not verified',
        },
        label
      );
    case 'graph:node_failed':
      return patchNode(view, id, { state: 'failed', checking: false, error: clip(p.error, 600) }, label);
    case 'graph:node_contract_violation':
      return patchNode(
        view,
        id,
        { contractViolations: Array.isArray(p.violations) ? (p.violations as string[]) : undefined },
        label
      );
    case 'graph:node_skipped':
      return patchNode(view, id, { state: 'skipped' }, label);
    case 'graph:node_cancelled':
      return patchNode(view, id, { state: 'cancelled' }, label);
    case 'graph:node_result':
      return patchNode(
        view,
        id,
        {
          ...(typeof p.state === 'string' ? { state: p.state as NodeState } : {}),
          ...(p.summary !== undefined ? { summary: clip(p.summary, 400) } : {}),
          ...(p.output !== undefined ? { output: clip(p.output, 8000) } : {}),
          ...(Array.isArray(p.evidence) ? { evidence: p.evidence as EvidenceItem[] } : {}),
          ...(p.error !== undefined ? { error: clip(p.error, 600) } : {}),
          ...(Array.isArray(p.contractViolations) ? { contractViolations: p.contractViolations as string[] } : {}),
          ...(typeof p.durationMs === 'number' ? { durationMs: p.durationMs } : {}),
          ...(Array.isArray(p.writes) ? { writes: p.writes as GraphNodeView['writes'] } : {}),
          ...(typeof p.attempts === 'number' ? { attempts: p.attempts } : {}),
        },
        label
      );
    case 'graph:done': {
      const status =
        p.status === 'completed' || p.status === 'failed' || p.status === 'cancelled' || p.status === 'unverified'
          ? p.status
          : 'failed';
      return {
        ...view,
        status,
        durationMs: typeof p.durationMs === 'number' ? p.durationMs : view.startedAt ? now - view.startedAt : undefined,
        // A node still marked running when the run ends was cut off.
        nodes: view.nodes.map((n) => (n.state === 'running' ? { ...n, state: 'cancelled' } : n)),
      };
    }
    default:
      return view;
  }
}

/** Fold a whole list of events (e.g. a persisted turn log) into one view. */
export function graphRunViewFromEvents(events: Array<{ type: string; payload?: unknown; at?: number }>): GraphRunView | null {
  let view: GraphRunView | null = null;
  for (const e of events) {
    if (!isGraphEvent(e.type)) continue;
    view = reduceGraphEvent(view ?? emptyGraphRunView(), e.type, e.payload, e.at);
  }
  return view;
}

/** Mark a run the host lost track of (reload/crash mid-run) as interrupted. */
export function markGraphRunInterrupted(view: GraphRunView): GraphRunView {
  if (terminalRun(view.status)) return view;
  return {
    ...view,
    status: 'interrupted',
    nodes: view.nodes.map((n) => (n.state === 'running' ? { ...n, state: 'cancelled' } : n)),
  };
}

/** A finished-but-incomplete run can resume: done nodes restore, the rest re-run. */
export function canResumeGraphRun(view: GraphRunView): boolean {
  if (view.status !== 'failed' && view.status !== 'cancelled' && view.status !== 'interrupted') return false;
  return view.nodes.some((n) => n.state !== 'done');
}

/** Depth of each node in the DAG (0 = no dependencies) — UIs lay nodes out in
 *  columns by depth. Unknown/cyclic deps count as depth 0 rather than throwing. */
export function graphNodeDepths(nodes: Array<{ id: string; dependsOn?: string[] }>): Record<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth: Record<string, number> = {};
  const visiting = new Set<string>();
  const walk = (id: string): number => {
    if (depth[id] !== undefined) return depth[id];
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = (byId.get(id)?.dependsOn ?? []).filter((d) => byId.has(d));
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(walk));
    visiting.delete(id);
    depth[id] = d;
    return d;
  };
  for (const n of nodes) walk(n.id);
  return depth;
}

/** Counts for a one-line progress summary ("3/5 done · 1 failed"). */
export function graphRunCounts(view: GraphRunView): Record<NodeState, number> & { total: number } {
  const counts = {
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unverified: 0,
    total: view.nodes.length,
  };
  for (const n of view.nodes) counts[n.state] += 1;
  return counts;
}
