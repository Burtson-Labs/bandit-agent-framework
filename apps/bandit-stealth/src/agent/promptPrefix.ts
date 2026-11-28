/**
 * Keep the prompt prefix byte-stable from one user turn to the next.
 *
 * A local model (Ollama) only reprocesses the part of the prompt that changed
 * since its last request, and cloud providers bill a repeated prefix at the
 * cached rate. The tool schemas and the system prompt come first in the
 * rendered prompt, so anything in them that changes between two user turns
 * makes the server reprocess the whole conversation before the first token.
 *
 * Three things changed per user turn in the extension:
 *
 * - The auto-context block (open editor + git-modified files) sat inside the
 *   system prompt. It now rides in a context message just before the new
 *   prompt (see `turnContextMessage`).
 * - Skills (their tools and instructions) and the skill-authoring guide were
 *   chosen from the current prompt only. They now trigger on every user prompt
 *   of the conversation (`activationText`), so once active they stay active
 *   and the prefix only grows.
 * - On-mention MCP servers, likewise.
 *
 * Same shape as the gateway's PromptCacheLayout and the CLI's promptPrefix.
 */
import type { ToolLoopMessage } from '@burtson-labs/agent-core';

export const CONTEXT_OPEN = '[Context for this message]';
export const CONTEXT_CLOSE = '[End of context]';

interface EntryLike {
  role: string;
  content?: unknown;
}

/** The user's own prompts in a conversation (string content, non-empty). */
export function userPrompts(conversation: readonly EntryLike[]): string[] {
  return conversation
    .filter((e) => e.role === 'user' && typeof e.content === 'string')
    .map((e) => (e.content as string).trim())
    .filter((c) => c.length > 0 && !c.startsWith(CONTEXT_OPEN));
}

/**
 * Text that decides which skills, the skill guide and on-mention MCP servers
 * are active this turn: every user prompt so far plus this one (deduplicated
 * when the conversation already ends with it). A trigger that fired once keeps
 * firing, so the tools and system prompt never flip back.
 */
export function activationText(conversation: readonly EntryLike[], goal: string): string {
  const prompts = userPrompts(conversation);
  const g = goal.trim();
  if (g && prompts[prompts.length - 1] !== g) {prompts.push(g);}
  return prompts.join('\n\n');
}

/**
 * Per-turn text as a user message that goes just before the new prompt, or
 * undefined when there is none. A message of its own (not prepended to the
 * prompt) keeps the prompt the last user message, which agent-core reads as
 * the turn's goal. It is not saved in the conversation: the next turn's
 * history is rebuilt from the chat entries, so the prefix up to this turn's
 * prompt is unchanged and old context never piles up in later requests.
 */
export function turnContextMessage(parts: ReadonlyArray<string | undefined>): ToolLoopMessage | undefined {
  const body = parts.map((p) => (p ?? '').trim()).filter(Boolean);
  if (body.length === 0) {return undefined;}
  return { role: 'user', content: `${CONTEXT_OPEN}\n${body.join('\n\n')}\n${CONTEXT_CLOSE}` };
}

/**
 * The loop's seed: the history, then the turn's context message (if any),
 * then the prompt as the last user message.
 */
export function seedWithTurnContext(
  history: readonly ToolLoopMessage[],
  goal: string,
  context: ToolLoopMessage | undefined
): ToolLoopMessage[] {
  const seeded = [...history];
  if (seeded.length > 0 && seeded[seeded.length - 1].role === 'user' && seeded[seeded.length - 1].content === goal) {
    seeded.pop();
  }
  if (context) {seeded.push(context);}
  seeded.push({ role: 'user', content: goal });
  return seeded;
}
