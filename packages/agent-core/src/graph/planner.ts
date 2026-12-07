/**
 * Phase 9 — the planner: let the MODEL propose a graph; the HOST owns
 * everything that runs.
 *
 * Hard boundary, per the plan ("the planner never owns the scheduler"):
 * a proposal is pure DATA — ids, dependencies, per-node prompts, and a
 * read-only hint. The model cannot name tools, pick executors, set
 * concurrency, or touch scheduling. The host validates the proposal
 * (structure, caps, DAG-ness), maps hints to envelopes it controls, builds
 * the executors itself, and runs the graph with ITS options. A malicious or
 * confused proposal can therefore only produce a smaller/different DAG of
 * host-controlled work — never wider capabilities.
 *
 * Classification contract: the model first decides HOW a task should run —
 *   direct  one answer, no tools needed beyond a single turn
 *   loop    one focused multi-step turn (today's tool loop)
 *   graph   ≥2 separable chunks that benefit from explicit deps/parallelism
 * "graph always wins" is exactly the assumption Phase 10's bench exists to
 * test, so `direct`/`loop` are first-class outcomes, not failures.
 */
import {
  validateGraph,
  type CompletionContract,
  type GraphNodeSpec,
  type GraphSpec,
  type NodeEnvelope,
  type NodeExecutor,
} from './types';
import {
  DEFAULT_PROTECTED_PATHS,
  ancestorsOf,
  scopeGlobProblem,
  scopeTouchesProtected,
  writeConflicts,
} from './writes';
import type { ModelTierName, NodeModelAssignment } from './modelTier';

export type ExecutionKind = 'direct' | 'loop' | 'graph';

/** One node as the model proposes it. Deliberately narrow: no tool names, no
 *  envelopes, no scheduler knobs — just work description + shape. */
export interface ProposalNode {
  id: string;
  /** Self-contained instruction for this node's turn. */
  prompt: string;
  label?: string;
  dependsOn?: string[];
  /** Hint that this node only reads/inspects. The HOST decides what envelope
   *  that maps to; in v1 hosts run ALL planned nodes read-only regardless. */
  readOnly?: boolean;
  /** Optional model-tier hint ("strong" | "fast"). Only a hint: the host
   *  resolves it against its own tier config and policy (modelTier.ts), and
   *  synthesis/verify nodes never drop to fast on a hint. */
  tier?: ModelTierName;
  /** Write nodes only (when the host enables writes): workspace-relative
   *  path globs this node changes. The host turns it into the node's write
   *  scope; edits outside it are refused. */
  writes?: string[];
  /** Host-named checks this node must pass (verify nodes), from the list the
   *  host offered the planner. Names only — never commands. */
  checks?: string[];
}

export interface GraphProposal {
  kind: ExecutionKind;
  /** One sentence the UI can show for the classification. */
  reason?: string;
  /** Present iff kind === 'graph'. */
  nodes?: ProposalNode[];
}

export interface PlannerLimits {
  /** Cap on proposed nodes. Default 6 — enough to prove decomposition,
   *  small enough that a runaway proposal can't fan out a fleet. */
  maxNodes?: number;
  /** Ask the planner for per-node "tier" hints. Off by default, so hosts that
   *  do not run model tiers see the exact prompt they always have. */
  tierHints?: boolean;
  /**
   * Offer write nodes. Absent = every node is read-only and a proposal that
   * declares writes is rejected. `checks` are the check names the host can
   * run; a write graph must end in a verify node using at least one of them,
   * so with no checks the host cannot verify writes and none are offered.
   */
  writes?: { checks: string[]; protectedPaths?: readonly string[] };
}

const DEFAULT_MAX_NODES = 6;

