/**
 * Message-history compaction for the tool-use loop.
 *
 * Why this exists:
 *   The loop appends every tool result as a `user` message carrying
 *   the raw output (read_file content, search_code hits, command
 *   stdout). After ~6 iterations on a medium-sized codebase the
 *   cumulative tool output is ~12-18k tokens — enough to push past
 *   the Ollama num_ctx ceiling on small/medium models, which causes
 *   silent front-truncation of the system prompt (the exact failure
 *   mode that made `bandit-core:12b-it-qat` appear to "refuse" C#
 *   edits until num_ctx was properly configured).
 *
 * Strategy (deterministic, no extra LLM calls):
 *   1. Count tokens with a cheap char/4 heuristic.
 *   2. If the total fits a configurable budget, return as-is.
 *   3. Otherwise, walk the message list from oldest to newest and
 *      replace the *body* of earlier tool-result messages with a
 *      one-line placeholder ("[read_file api/foo.cs — 412 lines, see
 *      earlier]"). We always keep the system prompt, the initial user
 *      prompt, the last N tool results in full, and any assistant
 *      message that contains a tool call (the model needs to see its
 *      own prior reasoning).
 *
 * The compacted messages retain the same `role` / `content` shape so
 * the loop doesn't need to change — it just passes them through chat.
 */

import type { ToolLoopMessage } from './tool-types';

export interface CompactionOptions {
  /** Target token budget. Defaults to 12000 (safe for 16k num_ctx). */
  tokenBudget?: number;
  /**
   * Where to compact down to once the budget is exceeded. Defaults to the
   * budget itself. Below the budget leaves headroom: compacting only to
   * just under it meant the next tool result crossed it again, so
   * compaction fired almost every iteration, and each time it rewrote an
   * earlier message. A provider's prompt cache keys on the unchanged
   * prefix, so every such rewrite re-billed the rest of the conversation
   * at the uncached rate. Clamped to the budget.
   */
  targetTokens?: number;
  /** Always keep the last N tool-result messages in full. Default 2. */
  keepRecentToolResults?: number;
  /** Character-to-token ratio for heuristic counting. Default 4. */
  charsPerToken?: number;
}

export interface CompactionReport {
  compacted: ToolLoopMessage[];
  /** Pre-compaction estimated token count. */
  beforeTokens: number;
  /** Post-compaction estimated token count. */
  afterTokens: number;
  /** How many messages were collapsed to placeholders. */
  messagesCompacted: number;
}

const DEFAULT_BUDGET = 12000;
// Bumped 2 → 4 (2026-05-06): keepRecent = 2 over-collapsed traces where
// the most recent two tool results were tiny (e.g. `check_task` returns
// 78 chars each). Trace 23-34Z went 30k → 3.5k tokens at iter 7 because
// the last two surviving in-full results were small `check_task` polls,
// and every substantive read got replaced with a 1-line placeholder.
// 4 keeps enough recent reads in full to give the model real working
// material on the next iteration without ballooning back over budget.
const DEFAULT_KEEP_RECENT = 4;
const DEFAULT_CPT = 4;

const TOOL_RESULT_PREFIX = '<tool_result name="';
const MISSING_IMAGE_CONTEXT = '[Earlier image attachments were removed during context compaction. They are no longer available; ask for the images again if needed.]';

/** Heuristic token count — good enough for budget checks. */
function estimateTokens(content: string, cpt: number): number {
  return Math.ceil(content.length / cpt);
}

function isToolResultMessage(msg: ToolLoopMessage): boolean {
  return msg.role === 'user' && msg.content.startsWith(TOOL_RESULT_PREFIX);
}

/**
 * A result an earlier pass already replaced with its placeholder. Summarizing
 * it again wrapped the placeholder in another one ("[earlier run, 1 lines
 * elided — summary: [earlier run, 1 lines elided — summary: …") on every pass,
 * counted it as compacted and freed nothing (2026-11-28: the last of four
 * compactions "compacted" 168 messages, 100,042 -> 95,150 tokens). Every
 * placeholder is made from the original result once and then left alone.
 */
