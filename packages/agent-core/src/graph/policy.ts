/**
 * Graph governance — the org-policy half of the graph runtime (Phase 11).
 *
 * An org can switch graph runs off, or cap them: fewer nodes, less
 * parallelism, read-only nodes only. Every host (CLI, IDE, Desktop, cloud
 * runner) evaluates the SAME pure function so a policy means the same thing
 * everywhere; hosts only differ in where the policy document comes from.
 *
 * Modes, matching the rest of the managed policy:
 *   watch    nothing is blocked; every rule the run WOULD break is reported
 *            (graph:policy event + the host's audit log) so an admin can see
 *            the effect before switching it on.
 *   enforce  disabled → the host never routes to a graph; caps are applied
 *            (planner told the lower node cap, concurrency clamped, write
 *            nodes refused).
 *
 * Plain data in, plain data out — no I/O, so the same decision can be logged,
 * shown in a UI and asserted in a test.
 */

export type GraphPolicyMode = 'watch' | 'enforce';

/** The `graph` section of a managed policy. Every field optional: an absent
 *  field means "no org rule", i.e. the host default applies. */
export interface GraphPolicy {
  /** false = graph runs are not allowed at all. Default true. */
  enabled?: boolean;
  /** Most nodes one planned graph may have (planner proposals above it are
   *  rejected). Clamped to 2..12. */
  maxNodes?: number;
  /** Most nodes running at once. Clamped to 1..8. */
  maxConcurrency?: number;
  /** true = every node runs read-only (no write-capable nodes, no sink
   *  publish). */
  readOnlyOnly?: boolean;
  /** Absent = 'enforce', the same rule as the policy's `desktop` section.
   *  The console writes 'watch' explicitly for a new section so a rule
   *  reports before it blocks. */
  mode?: GraphPolicyMode;
}

/** Host defaults when no org rule applies. */
export interface GraphPolicyDefaults {
  maxNodes: number;
  maxConcurrency: number;
}

export const GRAPH_POLICY_DEFAULTS: GraphPolicyDefaults = { maxNodes: 6, maxConcurrency: 2 };

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.floor(value)));

/** Normalise an untrusted policy blob (from a server, a file or an env var)
 *  into a GraphPolicy. Unknown fields are dropped, out-of-range numbers are
 *  clamped, wrong types are ignored. Never throws. */
export function normalizeGraphPolicy(raw: unknown): GraphPolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: GraphPolicy = {};
  if (typeof r.enabled === 'boolean') out.enabled = r.enabled;
  if (typeof r.maxNodes === 'number' && Number.isFinite(r.maxNodes)) out.maxNodes = clamp(r.maxNodes, 2, 12);
  if (typeof r.maxConcurrency === 'number' && Number.isFinite(r.maxConcurrency)) {
    out.maxConcurrency = clamp(r.maxConcurrency, 1, 8);
  }
  if (typeof r.readOnlyOnly === 'boolean') out.readOnlyOnly = r.readOnlyOnly;
  if (r.mode === 'watch' || r.mode === 'enforce') out.mode = r.mode;
  return Object.keys(out).length > 0 ? out : undefined;
}

export type GraphPolicyRule = 'disabled' | 'max-nodes' | 'max-concurrency' | 'read-only';

export interface GraphPolicyViolation {
  rule: GraphPolicyRule;
  /** One plain sentence for logs and UIs. */
  message: string;
  /** What the run asked for and what the policy allows, where numeric. */
  requested?: number;
  limit?: number;
  /** Node ids involved (read-only rule). */
  nodes?: string[];
}

/** The limits a host should actually run with. */
export interface GraphLimits {
  /** false = do not route to (or run) a graph. */
  allowed: boolean;
  maxNodes: number;
  maxConcurrency: number;
  readOnlyOnly: boolean;
  mode: GraphPolicyMode;
  /** True when an org policy section exists at all (even in watch mode). */
  governed: boolean;
}

/**
 * Limits for the next graph run. In watch mode the host defaults stay in
 * force (nothing changes for the user); in enforce mode the org's caps win,
 * but a policy can only TIGHTEN a host default, never loosen it.
 */
export function resolveGraphLimits(
  policy: GraphPolicy | undefined,
  defaults: GraphPolicyDefaults = GRAPH_POLICY_DEFAULTS
): GraphLimits {
  const mode: GraphPolicyMode = policy?.mode ?? 'enforce';
  const governed = policy !== undefined;
  if (!policy || mode === 'watch') {
    // No policy, or watch: host defaults stay; violations are only reported.
    return {
      allowed: true,
      maxNodes: defaults.maxNodes,
      maxConcurrency: defaults.maxConcurrency,
      readOnlyOnly: false,
      mode,
      governed,
    };
  }
  return {
    allowed: policy.enabled !== false,
    maxNodes: Math.min(defaults.maxNodes, policy.maxNodes ?? defaults.maxNodes),
    maxConcurrency: Math.min(defaults.maxConcurrency, policy.maxConcurrency ?? defaults.maxConcurrency),
    readOnlyOnly: policy.readOnlyOnly === true,
    mode,
    governed,
  };
}

/** What one concrete run is about to do. */
export interface GraphRunShape {
  nodes: number;
  maxConcurrency: number;
  /** Ids of nodes whose envelope allows anything beyond read-only tools. */
  writeNodes?: string[];
}

/**
 * Every rule `shape` breaks under `policy`, regardless of mode. Hosts report
 * these in watch mode and block on them in enforce mode. Empty = compliant
 * (or no policy).
 */
export function graphPolicyViolations(policy: GraphPolicy | undefined, shape?: GraphRunShape): GraphPolicyViolation[] {
  if (!policy) return [];
  const out: GraphPolicyViolation[] = [];
  if (policy.enabled === false) {
    out.push({ rule: 'disabled', message: 'Graph runs are turned off by your organization.' });
  }
  if (!shape) return out;
  if (policy.maxNodes !== undefined && shape.nodes > policy.maxNodes) {
    out.push({
      rule: 'max-nodes',
      message: `The plan has ${shape.nodes} nodes; your organization allows ${policy.maxNodes}.`,
      requested: shape.nodes,
      limit: policy.maxNodes,
    });
  }
  if (policy.maxConcurrency !== undefined && shape.maxConcurrency > policy.maxConcurrency) {
    out.push({
      rule: 'max-concurrency',
      message: `The run would start ${shape.maxConcurrency} nodes at once; your organization allows ${policy.maxConcurrency}.`,
      requested: shape.maxConcurrency,
      limit: policy.maxConcurrency,
    });
  }
  if (policy.readOnlyOnly && (shape.writeNodes?.length ?? 0) > 0) {
    out.push({
      rule: 'read-only',
      message: `Your organization allows read-only graph nodes only; ${shape.writeNodes!.length} node(s) could change files or publish.`,
      nodes: shape.writeNodes,
    });
  }
  return out;
}
