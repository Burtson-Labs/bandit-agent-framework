/**
 * One envelope whose last long string value was written raw (real newlines,
 * unescaped quotes) is still a tool call. Pins the bench ts-repo-qa failure of
 * 2026-11-28: bandit-logic-2 wrote a 2 KB markdown `content` with `"` and
 * newlines inside the JSON string; no finder saw a block, the parse-retry
 * nudge fired and the model claimed the file was written.
 */
import { describe, expect, it } from 'vitest';

import {
  hasToolCalls,
  looksLikeAttemptedToolCall,
  parseToolCalls,
  recoverRawStringToolCall,
} from '../src/tools/tool-use-parser';

const RAW_MARKDOWN = [
  '# Q&A — @acme/invoices',
  '',
  '1. **Amount units** (source: `src/money.ts`)',
  '   Every amount is stored as **integer cents** (see the header comment: "Every amount in this package is integer cents.").',
  '2. Unknown codes print as a prefix: `"CHF 1,234.50"`.',
  '',
].join('\n');

const envelope = (json: string): string =>
  `I have everything I need. Writing the answers to docs/QA.md.\n<tool_call>${json}</tool_call>`;

describe('recoverRawStringToolCall', () => {
  it('reads a write_file whose content has raw newlines and unescaped quotes', () => {
    const text = envelope(`{"name":"write_file","params":{"path":"docs/QA.md","content":"${RAW_MARKDOWN}"}}`);
    expect(JSON.parse.bind(null, text)).toThrow(); // the envelope really is not JSON
    const calls = parseToolCalls(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('write_file');
    expect(calls[0].params.path).toBe('docs/QA.md');
    expect(calls[0].params.content).toBe(RAW_MARKDOWN);
    expect(hasToolCalls(text)).toBe(true);
  });

  it('handles the flat shape and the arguments wrapper', () => {
    const flat = envelope(`{"name":"write_file","path":"notes.md","content":"line "one"\nline two"}`);
    expect(parseToolCalls(flat)[0]?.params).toEqual({ path: 'notes.md', content: 'line "one"\nline two' });
    const args = envelope(`{"name":"apply_edit","arguments":{"path":"a.ts","find":"const x = 1;","replace":"const x = "one";\nconst y = 2;"}}`);
    const call = parseToolCalls(args)[0];
    expect(call?.name).toBe('apply_edit');
    expect(call?.params.find).toBe('const x = 1;');
    expect(call?.params.replace).toBe('const x = "one";\nconst y = 2;');
  });

  it('decodes escaped newlines when only a quote slipped through', () => {
    const text = envelope(`{"name":"write_file","params":{"path":"a.md","content":"say "hi"\\nbye"}}`);
    expect(parseToolCalls(text)[0]?.params.content).toBe('say "hi"\nbye');
  });

  it('keeps a quote the model did escape, and leaves other escapes literal in raw text', () => {
    const text = envelope(`{"name":"write_file","params":{"path":"re.js","content":"const re = /\\\\d+/;\nconst s = \\"ok\\";"}}`);
    expect(parseToolCalls(text)[0]?.params.content).toBe('const re = /\\\\d+/;\nconst s = "ok";');
  });

  it('does not change a well-formed envelope', () => {
    const text = envelope(JSON.stringify({ name: 'write_file', params: { path: 'a.md', content: 'x "y"\nz' } }));
    const calls = parseToolCalls(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].params.content).toBe('x "y"\nz');
    expect(recoverRawStringToolCall(text)?.params.content).toBe('x "y"\nz');
  });

  it('gives up when the parameters before the long value are not JSON, or there is no long value', () => {
    expect(recoverRawStringToolCall(envelope(`{"name":"write_file","params":{"path":docs/QA.md,"content":"a\nb"}}`))).toBeNull();
    expect(recoverRawStringToolCall(envelope(`{"name":"ls","params":{"path":"a"b"}}`))).toBeNull();
    expect(parseToolCalls(envelope(`{"name":"ls","params":{"path":"a"b"}}`))).toHaveLength(0);
  });

  it('leaves a bare opener alone', () => {
    expect(recoverRawStringToolCall('Done.<tool_call>')).toBeNull();
    expect(parseToolCalls('All done, no further tool calls are needed.<tool_call>')).toHaveLength(0);
  });

  it('keeps a well-formed envelope and repairs the raw one beside it', () => {
    // bandit-logic-2 (2026-11-28) documented two C# files with two replace_range
    // calls in one reply; the second had raw newlines and was dropped.
    const two =
      `Adding XML documentation comments to both controllers now.\n` +
      `<tool_call>${JSON.stringify({ name: 'replace_range', params: { path: 'src/A.cs', start_line: '5', end_line: '7', content: '/// <summary>\n/// A\n/// </summary>' } })}</tool_call>\n` +
      `<tool_call>{"name":"replace_range","params":{"path":"src/B.cs","start_line":"5","end_line":"7","content":"/// <summary>\n/// Says "ok".\n/// </summary>"}}</tool_call>`;
    const calls = parseToolCalls(two);
    expect(calls.map((c) => c.params.path)).toEqual(['src/A.cs', 'src/B.cs']);
    expect(calls[0].params.content).toBe('/// <summary>\n/// A\n/// </summary>');
    expect(calls[1].params.content).toBe('/// <summary>\n/// Says "ok".\n/// </summary>');
    expect(calls[1].params.start_line).toBe('5');
    expect(looksLikeAttemptedToolCall(two)).toBe(true);
  });

  it('repairs two raw envelopes in one reply', () => {
    const two = `<tool_call>{"name":"write_file","params":{"path":"a","content":"x"y"}}</tool_call>\n<tool_call>{"name":"write_file","params":{"path":"b","content":"line 1\nline "2""}}</tool_call>`;
    const calls = parseToolCalls(two);
    expect(calls.map((c) => [c.params.path, c.params.content])).toEqual([
      ['a', 'x"y'],
      ['b', 'line 1\nline "2"'],
    ]);
  });
});