function writeRules(limits: PlannerLimits): string[] {
  const w = limits.writes;
  if (!w || w.checks.length === 0) {
    return ['- Every node is read-only: a task that must change files is "loop", not "graph".'];
  }
  return [
    '',
    'Nodes may change files (write nodes) when the task is code work that splits into independent parts:',
    '- A write node lists the files or folders it changes in "writes" (workspace-relative paths or globs such as "src/parser/**" or "src/util.ts"). Keep it narrow; never the whole repository.',
    '- Write nodes that do not depend on each other run in parallel, so their "writes" must not overlap. When two parts touch the same files, make one depend on the other.',
    `- End with a verify node ("readOnly": true) that depends on every write node and lists the checks to run in "checks" — choose from: ${w.checks.map((c) => `"${c}"`).join(', ')}.`,
    '- Never change CI workflows, lint, test or type-check configuration, or other gate files, and never push, publish, tag, deploy or send anything: those are the user\'s steps after the graph.',
    '- Plain single-area changes are "loop". Use "graph" for writes only when the parts are genuinely independent.',
    '- Example node: {"id":"update-parser","prompt":"…","writes":["src/parser/**"]} and {"id":"verify","prompt":"Run the checks.","dependsOn":["update-parser","update-cli"],"readOnly":true,"checks":["tests"]}',
  ];
}

/** The classification+proposal prompt. One completion, no tools. */
export function buildPlannerPrompt(task: string, limits: PlannerLimits = {}): string {
  const maxNodes = limits.maxNodes ?? DEFAULT_MAX_NODES;
  return [
    'You are a planning classifier for a coding agent. Decide how the task below should run and answer with ONE JSON object in a ```json fence and nothing else.',
    '',
    'Choose "kind":',
    '- "direct": answerable in one response without multi-step tool work.',
    '- "loop": one focused multi-step turn (read/edit/verify in sequence) — the default for most coding tasks.',
    `- "graph": ONLY when the task splits into 2-${maxNodes} separable chunks where explicit dependencies or parallelism genuinely help (e.g. survey several areas independently, then synthesize).`,
    '',
    'JSON shape:',
    '{"kind":"direct"|"loop"|"graph","reason":"one sentence","nodes":[{"id":"kebab-case","label":"short","prompt":"self-contained instruction","dependsOn":["other-id"],"readOnly":true}]}',
    '',
    'Rules for "graph":',
    `- 2 to ${maxNodes} nodes; ids kebab-case and unique; dependsOn only lists earlier-declared ids; no cycles.`,
    '- Each node prompt must stand alone (its reader sees ONLY that prompt plus its dependencies\' results).',
    '- End with a node that depends on the others and synthesizes the final answer.',
    '- Mark nodes that only read/inspect with "readOnly": true.',
    ...(limits.tierHints
      ? [
          '- Optionally add "tier": "fast" to a node that only gathers or lists material, or "tier": "strong" to one that needs careful reasoning. The final synthesis node is always strong.',
        ]
      : []),
    '- Omit "nodes" entirely for "direct" and "loop".',
    ...writeRules(limits),
    '',
    'Task:',
    task.trim()
  ].join('\n');
}

export interface ParsedProposal {
  ok: boolean;
  proposal?: GraphProposal;
  errors: string[];
}

/**
 * Parse + strictly validate a model response into a proposal. Never throws.
 * Accepts a ```json fence or bare JSON amid prose (first balanced object).
 */
