/**
 * Graph scheduler — deterministic host code that runs a validated DAG.
 * (Phase 4's conservative core, shipped with Phase 1 so the types are provably
 * runnable; budgets/checkpoints layer on later without changing this surface.)
 *
 * Semantics:
 *  - A node runs once ALL of its dependencies are 'done'.
 *  - `maxConcurrency` caps simultaneously-running nodes. Default 2 — the
 *    plan's "safe default concurrency": enough to prove parallel lift, small
 *    enough that filesystem/tool contention stays rare. Callers raise it
 *    deliberately.
 *  - Failure is contained, not contagious across branches: when a node fails,
 *    its transitive dependents are 'skipped'; independent branches keep
 *    running to completion. Overall status is then 'failed'.
 *  - Cancellation (opts.signal) stops launching new nodes; already-running
 *    executors receive the same signal and are awaited; never-started nodes
 *    end 'cancelled'. Overall status 'cancelled' (a cancelled run never
 *    reports 'failed' — the user stopped it, it didn't break).
 *  - Events mirror the tool loop's (type, payload) convention so hosts fold
 *    graph progress into the SAME stream that already carries tool_loop:*
 *    (Phase 7): graph:start, graph:node_start, graph:node_done,
 *    graph:node_failed, graph:node_skipped, graph:node_cancelled, graph:done.
 */
import {
  graphFingerprint,
  validateGraph,
  type GraphCheckpoint,
  type GraphRunResult,
  type GraphSpec,
  type NodeExecutor,
  type NodeResult,
  type EvidenceItem,
} from './types';
import { checkContract } from './contracts';
import {
  DEFAULT_PROTECTED_PATHS,
  MAX_CONTRACT_RETRIES,
  changedPathsFromEvidence,
  checkWriteContract,
  isWriteNode,
  matchesAny,
  workspaceRelative,
  scopesOverlap,
  type FileWrite,
} from './writes';

/** Result of the host running a node's named checks. */
export interface ChecksResult {
  ok: boolean;
  /** One line per failed check, with enough output to act on. */
  failures: string[];
  /** Checks that could not run at all (their tool is not installed where
   *  checks run), with the reason. With no failures, the node ends
   *  `unverified`: not done, not retried. */
  unavailable?: string[];
  evidence?: EvidenceItem[];
}

export interface RunGraphOptions {
  /** Cap on simultaneously running nodes. Default 2 (conservative). */
  maxConcurrency?: number;
  /** Abort the whole run. */
  signal?: AbortSignal;
  /** Progress events — same shape as the tool loop's emitEvent. */
  emitEvent?: (type: string, payload?: unknown) => void;
  /**
   * Durability hook (Phase 5): called with a fresh checkpoint after every
   * node settles and once at the end. Best-effort like the loop's
   * onMessagesSnapshot — not awaited, a throw is swallowed; persistence
   * must never stall or kill a run.
   */
  onCheckpoint?: (checkpoint: GraphCheckpoint) => void;
  /**
   * Resume a prior run: nodes 'done' in the checkpoint are restored without
   * re-running (outputs/evidence flow to dependents; emits graph:node_restored);
   * every other state re-runs — failures included, retrying them is the point.
   * Throws if the checkpoint's spec fingerprint doesn't match this spec.
   */
  resumeFrom?: GraphCheckpoint;
  /**
   * Write contracts: run a node's named checks (contract.checks). Required
   * when any node declares checks. The scheduler calls it only while no
   * other node is editing, and never launches a write node while checks run,
   * so tests see a quiet working tree.
   */
  runChecks?: (input: { nodeId: string; checks: string[]; signal: AbortSignal }) => Promise<ChecksResult>;
  /** Hash workspace-relative files (hash null = missing). Lets the scheduler
   *  record what each write node changed and re-verify it on resume. */
  hashFiles?: (paths: string[]) => Promise<FileWrite[]>;
  /** Workspace-relative paths the working tree shows as changed (git status),
   *  or null when unknown. Enables the check for changes outside every
   *  declared write scope (a command that wrote somewhere else). */
  workspaceChanges?: () => Promise<string[] | null>;
  /** Workspace root, to normalize edit evidence paths. */
  workspaceRoot?: string;
}

/** Executors per node id, or one executor shared by every node. */
export type GraphExecutors = NodeExecutor | Record<string, NodeExecutor>;

