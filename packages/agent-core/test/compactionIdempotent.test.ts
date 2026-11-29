/**
 * Compaction never summarizes its own placeholders, and the goal anchor can
 * be limited to iterations where compaction ran (2026-11-28 session on a
 * 1M-token model: nested "[earlier run, 1 lines elided — summary: [earlier
 * run, …" placeholders, a compaction that "compacted" 168 messages and freed
 * nothing, and 47 periodic anchors in 27 turns).
 */
import { describe, expect, it } from 'vitest';
import { compactToolMessages } from '../src/tools/compactMessages';
import { applyGoalAnchorIfNeeded } from '../src/tools/loop/goalAnchor';
import { ToolRegistry } from '../src/tools/tool-registry';
import type { ToolLoopMessage } from '../src/tools/tool-types';
import { buildEmitRecorder } from './_helpers';

const result = (i: number, chars = 8000): ToolLoopMessage => ({
  role: 'user',
  content: `<tool_result name="read_file">\nfile${i}.ts\n${'x'.repeat(chars)}\n</tool_result>`
});
const call = (i: number): ToolLoopMessage => ({
  role: 'assistant',
  content: `<tool_call>{"name":"read_file","params":{"path":"file${i}.ts"}}</tool_call>`
});
const reads = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, k) => [call(from + k), result(from + k)]).flat();

describe('compaction is idempotent', () => {
  it('a later pass elides the new results and leaves the old placeholders as they are', () => {
    const first = compactToolMessages([{ role: 'user', content: 'go' }, ...reads(0, 10)], { tokenBudget: 10_000 });
    expect(first.messagesCompacted).toBeGreaterThan(0);
    const placeholders = first.compacted.filter((m) => m.content.includes('[earlier run, ')).map((m) => m.content);

    const second = compactToolMessages([...first.compacted, ...reads(10, 16)], { tokenBudget: 10_000 });
    expect(second.messagesCompacted).toBeGreaterThan(0);
    for (const m of second.compacted) {expect(m.content).not.toMatch(/summary: \[earlier run/);}
    for (const p of placeholders) {expect(second.compacted.map((m) => m.content)).toContain(p);}
    // Only new results were counted.
    expect(second.messagesCompacted).toBeLessThanOrEqual(6);
  });

  it('nothing left to elide: nothing counted, nothing rewritten', () => {
    const allPlaceholders: ToolLoopMessage[] = [{ role: 'user', content: 'go' }];
    for (let i = 0; i < 400; i++) {
      allPlaceholders.push(call(i), {
        role: 'user',
        content: `<tool_result name="read_file">[earlier run, 40 lines elided — summary: file${i}.ts]</tool_result>`
      });
    }
    const report = compactToolMessages(allPlaceholders, { tokenBudget: 1_000_000, targetTokens: 1 });
    expect(report.messagesCompacted).toBe(0);
  });
});

describe("goal anchor policy 'after-compaction'", () => {
  const base = (over: Partial<Parameters<typeof applyGoalAnchorIfNeeded>[0]>) => {
    const { emit, events } = buildEmitRecorder();
    const messages: ToolLoopMessage[] = [{ role: 'user', content: 'x'.repeat(6000) }];
    const res = applyGoalAnchorIfNeeded({
      originalGoal: 'ship it',
      priorUserPromptCount: 0,
      hitLimit: false,
      iteration: 6,
      lastGoalAnchorIteration: -1,
      aggressiveCompactionThisIteration: false,
      messages,
      registry: new ToolRegistry(),
      emit,
      ...over
    });
    return { res, events, messages };
  };

  it('periodic (default) fires on an eligible iteration without compaction', () => {
    expect(base({}).res.anchored).toBe(true);
  });

  it('after-compaction does not fire without compaction', () => {
    const { res, messages } = base({ policy: 'after-compaction' });
    expect(res.anchored).toBe(false);
    expect(messages).toHaveLength(1);
  });

  it('after-compaction fires on any compaction, inside the refire gap too', () => {
    expect(base({ policy: 'after-compaction', compactedThisIteration: true, lastGoalAnchorIteration: 5 }).res.anchored).toBe(true);
    expect(base({ policy: 'after-compaction', aggressiveCompactionThisIteration: true }).res.anchored).toBe(true);
  });
});