export function parseGraphProposal(text: string, limits: PlannerLimits = {}): ParsedProposal {
  const maxNodes = limits.maxNodes ?? DEFAULT_MAX_NODES;
  const raw = extractJsonObject(text);
  if (!raw) return { ok: false, errors: ['no JSON object found in the planner response'] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, errors: ['planner response JSON does not parse'] };
  }
  const obj = parsed as Partial<GraphProposal> & { nodes?: unknown };
  const errors: string[] = [];

  if (obj.kind !== 'direct' && obj.kind !== 'loop' && obj.kind !== 'graph') {
    errors.push(`kind must be direct|loop|graph (got ${JSON.stringify(obj.kind)})`);
  }

  let nodes: ProposalNode[] | undefined;
  if (obj.kind === 'graph') {
    if (!Array.isArray(obj.nodes) || obj.nodes.length === 0) {
      errors.push('graph proposals need a non-empty "nodes" array');
    } else if (obj.nodes.length > maxNodes) {
      errors.push(`too many nodes: ${obj.nodes.length} (max ${maxNodes})`);
    } else {
      nodes = [];
      for (const [i, n] of (obj.nodes as unknown[]).entries()) {
        const node = n as Partial<ProposalNode>;
        if (!node || typeof node.id !== 'string' || node.id.trim() === '') {
          errors.push(`node[${i}]: missing id`);
          continue;
        }
        if (typeof node.prompt !== 'string' || node.prompt.trim().length < 8) {
          errors.push(`node "${node.id}": missing or trivial prompt`);
          continue;
        }
        const writes = Array.isArray(node.writes) ? node.writes : undefined;
        const checks = Array.isArray(node.checks) ? node.checks : undefined;
        nodes.push({
          id: node.id.trim(),
          prompt: node.prompt.trim(),
          label: typeof node.label === 'string' ? node.label : undefined,
          dependsOn: Array.isArray(node.dependsOn) ? node.dependsOn.filter((d): d is string => typeof d === 'string') : undefined,
          readOnly: node.readOnly === true,
          ...(node.tier === 'strong' || node.tier === 'fast' ? { tier: node.tier } : {}),
          ...(writes && writes.length ? { writes: writes.map((w) => (typeof w === 'string' ? w.trim() : (w as unknown as string))) } : {}),
          ...(checks && checks.length ? { checks: checks as string[] } : {}),
        });
      }
      if (errors.length === 0 && nodes.length > 0) {
        // Structural validation via the same code the scheduler trusts.
        const structural = validateGraph({ nodes: nodes.map(({ id, dependsOn }) => ({ id, dependsOn })) });
        if (!structural.ok) errors.push(...structural.errors);
      }
      if (errors.length === 0 && nodes.length > 0) errors.push(...validateWriteProposal(nodes, limits));
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    proposal: {
      kind: obj.kind as ExecutionKind,
      reason: typeof obj.reason === 'string' ? obj.reason : undefined,
      nodes,
    },
  };
}

/**
 * Host rules for write proposals: writes only when offered, narrow scopes
 * inside the workspace that keep off gate files, checks only from the offered
 * names, and every write node covered by a verify node that depends on it.
 */
function validateWriteProposal(nodes: ProposalNode[], limits: PlannerLimits): string[] {
  const errors: string[] = [];
  const offered = limits.writes && limits.writes.checks.length > 0 ? limits.writes : undefined;
  const protectedPaths = offered?.protectedPaths ?? DEFAULT_PROTECTED_PATHS;
  const writers = nodes.filter((n) => n.writes?.length);
  for (const n of nodes) {
    if (n.writes?.length) {
      if (!offered) {
        errors.push(`node "${n.id}" declares writes, but this graph is read-only`);
        continue;
      }
      if (n.readOnly) errors.push(`node "${n.id}" is marked readOnly but declares writes`);
      if (n.checks?.length) errors.push(`node "${n.id}": put checks on a verify node, not on a write node`);
      for (const w of n.writes) {
        const problem = typeof w === 'string' ? scopeGlobProblem(w) : 'write scope entries must be strings';
        if (problem) errors.push(`node "${n.id}": ${problem}`);
      }
      const prot = scopeTouchesProtected(n.writes.filter((w) => typeof w === 'string'), protectedPaths);
      if (prot.length) errors.push(`node "${n.id}" would change gate files: ${prot.join(', ')}`);
    }
    if (n.checks?.length) {
      if (!offered) errors.push(`node "${n.id}" declares checks, but this graph is read-only`);
      else {
        const unknown = n.checks.filter((c) => typeof c !== 'string' || !offered.checks.includes(c));
        if (unknown.length) errors.push(`node "${n.id}": unknown checks ${JSON.stringify(unknown)} (available: ${offered.checks.join(', ')})`);
      }
    }
  }
  if (errors.length === 0 && writers.length > 0) {
    const spec: GraphSpec = { nodes: nodes.map(({ id, dependsOn }) => ({ id, dependsOn })) };
    const anc = ancestorsOf(spec);
    const verifiers = nodes.filter((n) => n.checks?.length);
    for (const w of writers) {
      if (!verifiers.some((v) => anc.get(v.id)?.has(w.id))) {
        errors.push(`write node "${w.id}" has no verify node with checks depending on it`);
      }
    }
  }
  return errors;
}

/** Write-node pairs the scheduler will serialize (overlapping scopes, no
 *  dependency between them) — for hosts to show before running. */