function isElidedToolResult(content: string): boolean {
  const bodyStart = content.indexOf('>');
  return bodyStart >= 0 && content.slice(bodyStart + 1).startsWith('[earlier run, ');
}

/**
 * Extract the tool name + first interesting line from a tool_result
 * envelope so the placeholder carries enough signal for the model to
 * know what it already saw.
 */
function summarizeToolResult(content: string): string {
  const nameMatch = content.match(/<tool_result name="([^"]+)"/);
  const toolName = nameMatch?.[1] ?? 'tool';
  // First non-tag line of the body.
  const bodyStart = content.indexOf('>');
  const body = bodyStart >= 0 ? content.slice(bodyStart + 1) : content;
  const firstLine = body.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
  const shortFirst = firstLine.length > 80 ? firstLine.slice(0, 77) + '…' : firstLine;
  const lineCount = body.split('\n').filter((l) => l.length > 0).length;
  return `<tool_result name="${toolName}">[earlier run, ${lineCount} lines elided — summary: ${shortFirst}]</tool_result>`;
}

/** An assistant turn carrying a tool call whose arguments are worth eliding. */
const LARGE_TOOL_CALL_CHARS = 2000;

function isLargeToolCallMessage(msg: ToolLoopMessage): boolean {
  return (
    msg.role === 'assistant' &&
    msg.content.length > LARGE_TOOL_CALL_CHARS &&
    msg.content.includes('<tool_call>')
  );
}

/**
 * The assistant's words before its first call, then one line per call with
 * the tool and the path it touched. Plain text, no `<tool_call>` tags: a
 * placeholder must never parse, or be copied, as a call with its content
 * missing.
 */
function summarizeToolCall(content: string): string {
  const first = content.indexOf('<tool_call>');
  const prose = content.slice(0, first).trim();
  const lead = prose.length > 300 ? prose.slice(0, 297) + '…' : prose;
  const calls = content.slice(first).split('<tool_call>').slice(1);
  const lines = calls.map((call) => {
    const name = /"name"\s*:\s*"([^"]+)"/.exec(call)?.[1] ?? 'tool';
    const path = /"(?:path|file|filePath)"\s*:\s*"([^"]+)"/.exec(call)?.[1];
    const lineCount = call.split('\\n').length;
    const where = path ? `; read ${path} for its current content` : '';
    return `[earlier call: ${name}${path ? ` ${path}` : ''} — its ${lineCount}-line arguments are elided from history${where}]`;
  });
  return [lead, ...lines].filter(Boolean).join('\n');
}

/**
 * Main entry point. Returns compacted messages plus a report of what
 * changed. Callers can log the report so agents/CLIs can surface
 * "compacted history — N msgs, saved X tokens" as a status line.
 */
