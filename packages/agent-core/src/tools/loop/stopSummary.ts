/**
 * The answer a turn ends on after the progress blocker stops it ("tool
 * actions kept repeating"). The loop first asks the model once, with tools
 * closed, to report the state of the work; this module decides whether that
 * reply is usable and, when it is not (the call failed, came back empty, was
 * only another tool call, or repeated an earlier reply), builds the summary
 * from the turn's own tool log instead. Either way the user gets what was
 * done, what was being attempted when the turn repeated, and what is left,
 * never just the harness's stop note.
 */
import type { ToolLoopMessage } from '../tool-types';
import { stripToolCallMarkup, stripToAnswerContent } from '../tool-use-parser';
import { openPlanItems, type PlanItem } from './planCloseout';

/** One executed (or refused) tool call this turn. */
export interface StopLogEntry {
  /** describeToolCall label: name plus a short, redacted target. */
  label: string;
  name: string;
  ok: boolean;
  /** The call was refused as a repeat of an earlier identical call. */
  repeated?: boolean;
}

const MAX_LISTED = 8;

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Whether the model's closing reply can stand as the turn's answer. A reply
 * that is empty once tool-call markup and reasoning are removed is not, and
 * neither is one that repeats an earlier assistant reply in this turn: the
 * model that kept repeating its action is repeating its narration too.
 */
export function isUsableStopReport(report: string, messages: readonly ToolLoopMessage[]): boolean {
  const visible = stripToolCallMarkup(stripToAnswerContent(report)).trim();
  if (visible.length < 20) {return false;}
  const mine = normalise(visible);
  for (const message of messages.slice(-24)) {
    if (message.role !== 'assistant') {continue;}
    const earlier = normalise(stripToolCallMarkup(stripToAnswerContent(message.content ?? '')));
    if (!earlier) {continue;}
    if (earlier === mine) {return false;}
    // The same narration with a word or two changed: most of the reply is
    // contained in an earlier one.
    if (mine.length >= 40 && earlier.length >= 40 && (earlier.includes(mine) || mine.includes(earlier))
      && Math.min(earlier.length, mine.length) / Math.max(earlier.length, mine.length) > 0.8) {
      return false;
    }
  }
  return true;
}

function listLabels(entries: readonly StopLogEntry[]): string {
  const unique = [...new Set(entries.map((entry) => entry.label))];
  const shown = unique.slice(0, MAX_LISTED).join(', ');
  return unique.length > MAX_LISTED ? `${shown}, and ${unique.length - MAX_LISTED} more` : shown;
}

export interface StopSummaryInput {
  goal?: string;
  log: readonly StopLogEntry[];
  /** Labels of the calls the blocker refused or flagged as repeats. */
  repeatedCalls: readonly string[];
  /** The calls of the last tool step before the stop. */
  lastCalls: readonly string[];
  plan?: readonly PlanItem[] | null;
}

/**
 * A summary of the turn built without the model: the request, the calls that
 * succeeded and failed, the action that kept repeating, and what is left
 * (open plan items, else the request itself).
 */
export function buildDeterministicStopSummary(input: StopSummaryInput): string {
  const succeeded = input.log.filter((entry) => entry.ok && !entry.repeated);
  const failed = input.log.filter((entry) => !entry.ok && !entry.repeated);
  const lines: string[] = ['Summary of this turn (written by Bandit from the tool log; the model did not give a usable closing report):'];
  const goal = input.goal?.replace(/\s+/g, ' ').trim();
  if (goal) {lines.push(`- Request: ${goal.length > 200 ? `${goal.slice(0, 197)}…` : goal}`);}
  lines.push(succeeded.length > 0
    ? `- Done: ${succeeded.length} tool call${succeeded.length === 1 ? '' : 's'} succeeded: ${listLabels(succeeded)}.`
    : '- Done: no tool call succeeded this turn.');
  if (failed.length > 0) {
    lines.push(`- Failed or refused: ${listLabels(failed)}.`);
  }
  const attempting = input.repeatedCalls.length > 0 ? input.repeatedCalls : input.lastCalls;
  if (attempting.length > 0) {
    lines.push(`- Being attempted when it stopped (kept repeating with nothing changing): ${[...new Set(attempting)].slice(0, MAX_LISTED).join(', ')}.`);
  }
  const open = input.plan ? openPlanItems([...input.plan]) : [];
  if (open.length > 0) {
    const shown = open.slice(0, MAX_LISTED).map((item) => `  - ${item.content}${item.status === 'in_progress' ? ' (in progress)' : ''}`);
    if (open.length > MAX_LISTED) {shown.push(`  - …and ${open.length - MAX_LISTED} more`);}
    lines.push(`- Left: ${open.length} open plan item${open.length === 1 ? '' : 's'}:`, ...shown);
  } else {
    lines.push('- Left: the request is not confirmed complete; nothing above was verified unless a tool result shows it.');
  }
  return lines.join('\n');
}