export function proposalWriteConflicts(nodes: ProposalNode[]): Array<[string, string]> {
  return writeConflicts({
    nodes: nodes.map((n) => ({ id: n.id, dependsOn: n.dependsOn, envelope: n.writes ? { writeScope: n.writes } : undefined })),
  });
}

/** First ```json fence, else the first balanced top-level {...}. */
function extractJsonObject(text: string): string | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fence && fence[1].trim().startsWith('{')) return fence[1].trim();
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export interface MaterializeOptions {
  /** Host-built executor for one proposed node (typically wrapLoopAsNode over
   *  the node's prompt). The proposal never supplies executors. */
  makeExecutor: (node: ProposalNode) => NodeExecutor;
  /** Host-owned envelope for one proposed node. The proposal's readOnly flag
   *  is a HINT; the host decides the actual bounds and may ignore or tighten
   *  it — it can never be loosened by the proposal. */
  envelopeFor: (node: ProposalNode) => NodeEnvelope | undefined;
  /** Host-owned model assignment per node (modelTier.ts). Absent = every
   *  node runs on the session model, as before. */
  modelFor?: (node: ProposalNode) => NodeModelAssignment | undefined;
  /** Contract retries for write nodes (capped by MAX_CONTRACT_RETRIES).
   *  Default 1: one more attempt with the violations, then stop and report. */
  writeRetries?: number;
  /** Protected paths for write nodes. Default DEFAULT_PROTECTED_PATHS. */
  protectedPaths?: readonly string[];
}

/** Turn a validated graph proposal into a runnable spec + executor map. */
export function materializeProposal(
  proposal: GraphProposal,
  opts: MaterializeOptions
): { spec: GraphSpec; executors: Record<string, NodeExecutor> } {
  if (proposal.kind !== 'graph' || !proposal.nodes || proposal.nodes.length === 0) {
    throw new Error('materializeProposal: only graph proposals with nodes can be materialized');
  }
  const specNodes: GraphNodeSpec[] = proposal.nodes.map((n) => {
    const hostEnvelope = opts.envelopeFor(n);
    const write = !!n.writes?.length;
    // The scope comes from the proposal, but only inside a host envelope:
    // the host's allowTools still decide whether edit tools exist at all.
    const envelope: NodeEnvelope | undefined = write
      ? {
          ...(hostEnvelope ?? {}),
          writeScope: [...n.writes!],
          protectedPaths: [...(hostEnvelope?.protectedPaths ?? opts.protectedPaths ?? DEFAULT_PROTECTED_PATHS)],
        }
      : hostEnvelope;
    // Every planned node must actually produce something — silence is the
    // graph version of a claim without work. Write nodes also keep to their
    // scope and off gate files; verify nodes must pass their checks.
    const contract: CompletionContract = { outputNonEmpty: true };
    if (write) {
      // A write node that changed nothing has not done its job (or claims
      // work it did not do): it needs at least one landed edit.
      contract.requireEvidence = [{ kind: 'file-changed' }];
      contract.diffWithinScope = true;
      contract.noProtectedChanges = true;
    }
    if (n.checks?.length) contract.checks = [...n.checks];
    return {
      id: n.id,
      label: n.label ?? n.id,
      dependsOn: n.dependsOn,
      envelope,
      contract,
      ...(opts.modelFor ? withModel(opts.modelFor(n)) : {}),
      ...(write ? { retry: { max: opts.writeRetries ?? 1 } } : {}),
    };
  });
  const executors: Record<string, NodeExecutor> = {};
  for (const n of proposal.nodes) executors[n.id] = opts.makeExecutor(n);
  return { spec: { nodes: specNodes }, executors };
}

function withModel(model: NodeModelAssignment | undefined): { model?: NodeModelAssignment } {
  return model ? { model } : {};
}

/**
 * Appended to a graph's sink step: the user's request verbatim. A sink's own
 * prompt is the planner's paraphrase of the task; on the 2026-12-07 graph
 * bench that paraphrase lost what the user asked for (an exact RESULT format,
 * which figures to report, what a summary must cover) in most failing runs.
 */
export function userRequestSection(task: string): string {
  return (
    "\n\n## The user's request\n\nYour answer is the final answer to this request. Answer it exactly as asked " +
    '(every part it asks about, the figures and the format it names), using the upstream results:\n\n' +
    task.trim().slice(0, 4000)
  );
}