export function compactToolMessages(
  messages: ToolLoopMessage[],
  options: CompactionOptions = {}
): CompactionReport {
  const budget = options.tokenBudget ?? DEFAULT_BUDGET;
  const keepRecent = options.keepRecentToolResults ?? DEFAULT_KEEP_RECENT;
  const cpt = options.charsPerToken ?? DEFAULT_CPT;
  const target =
    options.targetTokens !== undefined && Number.isFinite(options.targetTokens) && options.targetTokens > 0
      ? Math.min(options.targetTokens, budget)
      : budget;

  const beforeTokens = messages.reduce((acc, m) => acc + estimateTokens(m.content, cpt), 0);
  if (beforeTokens <= budget) {
    return {
      compacted: messages,
      beforeTokens,
      afterTokens: beforeTokens,
      messagesCompacted: 0
    };
  }

  // Index tool-result messages so we can decide which to summarize.
  const toolResultIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (isToolResultMessage(messages[i]) && !isElidedToolResult(messages[i].content)) {toolResultIndices.push(i);}
  }

  // Greedy compaction (2026-05-06): summarize OLDEST tool results first
  // and stop the moment we drop under budget. Previously we summarized
  // every tool result except the last `keepRecent` in one pass —
  // regardless of whether fewer summarizations would already fit. The
  // self-eval trace went 30k → 3.5k tokens at iter 7 because of that,
  // even though dropping the single oldest huge read would have been
  // enough to clear budget. Greedy keeps as much real context in front
  // of the model as possible.
  //
  // Floor: never summarize the most recent `keepRecent` tool results
  // even if we're still over budget after exhausting the older ones —
  // those go to the message-drop branch below instead.
  const minKeepInFull = Math.min(toolResultIndices.length, keepRecent);
  const summarizableIndices = toolResultIndices.slice(0, toolResultIndices.length - minKeepInFull);
  const summarized = new Set<number>();
  let estimatedAfter = beforeTokens;
  for (const idx of summarizableIndices) {
    if (estimatedAfter <= target) {break;}
    const original = messages[idx].content;
    const summary = summarizeToolResult(original);
    estimatedAfter -= estimateTokens(original, cpt);
    estimatedAfter += estimateTokens(summary, cpt);
    summarized.add(idx);
  }

  // With a target set, old tool calls with large arguments go next: a
  // write_file carries the whole file, and in a long building session those
  // calls outweigh the results (2026-11-14: 48 write_file calls averaging
  // ~900 tokens, results trimmed to ~160). Results alone could not get under
  // the target, so compaction re-fired on nearly every call. The file is on
  // disk; the call's name and path are kept. Not done without a target, so
  // hosts that did not opt in see no change.
  const shortenedCalls = new Map<number, string>();
  if (estimatedAfter > target && target < budget) {
    const callIndices: number[] = [];
    for (let i = 0; i < messages.length; i++) {
      if (isLargeToolCallMessage(messages[i])) {callIndices.push(i);}
    }
    const keepCalls = Math.min(callIndices.length, keepRecent);
    for (const idx of callIndices.slice(0, callIndices.length - keepCalls)) {
      if (estimatedAfter <= target) {break;}
      const original = messages[idx].content;
      const summary = summarizeToolCall(original);
      estimatedAfter -= estimateTokens(original, cpt);
      estimatedAfter += estimateTokens(summary, cpt);
      shortenedCalls.set(idx, summary);
    }
  }

  const out: ToolLoopMessage[] = [];
  let messagesCompacted = 0;
  for (let i = 0; i < messages.length; i++) {
    const shortened = shortenedCalls.get(i);
    if (summarized.has(i)) {
      out.push({ ...messages[i], content: summarizeToolResult(messages[i].content) });
      messagesCompacted++;
    } else if (shortened !== undefined) {
      out.push({ ...messages[i], content: shortened });
      messagesCompacted++;
    } else {
      out.push(messages[i]);
    }
  }

  let afterTokens = out.reduce((acc, m) => acc + estimateTokens(m.content, cpt), 0);

  // Still over budget after compacting tool results? Drop the oldest
  // non-system, non-first-user messages until we fit. This is the
  // "last resort" branch — well within budget in normal usage.
  // Only to fit the budget, never to make headroom: this drops whole
  // messages, which the target is not worth.
  if (afterTokens > budget) {
    const firstUserIndex = out.findIndex((m) => m.role === 'user');
    let hasMissingImageContext = out.some((m) => m.content === MISSING_IMAGE_CONTEXT);
    // Walk forward from iteration after the first user, drop messages
    // until budget fits or we hit the last two (needed for model state).
    let i = firstUserIndex + 1;
    while (afterTokens > budget && i < out.length - 2) {
      if (out[i].role === 'system' || out[i].content === MISSING_IMAGE_CONTEXT) {
        i++;
        continue;
      }
      const droppedTokens = estimateTokens(out[i].content, cpt);
      if (out[i].images?.length && !hasMissingImageContext) {
        // Keep one explicit marker, never raw image bytes, when the last
        // resort must discard visual context. It survives later passes.
        out.splice(i, 1, { role: 'user', content: MISSING_IMAGE_CONTEXT });
        afterTokens += estimateTokens(MISSING_IMAGE_CONTEXT, cpt);
        hasMissingImageContext = true;
        i++;
      } else {
        out.splice(i, 1);
      }
      afterTokens -= droppedTokens;
      messagesCompacted++;
      // Don't advance i — splice shifted subsequent messages left.
    }
  }

  return {
    compacted: out,
    beforeTokens,
    afterTokens,
    messagesCompacted
  };
}
