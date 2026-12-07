/**
 * The gateway ↔ runner contract. This file is the load-bearing artifact of
 * ADR "runtime unification, Option A": the commercial gateway (C#) keeps
 * auth, credits, tasks and GitHub; this service runs agent turns. The
 * seam stays small, versioned, and one-directional — a task comes in, a
 * stream of events goes out, and NOTHING else crosses.
 *
 * Rules, so the seam never rots into the reason someone reaches for a
 * rewrite:
 *
 *  - Version every envelope. A consumer that sees a newer protocol than it
 *    speaks must fail loudly, not guess.
 *  - The runner never learns about credits, orgs, billing, or GitHub App
 *    installations. If a field like that shows up here, it is a design
 *    bug, not a convenience.
 *  - The gateway never learns about the runtime's internals. It gets
 *    events it can persist and forward; that is all.
 *  - Additive changes only within a major version. Renaming or removing a
 *    field is a new protocol version, no exceptions.
 */

export const PROTOCOL_VERSION = 1 as const;

/**
 * Additive capabilities this runner build implements, advertised on
 * `GET /healthz`. A caller relying on a field an older runner would
 * silently ignore (e.g. `provider.egress`) must check for it here first —
 * ignoring a security field is not a safe degradation.
 */
export const RUNNER_CAPABILITIES = ['egress-policy', 'graph-events', 'graph-policy'] as const;

/** POST /v1/turns request body. */
export interface TurnRequest {
  protocol: typeof PROTOCOL_VERSION;
  /** Gateway's task id — echoed on every event so streams are attributable
   *  even when multiplexed into logs. The runner treats it as opaque. */
  taskId: string;
  /** Absolute path of an ALREADY-PREPARED workspace. Cloning and branch
   *  handling stay gateway-side for now — the runner edits, it does not
   *  provision. */
  workspacePath: string;
  /** The user's goal for this turn. */
  prompt: string;
  /** Provider selection. 'deterministic' exists so the seam can be proven
   *  and load-tested with no model attached. */
  provider: TurnProvider;
  /** Optional hard cap on tool-loop iterations. */
  maxIterations?: number;
  /** The org's managed-policy `graph` section (agent-core GraphPolicy):
   *  disable graph routing or cap nodes / concurrency / read-only. Watch
   *  mode only reports (graph:policy). Additive: check `graph-policy` on
   *  /healthz before relying on it. */
  graph?: unknown;
}

/**
 * Who chose a provider's endpoint, and so what it may reach. Absent = the
 * operator configured it (cluster daemon, Ollama Cloud) and it is trusted.
 * `'public-only'` = a USER supplied it (the Providers tab's custom Ollama
 * URL): the runner refuses unless every address it resolves to is public,
 * re-checks at connect time, and refuses redirects — see `egress.ts`.
 * Additive within protocol 1: an older runner ignores the field, so the
 * gateway must only send user URLs to a runner that reports
 * `egressPolicy` on /healthz.
 */
export type ProviderEgress = 'public-only';

export type TurnProvider =
  | { kind: 'deterministic'; script?: string[] }
  | {
      kind: 'ollama';
      baseUrl: string;
      model: string;
      /** Bearer key for Ollama Cloud (ollama.com) — the runtime's provider
       *  layer already sends it as an Authorization header. Omit for a
       *  local/cluster daemon. */
      apiKey?: string;
      egress?: ProviderEgress;
    }
  | {
      kind: 'openai-compat';
      /** Base URL to which /chat/completions is appended — include /v1
       *  where the upstream uses it (api.openai.com/v1, api.groq.com/openai/v1). */
      baseUrl: string;
      apiKey: string;
      model: string;
      egress?: ProviderEgress;
    };

/**
 * NDJSON stream, one event per line. `turn.completed` or `turn.error` is
 * always the final line — a stream that ends without one means the runner
 * died and the gateway must treat the turn as failed, never as completed.
 *
 * While a turn is idle the runner writes a single space between lines as a
 * keepalive (see `streaming/keepalive.ts`), so a reader must tolerate
 * leading whitespace on a line — JSON parsers and trimming line readers do.
 */
