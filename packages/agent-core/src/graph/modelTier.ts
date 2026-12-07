/**
 * Per-node model tiers — the graph pattern applied to model choice.
 *
 * A planned graph has nodes with different jobs: research/read nodes gather
 * material, the sink node synthesizes the answer, a verify node checks it.
 * This module lets a host run the gathering nodes on a cheaper "fast" model
 * and keep synthesis and verification on the "strong" one, with the same
 * three properties as the rest of the graph runtime:
 *
 *  - Zero inference. Roles come from the DAG's shape (sink or not) and the
 *    node's id/label, like the routing pre-gate; no model is asked.
 *  - Inside policy. A tier names a model the HOST configured; the result is
 *    always either that model, after it passed every policy check the host
 *    supplied (organization allow list, a lock such as offline mode,
 *    availability on the configured server, capabilities the session model
 *    has), or the session model. Out of policy never means "pick something
 *    else": it means "keep the session model, and say why".
 *  - Explainable. Every assignment carries its reasons, so a host can log
 *    exactly why a node ran where it did.
 *
 * The planner may HINT a tier per node. A hint can raise a node to strong; it
 * can lower a research node to fast only when that is the host default
 * anyway. Synthesis and verify nodes never drop to fast on a hint: the bench
 * has to show that is safe before anything moves the answer itself.
 *
 * Off unless a host opts in (no host default calls this). The bench decides
 * whether it ever becomes a default, the same bar as graph routing itself.
 */

export type ModelTierName = 'strong' | 'fast';

/** What a node does in the graph, derived from shape + naming. */
export type NodeRole = 'research' | 'synthesis' | 'verify';

/** The model a node runs on, and why. Plain data: persisted with the spec. */
export interface NodeModelAssignment {
  /** Model id the node runs on. */
  model: string;
  /** Tier the node asked for. */
  tier: ModelTierName;
  /** True when `model` is not the session model. */
  changed: boolean;
  /** Human-readable contributors, in order, for logs and /graph why. */
  reasons: string[];
}

export interface ModelTierConfig {
  /** The session's model: the fallback for every out-of-policy choice. */
  sessionModel: string;
  /** Model for the strong tier. Default: the session model. */
  strong?: string;
  /** Model for the fast tier. Default: the session model (tiers then no-op). */
  fast?: string;
}

/** Capabilities the policy check looks at (structural subset of the runtime's). */
export interface TierModelCapabilities {
  supportsToolCalling?: boolean;
  supportsVision?: boolean;
}

/**
 * Every check a candidate model must pass. All optional; the host supplies
 * what it knows. Each failing check keeps the session model.
 */
export interface ModelTierPolicy {
  /** Organization allow list: exact ids or `prefix*`. Absent/null = no list.
   *  An empty list allows nothing but the session model. */
  allowedModels?: readonly string[] | null;
  /** Set when policy forbids leaving the session model at all (a policy file
   *  that cannot be read, a provider that cannot switch models). The string
   *  is the reason shown. */
  lockedReason?: string;
  /** False when the model is not available where the session runs (not
   *  pulled on the Ollama server, not in the gateway catalog). */
  isAvailable?: (model: string) => boolean;
  /** Capabilities for a model id; undefined = unknown (not held against it). */
  capabilities?: (model: string) => TierModelCapabilities | undefined;
  /** The candidate must call tools natively (the session model does). */
  requireToolCalling?: boolean;
  /** The candidate must accept images (the turn carries images). */
  requireVision?: boolean;
}

/** Same matching rule as the desktop's `models.allowed`: exact id, or a
 *  prefix ending in `*`. No list allows every model. */
export function modelAllowedByList(allowed: readonly string[] | null | undefined, id: string): boolean {
  if (!Array.isArray(allowed)) {
    return true;
  }
  return allowed.some((p) => (p.endsWith('*') ? id.startsWith(p.slice(0, -1)) : p === id));
}

const VERIFY_NAME = /(?:^|[-_\s])(verify|verification|check|checks|validate|validation|review|qa|test|tests|criteria|confirm)(?:$|[-_\s])/i;
const VERIFY_PROMPT = /^\s*(verify|check|validate|confirm|review|test)\b/i;

/** Role of one node: verify by name, synthesis if nothing depends on it
 *  (a sink) or it combines two or more upstream results, research otherwise. Returns the reason with it. */
