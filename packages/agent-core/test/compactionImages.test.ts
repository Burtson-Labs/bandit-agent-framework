import { describe, expect, it } from 'vitest';
import { compactToolMessages } from '../src/tools/compactMessages';
import type { ToolLoopMessage } from '../src/tools/tool-types';

const image = 'data:image/png;base64,c3ludGhldGlj';

describe('visual history during real message compaction', () => {
  it('keeps screenshots on summarized tool results', () => {
    const screenshot: ToolLoopMessage = {
      role: 'user',
      content: `<tool_result name="browser_screenshot">Page description\n${'x'.repeat(8000)}</tool_result>`,
      images: [image]
    };
    const original = [{ role: 'user' as const, content: 'Inspect this page' }, screenshot,
      { role: 'assistant' as const, content: 'Checking the page' },
      { role: 'user' as const, content: 'What is the button color?' }];
    const report = compactToolMessages(original, { tokenBudget: 400, keepRecentToolResults: 0 });
    expect(report.messagesCompacted).toBe(1);
    expect(report.compacted[1].content).toContain('[earlier run,');
    expect(report.compacted[1].images).toEqual([image]);
    expect(screenshot.content).toContain('x'.repeat(8000));
  });

  it('preserves metadata on shortened assistant calls too', () => {
    const report = compactToolMessages([
      { role: 'user', content: 'Make the page' },
      { role: 'assistant', content: `<tool_call>{"name":"write_file","params":{"path":"page.html","content":"${'x'.repeat(8000)}"}}</tool_call>`, images: [image] },
      { role: 'user', content: 'Continue' }
    ], { tokenBudget: 500, targetTokens: 300, keepRecentToolResults: 0 });
    expect(report.compacted[1].content).toContain('[earlier call: write_file');
    expect(report.compacted[1].images).toEqual([image]);
  });

  it('marks removed images once across later passes and preserves shifted system messages', () => {
    const messages: ToolLoopMessage[] = [
      { role: 'user', content: 'Inspect the screenshots' },
      { role: 'user', content: 'x'.repeat(4000), images: [image] },
      { role: 'user', content: 'y'.repeat(4000), images: [image] },
      { role: 'system', content: 'Keep this policy' },
      { role: 'assistant', content: 'Summary' },
      { role: 'user', content: 'Continue' }
    ];
    const first = compactToolMessages(messages, { tokenBudget: 150 });
    expect(first.compacted.some((m) => m.images?.length)).toBe(false);
    expect(first.compacted.filter((m) => m.content.includes('no longer available'))).toHaveLength(1);
    expect(first.compacted).toContainEqual({ role: 'system', content: 'Keep this policy' });
    expect(first.afterTokens).toBeLessThanOrEqual(150);
    const second = compactToolMessages([...first.compacted,
      { role: 'user', content: 'z'.repeat(4000), images: [image] },
      { role: 'assistant', content: 'Next summary' },
      { role: 'user', content: 'Continue again' }
    ], { tokenBudget: 150 });
    expect(second.compacted.filter((m) => m.content.includes('no longer available'))).toHaveLength(1);
    expect(second.compacted).toContainEqual({ role: 'system', content: 'Keep this policy' });
    expect(messages[1].images).toEqual([image]);
  });
});
