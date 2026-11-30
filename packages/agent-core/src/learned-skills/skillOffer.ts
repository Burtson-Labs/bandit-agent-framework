/**
 * "Save this as a skill?" — when a host should offer it.
 *
 * The contract: offer after an agent run that SUCCEEDED with at least
 * `offerAfterSteps` tool steps (the gateway's status says how many; 4 by
 * default). Never save automatically: the tracker only emits an event, and
 * the host decides whether to print a hint, show a button, or stay quiet.
 *
 * Feed it the tool loop's events (`observe(type, payload)`, the same
 * `emitEvent` stream ToolUseLoop produces) and call `finish()` when the run
 * ends. Skills tools themselves, todo bookkeeping and asking the user are
 * not counted: following a saved skill is not new work worth saving again.
 */

import { DEFAULT_OFFER_AFTER_STEPS } from './types';

export interface SkillOfferEvent {
  type: 'skill_offer';
  /** Tool steps that counted. */
  steps: number;
  /** Distinct tools used, in first-use order. */
  tools: string[];
  /** Tool steps that returned an error. */
  failedSteps: number;
  durationMs: number;
  /** The `skills_use` ids the run followed, if any (a host may offer "refine" instead). */
  usedSkills: string[];
}

export interface SkillOfferRunOutcome {
  /** The loop ended with a final answer (not cancelled, not at the iteration cap). */
  succeeded: boolean;
  cancelled?: boolean;
  hitLimit?: boolean;
}

export interface SkillOfferTrackerOptions {
  offerAfterSteps?: number;
  /** Off when skills are not enabled: finish() always returns null. */
  enabled?: boolean;
  now?: () => number;
}

/** Tool names that never count as steps. */
export const SKILL_OFFER_IGNORED_TOOLS: ReadonlySet<string> = new Set([
  'skills_search',
  'skills_use',
  'skills_suggest_update',
  'todo_write',
  'todo_read',
  'ask_user',
  'load_tools',
]);

export type SkillOfferListener = (event: SkillOfferEvent) => void;

export interface SkillOfferTracker {
  /** Pass every tool-loop event through. */
  observe(type: string, payload?: unknown): void;
  /** Record a tool result directly (hosts without the event stream). */
  recordStep(name: string, ok: boolean): void;
  /** The run ended: returns (and emits) the offer when it qualifies, else null. */
  finish(outcome: SkillOfferRunOutcome): SkillOfferEvent | null;
  /** Start counting a new run. */
  reset(): void;
  onOffer(listener: SkillOfferListener): () => void;
  readonly steps: number;
  setOfferAfterSteps(n: number | undefined): void;
  setEnabled(enabled: boolean): void;
}

export function createSkillOfferTracker(opts: SkillOfferTrackerOptions = {}): SkillOfferTracker {
  const now = opts.now ?? Date.now;
  let threshold = Math.max(1, opts.offerAfterSteps ?? DEFAULT_OFFER_AFTER_STEPS);
  let enabled = opts.enabled ?? true;
  let steps = 0;
  let failed = 0;
  let tools: string[] = [];
  let usedSkills: string[] = [];
  let startedAt = now();
  const listeners = new Set<SkillOfferListener>();

  const record = (name: string, ok: boolean) => {
    if (!name) {return;}
    if (SKILL_OFFER_IGNORED_TOOLS.has(name)) {return;}
    steps++;
    if (!ok) {failed++;}
    if (!tools.includes(name)) {tools.push(name);}
  };

  return {
    observe(type, payload) {
      const p = (payload ?? {}) as { name?: unknown; isError?: unknown; params?: unknown; args?: unknown };
      if (type === 'tool_loop:tool_result') {
        record(typeof p.name === 'string' ? p.name : '', p.isError !== true);
      } else if (type === 'tool_loop:tool_execute' && p.name === 'skills_use') {
        const args = (p.params ?? p.args ?? {}) as { id?: unknown; name?: unknown };
        const ref = typeof args.id === 'string' ? args.id : typeof args.name === 'string' ? args.name : '';
        if (ref && !usedSkills.includes(ref)) {usedSkills.push(ref);}
      }
    },
    recordStep: record,
    finish(outcome) {
      const ok = outcome.succeeded && !outcome.cancelled && !outcome.hitLimit;
      // A run where most steps failed is not a procedure worth keeping.
      if (!enabled || !ok || steps < threshold || failed * 2 > steps) {return null;}
      const event: SkillOfferEvent = {
        type: 'skill_offer',
        steps,
        tools: [...tools],
        failedSteps: failed,
        durationMs: Math.max(0, now() - startedAt),
        usedSkills: [...usedSkills],
      };
      for (const l of listeners) {
        try {
          l(event);
        } catch {
          // a listener must not break the host's run
        }
      }
      return event;
    },
    reset() {
      steps = 0;
      failed = 0;
      tools = [];
      usedSkills = [];
      startedAt = now();
    },
    onOffer(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get steps() {
      return steps;
    },
    setOfferAfterSteps(n) {
      threshold = Math.max(1, n ?? DEFAULT_OFFER_AFTER_STEPS);
    },
    setEnabled(v) {
      enabled = v;
    },
  };
}
