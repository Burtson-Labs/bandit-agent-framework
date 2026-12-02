import type { ToolLoopMessage } from '@burtson-labs/agent-core';

/**
 * Put attachments on their original user message before the first request.
 * The loop retains this message in history, so screenshots are still visible
 * after a tool call or on a later turn. A top-level first-call-only attachment
 * disappears from both the model context and the gateway's vision routing.
 */
export function attachTurnImages(messages: ToolLoopMessage[], images?: string[]): void {
  if (!images?.length) {return;}
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'user') {continue;}
    message.images = [...new Set([...(message.images ?? []), ...images])];
    return;
  }
}
