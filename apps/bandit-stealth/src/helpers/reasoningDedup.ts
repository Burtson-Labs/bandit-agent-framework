import { findBanditFences, replaceBanditFences } from '@burtson-labs/agent-core';

// bandit-reasoning fences: three or four backticks, CommonMark closing, so a
// ``` inside the reasoning does not end the block early.
const REASONING = ['bandit-reasoning'];

function reasoningFingerprint(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

function normalizeSpacing(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

export function dedupeBanditReasoningFences(text: string): string {
  const seen = new Set<string>();
  const cleaned = replaceBanditFences(text, REASONING, (fence, full) => {
    if (!fence.closed) {return full;}
    const key = reasoningFingerprint(fence.body);
    if (!key) {return full;}
    if (seen.has(key)) {return '';}
    seen.add(key);
    return full;
  });
  return normalizeSpacing(cleaned);
}

export function stripReasoningAlreadyInTranscript(finalResponse: string, transcript: string): string {
  const seen = new Set<string>();
  for (const fence of findBanditFences(transcript, REASONING)) {
    if (!fence.closed) {continue;}
    const key = reasoningFingerprint(fence.body);
    if (key) {seen.add(key);}
  }
  if (seen.size === 0) {return finalResponse;}

  const cleaned = replaceBanditFences(finalResponse, REASONING, (fence, full) => {
    if (!fence.closed) {return full;}
    const key = reasoningFingerprint(fence.body);
    return key && seen.has(key) ? '' : full;
  });
  return normalizeSpacing(cleaned);
}
