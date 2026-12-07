/**
 * Small graph-view helpers for GraphRunCard. Mirrors agent-core's
 * graphNodeDepths / graphRunCounts / canResumeGraphRun, kept local because
 * agent-core ships CommonJS only: a runtime import from it breaks bundlers
 * that resolve named exports statically (Rollup), so agent-ui imports its
 * types only.
 */
import type { GraphNodeView, GraphRunView } from "@burtson-labs/agent-core";

export function nodeDepths(nodes: Array<{ id: string; dependsOn?: string[] }>): Record<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth: Record<string, number> = {};
  const visiting = new Set<string>();
  const walk = (id: string): number => {
    if (depth[id] !== undefined) {
      return depth[id];
    }
    if (visiting.has(id)) {
      return 0;
    }
    visiting.add(id);
    const deps = (byId.get(id)?.dependsOn ?? []).filter((d) => byId.has(d));
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(walk));
    visiting.delete(id);
    depth[id] = d;
    return d;
  };
  for (const n of nodes) {
    walk(n.id);
  }
  return depth;
}

export function runCounts(view: GraphRunView): Record<GraphNodeView["state"], number> & { total: number } {
  const counts = {
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unverified: 0,
    total: view.nodes.length
  };
  for (const n of view.nodes) {
    counts[n.state] += 1;
  }
  return counts;
}

export function canResume(view: GraphRunView): boolean {
  if (
    view.status !== "failed" &&
    view.status !== "cancelled" &&
    view.status !== "unverified" &&
    view.status !== "interrupted"
  ) {
    return false;
  }
  return view.nodes.some((n) => n.state !== "done");
}