export async function runGraph(
  spec: GraphSpec,
  executors: GraphExecutors,
  opts: RunGraphOptions = {}
): Promise<GraphRunResult> {
  const startedAt = Date.now();
  const validation = validateGraph(spec);
  if (!validation.ok) {
    throw new Error(`invalid graph: ${validation.errors.join('; ')}`);
  }
  const maxConcurrency = Math.max(1, opts.maxConcurrency ?? 2);
  const emit = opts.emitEvent ?? (() => undefined);
  const signal = opts.signal;

  const executorFor = (id: string): NodeExecutor => {
    if (typeof executors === 'function') return executors;
    const fn = executors[id];
    if (!fn) throw new Error(`no executor for node: ${id}`);
    return fn;
  };
  // Resolve every executor up front so a missing one fails the run BEFORE any
  // node starts, not halfway through.
  for (const node of spec.nodes) executorFor(node.id);
  if (spec.nodes.some((n) => n.contract?.checks?.length) && !opts.runChecks) {
    throw new Error('graph declares checks but the host gave no runChecks');
  }

  const fingerprint = graphFingerprint(spec);
  if (opts.resumeFrom && opts.resumeFrom.specFingerprint !== fingerprint) {
    throw new Error('resume checkpoint does not match this graph (node ids/dependencies differ)');
  }

  const results: Record<string, NodeResult> = {};
  /** Write nodes that were mid-run when the resumed run died. */
  const interrupted = new Set<string>();
  for (const node of spec.nodes) {
    const prior = opts.resumeFrom?.nodes[node.id];
    if (prior && prior.state === 'done') {
      // Restore completed work verbatim — the executor does NOT re-run, and
      // dependents see the original output/evidence.
      results[node.id] = { ...prior };
    } else {
      if (prior?.state === 'running' && isWriteNode(node)) interrupted.add(node.id);
      results[node.id] = { id: node.id, state: 'pending' };
    }
  }

  const checkpoint = (): GraphCheckpoint => ({
    version: 1,
    specFingerprint: fingerprint,
    // Deep-ish copy so a persisted checkpoint can't be mutated by the
    // still-running scheduler between write and flush.
    nodes: Object.fromEntries(Object.entries(results).map(([id, r]) => [id, { ...r }])),
  });
  const fireCheckpoint = (): void => {
    try {
      opts.onCheckpoint?.(checkpoint());
    } catch {
      /* persistence must never stall or kill the run */
    }
  };
  const dependents = new Map<string, string[]>();
  for (const node of spec.nodes) {
    for (const dep of node.dependsOn ?? []) {
      const list = dependents.get(dep) ?? [];
      list.push(node.id);
      dependents.set(dep, list);
    }
  }
  const deps = new Map<string, string[]>(spec.nodes.map((n) => [n.id, n.dependsOn ?? []]));
  const labelOf = new Map<string, string>(spec.nodes.map((n) => [n.id, n.label ?? n.id]));
  const specOf = new Map(spec.nodes.map((n) => [n.id, n]));

  const running = new Map<string, Promise<void>>();
  let anyFailed = false;
  let anyUnverified = false;

  const readyToRun = (id: string): boolean =>
    results[id].state === 'pending' &&
    (deps.get(id) ?? []).every((d) => results[d].state === 'done');

  /** A dependency failed or was skipped/cancelled → this node can never run. */
  const blocked = (id: string): boolean =>
    results[id].state === 'pending' &&
    (deps.get(id) ?? []).some((d) => {
      const s = results[d].state;
      return s === 'failed' || s === 'skipped' || s === 'cancelled' || s === 'unverified';
    });

  const markSkippedCascade = (): void => {
    // Iterate to a fixed point: skipping a node can block its own dependents.
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of spec.nodes) {
        if (blocked(node.id)) {
          results[node.id] = { ...results[node.id], state: 'skipped' };
          emit('graph:node_skipped', { id: node.id, label: labelOf.get(node.id) });
          changed = true;
        }
      }
    }
  };

  // ── Write coordination ──────────────────────────────────────────────────
  // runningWriters: write nodes from launch to settle (scope exclusion).
  // editing: write nodes whose executor is running right now.
  // checking: nodes running their named checks (no writer may launch/edit).
  const runningWriters = new Set<string>();
  const editing = new Set<string>();
  const checking = new Set<string>();
  let waiters: Array<() => void> = [];
  const notify = (): void => {
    const w = waiters;
    waiters = [];
    for (const fn of w) fn();
  };
  const waitUntil = async (cond: () => boolean): Promise<void> => {
    while (!cond()) await new Promise<void>((r) => waiters.push(r));
  };
  let checkChain: Promise<unknown> = Promise.resolve();
  const runChecksQuiet = (id: string, checks: string[]): Promise<ChecksResult> => {
    checking.add(id);
    const run = checkChain.then(async () => {
      await waitUntil(() => [...editing].every((e) => e === id));
      return opts.runChecks!({ nodeId: id, checks, signal: signal ?? new AbortController().signal });
    });
    checkChain = run.catch(() => undefined);
    return run.finally(() => {
      checking.delete(id);
      notify();
    });
  };
  const writerMayLaunch = (id: string): boolean => {
    const node = specOf.get(id);
    if (!node || !isWriteNode(node)) return true;
    if (checking.size > 0) return false;
    for (const other of runningWriters) {
      if (scopesOverlap(node.envelope?.writeScope, specOf.get(other)?.envelope?.writeScope)) return false;
    }
    return true;
  };
  // Changes already in the working tree before this run, with their hashes:
  // only what changes from here on counts against a node.
  const baseline = new Map<string, string | null>();
  const allScopes = spec.nodes.flatMap((n) => (isWriteNode(n) ? n.envelope!.writeScope! : []));
  const strayChanges = async (protectedPaths: readonly string[]): Promise<string[]> => {
    if (!opts.workspaceChanges) return [];
    const current = (await opts.workspaceChanges()) ?? [];
    const candidates = current.filter((p) => {
      const rel = workspaceRelative(p, opts.workspaceRoot) ?? workspaceRelative(p) ?? p;
      return !matchesAny(rel, allScopes) || matchesAny(rel, protectedPaths);
    });
    if (candidates.length === 0) return [];
    const hashes = opts.hashFiles ? await opts.hashFiles(candidates) : candidates.map((p) => ({ path: p, hash: '?' }));
    return hashes
      .filter((h) => !baseline.has(h.path) || (opts.hashFiles && baseline.get(h.path) !== h.hash))
      .map((h) => h.path);
  };

  const launch = (id: string): void => {
    const record = results[id];
    const node = specOf.get(id)!;
    const write = isWriteNode(node);
    record.state = 'running';
    record.startedAt = Date.now();
    if (write) {
      runningWriters.add(id);
      editing.add(id);
    }
    const model = node.model;
    emit('graph:node_start', {
      id,
      label: labelOf.get(id),
      write,
      ...(model ? { model: model.model, tier: model.tier, modelReasons: model.reasons } : {}),
    });
    const upstream: Record<string, NodeResult> = {};
    for (const d of deps.get(id) ?? []) upstream[d] = results[d];
    const maxRetries = Math.min(MAX_CONTRACT_RETRIES, Math.max(0, node.retry?.max ?? 0));
    const protectedPaths = node.envelope?.protectedPaths ?? DEFAULT_PROTECTED_PATHS;

    const promise = (async () => {
      const changed = new Set<string>();
      const evidence: EvidenceItem[] = [];
      let previousViolations: string[] | undefined;
      try {
        for (let attempt = 1; ; attempt++) {
          record.attempts = attempt;
          let outcome;
          try {
            outcome = await executorFor(id)({
              nodeId: id,
              signal: signal ?? new AbortController().signal,
              upstream,
              envelope: node.envelope,
              model,
              attempt,
              previousViolations,
              interrupted: attempt === 1 && interrupted.has(id) ? true : undefined,
            });
          } finally {
            if (write) {
              editing.delete(id);
              notify();
            }
          }
          // Phase 3: the node only counts as done if its completion contract
          // holds. A violation is a FAILURE — "finished but produced nothing it
          // promised" must not feed downstream nodes.
          const violations = checkContract(node.contract, outcome ?? {});
          record.output = outcome?.output;
          record.summary = outcome?.summary;
          if (outcome?.usage) {
            // Every attempt's model use counts toward the step's cost.
            const prev = record.usage;
            record.usage = {
              modelCalls: (prev?.modelCalls ?? 0) + outcome.usage.modelCalls,
              promptChars: (prev?.promptChars ?? 0) + outcome.usage.promptChars,
              completionChars: (prev?.completionChars ?? 0) + outcome.usage.completionChars,
            };
          }
          evidence.push(...(outcome?.evidence ?? []));
          record.evidence = evidence.length ? [...evidence] : outcome?.evidence;
          if (write) {
            for (const p of changedPathsFromEvidence(outcome?.evidence, opts.workspaceRoot)) changed.add(p);
            violations.push(...checkWriteContract(node, [...changed]));
            const stray = await strayChanges(protectedPaths);
            if (stray.length > 0) {
              violations.push(
                `contract: files changed outside every declared write scope (or gate files): ${stray.join(', ')}`
              );
            }
          }
          if (violations.length === 0 && node.contract?.checks?.length && !signal?.aborted) {
            emit('graph:node_checks', { id, label: labelOf.get(id), checks: node.contract.checks });
            const checks = await runChecksQuiet(id, node.contract.checks);
            if (checks.evidence?.length) {
              evidence.push(...checks.evidence);
              record.evidence = [...evidence];
            }
            const unavailable = checks.unavailable ?? [];
            if (!checks.ok && checks.failures.length === 0 && unavailable.length > 0) {
              // The work is there but could not be checked: say so, never
              // claim success, and don't retry (a retry cannot install a tool).
              record.state = 'unverified';
              record.unverified = unavailable;
              record.error = `not verified: ${unavailable.join('; ')}`;
              anyUnverified = true;
              emit('graph:node_unverified', { id, label: labelOf.get(id), unavailable });
              break;
            }
            if (!checks.ok) {
              violations.push(
                ...(checks.failures.length ? checks.failures : ['checks failed']).map((f) => `check failed: ${f}`),
                ...unavailable.map((u) => `check could not run: ${u}`)
              );
            }
          }
          if (violations.length === 0) {
            record.state = 'done';
            break;
          }
          if (attempt <= maxRetries && !signal?.aborted) {
            previousViolations = violations;
            emit('graph:node_retry', { id, label: labelOf.get(id), attempt: attempt + 1, violations });
            if (write) {
              // Never edit while another node's checks are running.
              await waitUntil(() => checking.size === 0);
              editing.add(id);
            }
            continue;
          }
          record.state = 'failed';
          record.error = violations.join('; ');
          record.contractViolations = violations;
          anyFailed = true;
          emit('graph:node_contract_violation', { id, label: labelOf.get(id), violations });
          emit('graph:node_failed', { id, label: labelOf.get(id), error: record.error });
          break;
        }
        if (record.state === 'done') {
          emit('graph:node_done', { id, label: labelOf.get(id), summary: record.summary });
        }
      } catch (err) {
        record.state = 'failed';
        record.error = err instanceof Error ? err.message : String(err);
        anyFailed = true;
        emit('graph:node_failed', { id, label: labelOf.get(id), error: record.error });
      } finally {
        if (write && changed.size > 0) {
          // What this node changed, recorded even on failure so the report
          // and a later resume can say exactly which files it touched.
          try {
            record.writes = opts.hashFiles
              ? await opts.hashFiles([...changed].sort())
              : [...changed].sort().map((p) => ({ path: p, hash: null }));
          } catch {
            record.writes = [...changed].sort().map((p) => ({ path: p, hash: null }));
          }
        }
        if (write) {
          editing.delete(id);
          runningWriters.delete(id);
          notify();
        }
        record.endedAt = Date.now();
        record.durationMs = record.endedAt - (record.startedAt ?? record.endedAt);
        running.delete(id);
        // Durability: snapshot after every settle so a crash between nodes
        // loses at most the in-flight node's work.
        fireCheckpoint();
      }
    })();
    running.set(id, promise);
  };

  // Baseline + resume re-verification run before any node launches.
  if (opts.workspaceChanges && allScopes.length > 0) {
    try {
      const dirty = (await opts.workspaceChanges()) ?? [];
      const hashes = opts.hashFiles ? await opts.hashFiles(dirty) : dirty.map((p) => ({ path: p, hash: null }));
      for (const h of hashes) baseline.set(h.path, h.hash);
    } catch {
      /* no baseline: every change counts */
    }
  }
  const reverified: string[] = [];
  if (opts.resumeFrom) {
    for (const node of spec.nodes) {
      const r = results[node.id];
      if (r.state !== 'done' || !isWriteNode(node)) continue;
      const problems: string[] = [];
      try {
        if (r.writes?.length && opts.hashFiles) {
          const now = await opts.hashFiles(r.writes.map((w) => w.path));
          const byPath = new Map(now.map((h) => [h.path, h.hash]));
          const moved = r.writes.filter((w) => w.hash !== null && byPath.get(w.path) !== w.hash);
          const gone = r.writes.filter((w) => w.hash === null && byPath.get(w.path) !== null && byPath.get(w.path) !== undefined);
          if (moved.length || gone.length) {
            problems.push(
              `resume: files this node changed are different now (${[...moved, ...gone].map((w) => w.path).join(', ')}); not re-running it automatically — inspect them, then retry the node`
            );
          }
        }
        if (problems.length === 0 && node.contract?.checks?.length) {
          const checks = await opts.runChecks!({
            nodeId: node.id,
            checks: node.contract.checks,
            signal: signal ?? new AbortController().signal,
          });
          if (!checks.ok && checks.failures.length === 0 && (checks.unavailable?.length ?? 0) > 0) {
            // Re-verification could not run: the node stays unverified (it
            // re-runs its checks on the next resume), not failed.
            results[node.id] = {
              ...r,
              state: 'unverified',
              unverified: checks.unavailable,
              error: `not verified: ${checks.unavailable!.join('; ')}`,
            };
            anyUnverified = true;
            continue;
          }
          if (!checks.ok) problems.push(...checks.failures.map((f) => `resume: check failed: ${f}`));
        }
      } catch (err) {
        problems.push(`resume: could not re-verify (${err instanceof Error ? err.message : String(err)})`);
      }
      if (problems.length > 0) {
        results[node.id] = { ...r, state: 'failed', error: problems.join('; '), contractViolations: problems };
        anyFailed = true;
      } else {
        reverified.push(node.id);
      }
    }
  }

  emit('graph:start', { nodes: spec.nodes.length, maxConcurrency, resumed: Boolean(opts.resumeFrom) });
  for (const node of spec.nodes) {
    if (results[node.id].state === 'done' && opts.resumeFrom) {
      emit('graph:node_restored', {
        id: node.id,
        label: labelOf.get(node.id),
        summary: results[node.id].summary,
        reverified: reverified.includes(node.id) || undefined,
      });
    } else if (results[node.id].state === 'failed' && opts.resumeFrom) {
      emit('graph:node_failed', { id: node.id, label: labelOf.get(node.id), error: results[node.id].error });
    } else if (results[node.id].state === 'unverified' && opts.resumeFrom) {
      emit('graph:node_unverified', {
        id: node.id,
        label: labelOf.get(node.id),
        unavailable: results[node.id].unverified,
      });
    }
  }

  // Main pump: launch every ready node up to the cap, wait for one running
  // node to settle, repeat. Skip-cascade runs each pass so a failure releases
  // its blocked subtree immediately (as 'skipped', not stuck 'pending').
  for (;;) {
    markSkippedCascade();
    if (!signal?.aborted) {
      for (const node of spec.nodes) {
        if (running.size >= maxConcurrency) break;
        if (readyToRun(node.id) && writerMayLaunch(node.id)) launch(node.id);
      }
    }
    if (running.size === 0) break;
    await Promise.race(running.values());
  }

  // Anything still pending at the end: cancelled (signal aborted before it
  // could start) — by construction nothing else can remain pending.
  for (const node of spec.nodes) {
    if (results[node.id].state === 'pending') {
      results[node.id] = { ...results[node.id], state: 'cancelled' };
      emit('graph:node_cancelled', { id: node.id, label: labelOf.get(node.id) });
    }
  }
  // Terminal snapshot — includes skips/cancels the per-settle checkpoints
  // may not have seen.
  fireCheckpoint();

  const status: GraphRunResult['status'] = signal?.aborted
    ? 'cancelled'
    : anyFailed
      ? 'failed'
      : anyUnverified
        ? 'unverified'
        : 'completed';
  const result: GraphRunResult = {
    status,
    nodes: results,
    durationMs: Date.now() - startedAt,
  };
  emit('graph:done', {
    status,
    durationMs: result.durationMs,
    done: Object.values(results).filter((r) => r.state === 'done').length,
    failed: Object.values(results).filter((r) => r.state === 'failed').length,
    skipped: Object.values(results).filter((r) => r.state === 'skipped').length,
    unverified: Object.values(results).filter((r) => r.state === 'unverified').length,
  });
  return result;
}
