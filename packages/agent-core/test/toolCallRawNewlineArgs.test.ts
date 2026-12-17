/**
 * HF-016: a run_command whose `args` holds a multi-line `git commit -m "…"`
 * written with REAL newlines, followed by `cwd`. findXmlBlocks paired the
 * tags, so hasToolCalls said yes and the parse-retry nudge was skipped, but
 * JSON.parse failed, parseToolCalls returned [] and nothing ran. The model
 * then reported the commit and pushed a branch with no commit on it
 * (CLI session 2026-12-12, iteration 23: hasToolCallMarkup true, tools []).
 */
import { describe, expect, it } from 'vitest';

import {
  escapeRawControlCharsInStrings,
  hasToolCalls,
  parseToolCalls,
} from '../src/tools/tool-use-parser';

const MESSAGE = 'Build the marketing site\n\n- Add pages from the content snapshot\n- Layout with header and footer\n\tindented line';

// Shape of the observed reply: escaped quotes around the -m value, raw newlines inside it.
const reply =
  '  Committing all changes to the branch. \n<tool_call>{"name":"run_command","params":{"cmd":"git","args":"commit -m \\"' +
  MESSAGE +
  '\\"","cwd":"~/work/site"}}</tool_call>';

describe('raw newlines inside a non-final JSON string value', () => {
  it('the envelope really is invalid JSON as written', () => {
    const inner = reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
    expect(() => JSON.parse(inner)).toThrow();
  });

  it('parses the call with every parameter intact', () => {
    const calls = parseToolCalls(reply);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('run_command');
    expect(calls[0].params.cmd).toBe('git');
    expect(calls[0].params.cwd).toBe('~/work/site');
    expect(calls[0].params.args).toBe(`commit -m "${MESSAGE}"`);
  });

  it('hasToolCalls agrees with parseToolCalls', () => {
    expect(hasToolCalls(reply)).toBe(true);
    // Paired tags around JSON nothing can read: no call, and hasToolCalls must
    // say so (that is what lets the parse-retry nudge fire).
    const broken = 'Doing it.\n<tool_call>{"name":"run_command","params":{"cmd":"git" "args":"status"}}</tool_call>';
    expect(parseToolCalls(broken)).toHaveLength(0);
    expect(hasToolCalls(broken)).toBe(false);
  });

  it('escapes only characters inside strings and leaves valid JSON unchanged', () => {
    const valid = '{"a":"x\\ny","b":{"c":[1, 2]}}';
    expect(escapeRawControlCharsInStrings(valid)).toBe(valid);
    expect(escapeRawControlCharsInStrings('{\n  "a": "1\n2"\n}')).toBe('{\n  "a": "1\\n2"\n}');
    expect(escapeRawControlCharsInStrings('{"a":"q\\"\n"}')).toBe('{"a":"q\\"\\n"}');
  });
});