export type RunnerEvent =
  | { type: 'turn.started'; taskId: string; protocol: number; runnerVersion: string }
  | { type: 'assistant.delta'; taskId: string; text: string }
  | { type: 'tool.call'; taskId: string; tool: string; params: Record<string, string> }
  | { type: 'tool.result'; taskId: string; tool: string; ok: boolean; summary: string }
  | { type: 'artifact.changed'; taskId: string; path: string; kind: 'created' | 'modified' | 'deleted' }
  | {
      type: 'turn.completed';
      taskId: string;
      /** Terminal honesty, per the taxonomy work: completing with zero
       *  artifacts REQUIRES a reason the gateway can show a human. */
      artifacts: number;
      noChangeReason?: string;
      assistantText: string;
      /** The loop stopped at its iteration or tool budget rather than by
       *  choice. A completed turn with files changed used to hide this,
       *  so a long task looked finished when it had been cut off. The
       *  gateway uses it to continue the turn in a fresh segment. */
      hitLimit?: boolean;
      iterations?: number;
      toolCalls?: number;
      /** Which tool channel the turn used — `native` (the model's own tool
       *  calling) or `text` (Bandit's tool block). See toolChannel.ts. */
      toolChannel?: 'native' | 'text';
      /** Give-up reminders the turn needed before it finished (giveUp.ts).
       *  Absent when none were sent. */
      nudges?: number;
    }
  | {
      /** A change request ended without an edit or a stated blocker, and
       *  the runner sent the model a reminder to make the change. Bounded
       *  by AGENT_RUNNER_MAX_NUDGES; informational for the gateway. */
      type: 'turn.nudged';
      taskId: string;
      nudge: number;
      of: number;
      reason: 'no-change';
    }
  | {
      /** Graph execution: the accepted plan, one event, nodes in spec order. */
      type: 'graph.plan';
      taskId: string;
      nodes: Array<{ id: string; label: string; dependsOn?: string[] }>;
    }
  | {
      /** Graph execution: one node's lifecycle transition. */
      type: 'graph.node';
      taskId: string;
      node: string;
      label?: string;
      status: 'running' | 'done' | 'failed' | 'skipped';
      summary?: string;
    }
  | {
      /** Graph execution, full fidelity: one agent-core graph:* event
       *  (graph:plan, graph:policy, node_start…node_result, graph:done) with
       *  its payload, runId included. Readers fold these with agent-core
       *  reduceGraphEvent; graph.plan / graph.node remain for older readers. */
      type: 'graph.event';
      taskId: string;
      event: string;
      data: Record<string, unknown>;
    }
  | {
      type: 'turn.error';
      taskId: string;
      code: string;
      message: string;
      /** Set on NO_CHANGES_FOR_MUTATION when the budget ran out before any
       *  edit landed — a reason to continue, not to fail. */
      hitLimit?: boolean;
      /** Give-up reminders sent before the turn failed (giveUp.ts). */
      nudges?: number;
    };

export function parseTurnRequest(body: unknown): TurnRequest {
  const b = body as Partial<TurnRequest>;
  if (b?.protocol !== PROTOCOL_VERSION) {
    throw new ContractError(
      'PROTOCOL_MISMATCH',
      `runner speaks protocol ${PROTOCOL_VERSION}, request said ${String(b?.protocol)}`,
    );
  }
  if (!b.taskId || typeof b.taskId !== 'string') throw new ContractError('BAD_REQUEST', 'taskId required');
  if (!b.workspacePath || typeof b.workspacePath !== 'string')
    throw new ContractError('BAD_REQUEST', 'workspacePath required');
  if (!b.prompt || typeof b.prompt !== 'string') throw new ContractError('BAD_REQUEST', 'prompt required');
  if (!b.provider || typeof b.provider !== 'object')
    throw new ContractError('BAD_REQUEST', 'provider required');
  return b as TurnRequest;
}

export class ContractError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