export function inferNodeRole(
  node: { id: string; label?: string; prompt?: string; dependsOn?: string[] },
  isSink: boolean
): { role: NodeRole; reason: string } {
  const name = `${node.id} ${node.label ?? ''}`;
  const named = VERIFY_NAME.exec(name);
  if (named) {
    return { role: 'verify', reason: `named "${named[1].toLowerCase()}"` };
  }
  if (node.prompt && VERIFY_PROMPT.test(node.prompt)) {
    return { role: 'verify', reason: 'prompt starts with a verification verb' };
  }
  if (isSink) {
    return { role: 'synthesis', reason: 'sink: nothing depends on it' };
  }
  const fanIn = node.dependsOn?.length ?? 0;
  if (fanIn >= 2) {
    return { role: 'synthesis', reason: `combines ${fanIn} upstream results` };
  }
  return { role: 'research', reason: 'feeds another node' };
}

/** Host default: gathering is fast, the answer and its check are strong. */
export function defaultTierForRole(role: NodeRole): ModelTierName {
  return role === 'research' ? 'fast' : 'strong';
}

export interface ResolveNodeModelInput {
  role: NodeRole;
  roleReason?: string;
  /** The planner's tier hint for this node, if any. */
  tierHint?: ModelTierName;
  config: ModelTierConfig;
  policy?: ModelTierPolicy;
}

/** Why a candidate is out of policy, or null when it passes every check. */
export function tierPolicyViolation(model: string, policy: ModelTierPolicy | undefined): string | null {
  if (!policy) {
    return null;
  }
  if (policy.lockedReason) {
    return policy.lockedReason;
  }
  if (!modelAllowedByList(policy.allowedModels, model)) {
    return `${model} is not in the organization's allowed models`;
  }
  if (policy.isAvailable && !policy.isAvailable(model)) {
    return `${model} is not available on the configured model server`;
  }
  const caps = policy.capabilities?.(model);
  if (policy.requireToolCalling && caps?.supportsToolCalling === false) {
    return `${model} has no native tool calling (the session model does)`;
  }
  if (policy.requireVision && caps?.supportsVision === false) {
    return `${model} cannot read images (this turn has images)`;
  }
  return null;
}

/** Pick one node's model: role default, planner hint, then policy. */
export function resolveNodeModel(input: ResolveNodeModelInput): NodeModelAssignment {
  const { role, config, policy } = input;
  const session = config.sessionModel;
  const reasons: string[] = [];
  let tier = defaultTierForRole(role);
  reasons.push(`${role} node${input.roleReason ? ` (${input.roleReason})` : ''} → ${tier} tier`);

  if (input.tierHint && input.tierHint !== tier) {
    if (input.tierHint === 'strong') {
      tier = 'strong';
      reasons.push('planner asked for the strong tier');
    } else {
      reasons.push(`planner hint "fast" ignored: ${role} nodes stay on the strong tier`);
    }
  }

  const candidate = (tier === 'strong' ? config.strong : config.fast)?.trim() || session;
  if (candidate === session) {
    reasons.push(`${tier} tier is the session model (${session})`);
    return { model: session, tier, changed: false, reasons };
  }
  const violation = tierPolicyViolation(candidate, policy);
  if (violation) {
    reasons.push(`kept the session model ${session}: ${violation}`);
    return { model: session, tier, changed: false, reasons };
  }
  reasons.push(`runs on ${candidate}`);
  return { model: candidate, tier, changed: true, reasons };
}

/** Assign every node of a DAG. Sinks are computed from `dependsOn`. */
export function assignNodeModels(
  nodes: ReadonlyArray<{ id: string; label?: string; prompt?: string; dependsOn?: string[]; tier?: ModelTierName }>,
  config: ModelTierConfig,
  policy?: ModelTierPolicy
): Record<string, NodeModelAssignment> {
  const dependedUpon = new Set(nodes.flatMap((n) => n.dependsOn ?? []));
  const out: Record<string, NodeModelAssignment> = {};
  for (const n of nodes) {
    const { role, reason } = inferNodeRole(n, !dependedUpon.has(n.id));
    out[n.id] = resolveNodeModel({ role, roleReason: reason, tierHint: n.tier, config, policy });
  }
  return out;
}

/** One log line: "scan-a → fast gemma4:e4b — research node (…) → fast tier; runs on gemma4:e4b". */
export function describeNodeModel(nodeId: string, a: NodeModelAssignment): string {
  return `${nodeId} → ${a.tier} ${a.model} — ${a.reasons.join('; ')}`;
}
