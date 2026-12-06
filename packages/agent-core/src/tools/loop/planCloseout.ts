/**
 * Plan close-out at turn end.
 *
 * The model keeps its plan with `todo_write`, and every host renders the
 * last call as a live checklist. Models finish the work and write the
 * summary without a final `todo_write`, so the checklist is left reading
 * "1/4 done" with a step still marked in progress under an answer that
 * says everything is finished. Observed in the Stealth IDE (0.2.165,
 * 2026-12-06): plan set up, step 1 ticked, then write_file, write_file,
 * apply_edit and a typecheck, then the summary — no plan update. The
 * mid-turn stale-plan nudges did not fire: one only runs for models
 * without native tool calling, the CLI's waits for six tool calls, and
 * this turn had four.
 *
 * The loop now checks the plan when the model is about to end the turn.
 * If items are still open it asks once for a plan update. The harness
 * never marks anything done on the model's behalf: only the model knows
 * which steps it finished. If the model ignores the request, hosts show
 * the plan as stopped rather than in progress.
 *
 * Hosts return an empty list from `getPlanItems` to skip the check, e.g.
 * in a plan-only mode where an all-pending plan is the expected ending.
 */
import { AUTOMATED_NUDGE_PREFIX } from '../tool-use-parser';

export interface PlanItem {
  content: string;
  status: string;
}

/** Statuses that close an item. Anything else (pending, in_progress,
 * unknown) counts as open. */
const CLOSED_STATUSES = new Set([
  'completed', 'complete', 'done', 'finished',
  'failed', 'error', 'blocked',
  'cancelled', 'canceled', 'skipped', 'removed'
]);

/**
 * Parse a `todo_write` `items` param: a JSON string or an array, entries
 * either strings or objects with content/title/text and status/state.
 * Returns null when the param is not a plan at all, so the caller keeps
 * the previous plan instead of clearing it.
 */
export function parsePlanItems(raw: unknown): PlanItem[] | null {
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(arr)) {return null;}
  const items: PlanItem[] = [];
  for (const entry of arr) {
    let value: unknown = entry;
    // Some providers stringify each nested object on the way in
    // ('{"content":"x","status":"done"}'); read those as objects, as
    // host-kit's TodoStore does, or they would count as open forever.
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          value = JSON.parse(trimmed);
        } catch {
          /* plain text item */
        }
      }
    }
    if (typeof value === 'string') {
      if (value.trim()) {items.push({ content: value.trim(), status: 'pending' });}
      continue;
    }
    if (value && typeof value === 'object') {
      const o = value as Record<string, unknown>;
      const content = String(o.content ?? o.title ?? o.text ?? o.task ?? '').trim();
      if (!content) {continue;}
      items.push({ content, status: String(o.status ?? o.state ?? 'pending').trim().toLowerCase() });
    }
  }
  return items;
}

export function isOpenPlanItem(item: PlanItem): boolean {
  return !CLOSED_STATUSES.has(item.status.replace(/-/g, '_'));
}

export function openPlanItems(items: readonly PlanItem[]): PlanItem[] {
  return items.filter(isOpenPlanItem);
}

/**
 * The one-shot request sent when the model ends a turn with plan items
 * still open. It lists the open items so the model does not have to
 * reconstruct them, forbids ticking unfinished work, and asks for a short
 * reply afterwards because the summary has already been shown.
 */
export function buildPlanCloseoutNudge(items: readonly PlanItem[]): string {
  const open = openPlanItems(items);
  const done = items.length - open.length;
  const list = open
    .slice(0, 8)
    .map((t) => `- ${t.content.replace(/\s+/g, ' ').slice(0, 160)} (${t.status || 'pending'})`)
    .join('\n');
  const more = open.length > 8 ? `\n- …and ${open.length - 8} more` : '';
  return (
    AUTOMATED_NUDGE_PREFIX +
    `You are ending the turn, but your plan still shows ${done}/${items.length} done. Open items:\n${list}${more}\n\n` +
    'Call `todo_write` once now with the full list and each item\'s true status. Mark an item `completed` only if you actually finished it; ' +
    'leave unfinished items `pending` (or `failed` if you could not do them). Do not reword or reorder items. ' +
    'If an open item is part of what the user asked for in this turn and you can finish it now, do it first, then update the plan; otherwise just record its status. ' +
    'Your summary has already been shown to the user — after the plan update, do not repeat it; reply with one short line at most.'
  );
}
