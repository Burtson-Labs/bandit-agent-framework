import { useMemo, useState } from "react";
import type { JSX } from "react";
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ClockIcon,
  ForwardIcon,
  MinusCircleIcon,
  StopIcon,
  XCircleIcon
} from "@heroicons/react/24/outline";
import type { GraphNodeView, GraphRunView } from "@burtson-labs/agent-core";
import { classNames } from "../utils/classNames.js";
import { canResume, nodeDepths, runCounts } from "../utils/graphView.js";

/**
 * One graph turn: the plan (nodes in dependency columns), live per-node
 * progress, contract results, an inspector for any node, and Stop / Resume.
 *
 * Pure view over a `GraphRunView` (agent-core `reduceGraphEvent`), so every
 * host — IDE sidebar, Agents window, web, Desktop — renders the same card from
 * the same events, wherever the run executed. Hosts pass callbacks only for
 * actions they support; a missing callback hides its button.
 */
export interface GraphRunCardProps {
  view: GraphRunView;
  /** Stop the run (shown while planning/running). */
  onStop?: () => void;
  /** Resume an incomplete run: finished nodes restore, the rest re-run. */
  onResume?: () => void;
  /** Re-run one node and everything that depends on it. */
  onRetryNode?: (nodeId: string) => void;
  /** Start with this node open in the inspector. */
  initialNodeId?: string;
  /** Start collapsed to the header line (e.g. a finished run in history). */
  defaultCollapsed?: boolean;
  className?: string;
}

const STATE_LABEL: Record<GraphNodeView["state"], string> = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
  cancelled: "Stopped",
  unverified: "Not verified"
};

const RUN_LABEL: Record<GraphRunView["status"], string> = {
  planning: "Planning",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Stopped",
  unverified: "Changes made, not verified",
  interrupted: "Interrupted"
};

const formatDuration = (ms?: number): string | undefined => {
  if (ms === undefined) {
    return undefined;
  }
  if (ms < 1000) {
    return `${ms} ms`;
  }
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} m ${Math.round(s % 60)} s`;
};

const StateIcon = ({ state }: { state: GraphNodeView["state"] }): JSX.Element => {
  const cls = "graph-run-card__state-icon";
  switch (state) {
    case "done":
      return <CheckCircleIcon className={cls} aria-hidden="true" />;
    case "failed":
      return <XCircleIcon className={cls} aria-hidden="true" />;
    case "running":
      return <ArrowPathIcon className={classNames(cls, "is-spinning")} aria-hidden="true" />;
    case "skipped":
      return <ForwardIcon className={cls} aria-hidden="true" />;
    case "cancelled":
      return <MinusCircleIcon className={cls} aria-hidden="true" />;
    default:
      return <ClockIcon className={cls} aria-hidden="true" />;
  }
};

/** Human description of a node's completion contract and whether it held. */
export function describeGraphContract(node: GraphNodeView): { label: string; status: "passed" | "failed" | "pending" }[] {
  const rules: string[] = [];
  const c = node.contract;
  if (c?.outputNonEmpty) {
    rules.push("Produces an answer");
  }
  if (c?.outputMatches) {
    rules.push(`Answer matches /${c.outputMatches}/`);
  }
  for (const req of c?.requireEvidence ?? []) {
    rules.push(`Evidence: ${req.kind}${req.min && req.min > 1 ? ` × ${req.min}` : ""}`);
  }
  const failed = (node.contractViolations?.length ?? 0) > 0;
  const status: "passed" | "failed" | "pending" =
    node.state === "done" ? "passed" : failed ? "failed" : "pending";
  return rules.map((label) => ({ label, status }));
}

function NodeInspector({
  node,
  onRetryNode,
  runActive
}: {
  node: GraphNodeView;
  onRetryNode?: (id: string) => void;
  runActive: boolean;
}): JSX.Element {
  const contract = describeGraphContract(node);
  return (
    <div className="graph-run-card__inspector" role="region" aria-label={`Node ${node.label}`}>
      <div className="graph-run-card__inspector-head">
        <span className={classNames("graph-run-card__pill", `is-${node.state}`)}>{STATE_LABEL[node.state]}</span>
        <strong className="graph-run-card__inspector-title">{node.label}</strong>
        <code className="graph-run-card__inspector-id">{node.id}</code>
        {onRetryNode && !runActive && node.state !== "pending" ? (
          <button type="button" className="graph-run-card__button" onClick={() => onRetryNode(node.id)}>
            Retry node
          </button>
        ) : null}
      </div>
      <dl className="graph-run-card__facts">
        <dt>Depends on</dt>
        <dd>{node.dependsOn.length ? node.dependsOn.join(", ") : "Nothing — starts first"}</dd>
        <dt>Tools</dt>
        <dd>{node.readOnly ? "Read-only" : "Can change files or publish"}</dd>
        {node.model ? (
          <>
            <dt>Model</dt>
            <dd>{node.model}</dd>
          </>
        ) : null}
        {node.durationMs !== undefined ? (
          <>
            <dt>Time</dt>
            <dd>
              {formatDuration(node.durationMs)}
              {node.restored ? " (restored from the earlier run)" : ""}
            </dd>
          </>
        ) : null}
      </dl>
      {node.prompt ? (
        <div className="graph-run-card__section">
          <div className="graph-run-card__section-label">Instruction</div>
          <p className="graph-run-card__prompt">{node.prompt}</p>
        </div>
      ) : null}
      {contract.length ? (
        <div className="graph-run-card__section">
          <div className="graph-run-card__section-label">Contract</div>
          <ul className="graph-run-card__contract">
            {contract.map((rule) => (
              <li key={rule.label} className={`is-${rule.status}`}>
                {rule.status === "passed" ? "✓" : rule.status === "failed" ? "✕" : "·"} {rule.label}
              </li>
            ))}
          </ul>
          {node.contractViolations?.length ? (
            <p className="graph-run-card__error">{node.contractViolations.join("; ")}</p>
          ) : null}
        </div>
      ) : null}
      {node.evidence?.length ? (
        <div className="graph-run-card__section">
          <div className="graph-run-card__section-label">Evidence</div>
          <ul className="graph-run-card__evidence">
            {node.evidence.map((e, i) => (
              <li key={`${e.kind}-${i}`}>
                <code>{e.kind}</code>
                {e.detail ? ` ${e.detail}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {node.error && !node.contractViolations?.length ? (
        <p className="graph-run-card__error">{node.error}</p>
      ) : null}
      {node.output || node.summary ? (
        <div className="graph-run-card__section">
          <div className="graph-run-card__section-label">Output</div>
          <pre className="graph-run-card__output">{node.output ?? node.summary}</pre>
        </div>
      ) : null}
    </div>
  );
}

export const GraphRunCard = ({
  view,
  onStop,
  onResume,
  onRetryNode,
  initialNodeId,
  defaultCollapsed = false,
  className
}: GraphRunCardProps): JSX.Element => {
  const [selectedId, setSelectedId] = useState<string | undefined>(initialNodeId);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const columns = useMemo(() => {
    const depths = nodeDepths(view.nodes);
    const cols: GraphNodeView[][] = [];
    for (const node of view.nodes) {
      const d = depths[node.id] ?? 0;
      (cols[d] ??= []).push(node);
    }
    return cols.filter(Boolean);
  }, [view.nodes]);
  const counts = runCounts(view);
  const active = view.status === "planning" || view.status === "running";
  const resumable = canResume(view);
  const selected = view.nodes.find((n) => n.id === selectedId);
  const violations = view.policy?.violations ?? [];
  const duration = formatDuration(view.durationMs);

  return (
    <section
      className={classNames("graph-run-card", `is-${view.status}`, className)}
      aria-label="Graph run"
      data-run-id={view.runId}
    >
      <header className="graph-run-card__header">
        <button
          type="button"
          className="graph-run-card__toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((c) => !c)}
        >
          <span className="graph-run-card__title">Graph run</span>
          <span className={classNames("graph-run-card__pill", `is-${view.status}`)}>{RUN_LABEL[view.status]}</span>
          <span className="graph-run-card__meta">
            {view.status === "planning"
              ? "Asking the model for a plan…"
              : `${counts.done}/${counts.total} nodes done` +
                (counts.failed ? ` · ${counts.failed} failed` : "") +
                (counts.skipped ? ` · ${counts.skipped} skipped` : "") +
                (view.maxConcurrency ? ` · up to ${view.maxConcurrency} at once` : "") +
                (duration ? ` · ${duration}` : "")}
          </span>
        </button>
        <div className="graph-run-card__actions">
          {active && onStop ? (
            <button type="button" className="graph-run-card__button is-stop" onClick={onStop}>
              <StopIcon className="graph-run-card__button-icon" aria-hidden="true" />
              Stop
            </button>
          ) : null}
          {!active && resumable && onResume ? (
            <button type="button" className="graph-run-card__button is-primary" onClick={onResume}>
              <ArrowPathIcon className="graph-run-card__button-icon" aria-hidden="true" />
              Resume
            </button>
          ) : null}
        </div>
      </header>
      {collapsed ? null : (
        <>
          {view.reason ? <p className="graph-run-card__reason">{view.reason}</p> : null}
          {violations.length ? (
            <div
              className={classNames(
                "graph-run-card__policy",
                view.policy?.enforced ? "is-enforced" : "is-watch"
              )}
              role="note"
            >
              <strong>
                {view.policy?.enforced ? "Limited by your organization's policy" : "Organization policy (watch mode) would limit this run"}
              </strong>
              <ul>
                {violations.map((v) => (
                  <li key={v.rule}>{v.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {view.nodes.length ? (
            <div className="graph-run-card__columns">
              {columns.map((col, depth) => (
                <div className="graph-run-card__column" key={depth}>
                  <div className="graph-run-card__column-label">
                    {depth === 0 ? "Starts first" : `Step ${depth + 1}`}
                  </div>
                  {col.map((node) => (
                    <button
                      type="button"
                      key={node.id}
                      className={classNames(
                        "graph-run-card__node",
                        `is-${node.state}`,
                        selectedId === node.id && "is-selected"
                      )}
                      aria-pressed={selectedId === node.id}
                      title={`${node.label} — ${STATE_LABEL[node.state]}`}
                      onClick={() => setSelectedId((cur) => (cur === node.id ? undefined : node.id))}
                    >
                      <StateIcon state={node.state} />
                      <span className="graph-run-card__node-text">
                        <span className="graph-run-card__node-label">{node.label}</span>
                        <span className="graph-run-card__node-sub">
                          {STATE_LABEL[node.state]}
                          {node.restored ? " · restored" : ""}
                          {node.durationMs !== undefined ? ` · ${formatDuration(node.durationMs)}` : ""}
                          {node.dependsOn.length ? ` · after ${node.dependsOn.join(", ")}` : ""}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : null}
          {selected ? <NodeInspector node={selected} onRetryNode={onRetryNode} runActive={active} /> : null}
          {!selected && view.nodes.length && !active ? (
            <p className="graph-run-card__hint">Select a node to see its instruction, contract, evidence and output.</p>
          ) : null}
        </>
      )}
    </section>
  );
};
