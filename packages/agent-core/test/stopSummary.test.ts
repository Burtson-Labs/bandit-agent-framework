import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry, ToolUseLoop, type AgentTool } from '../src/index';
import { buildDeterministicStopSummary, isUsableStopReport } from '../src/tools/loop/stopSummary';
import { buildEmitRecorder, buildMockChat, testCtx } from './_helpers';

const markup = (name: string, params: Record<string, string> = {}) =>
  `<tool_call>${JSON.stringify({ name, params })}</tool_call>`;
const tool = (name: string, execute: AgentTool['execute']): AgentTool => ({
  name, description: name, parameters: [], execute, risk: { tier: 'routine', readOnly: false }
});
const isClosing = (rec: { calls: Array<{ messages: ReadonlyArray<{ content: string }> }> }) =>
  (rec.calls.at(-1)?.messages.at(-1)?.content ?? '').includes('Tools are closed');

/** A fake provider that sends the same tool call every time it is asked. */
function repeatingRun(closing: (turn: number) => string | Error, plan = false) {
  const registry = new ToolRegistry();
  const write = vi.fn(async () => ({ output: 'saved' }));
  const read = vi.fn(async () => ({ output: 'config: x' }));
  registry.register(tool('write_file', write));
  registry.register({ ...tool('read_file', read), risk: { tier: 'routine', readOnly: true } });
  registry.register({ name: 'todo_write', description: 'plan', parameters: [], execute: async () => ({ output: 'ok' }) });
  const { chat, recorder } = buildMockChat((turn, rec) => {
    if (isClosing(rec)) {
      const reply = closing(turn);
      if (reply instanceof Error) {throw reply;}
      return reply;
    }
    if (turn === 1) {return markup('read_file', { path: 'config.yml' });}
    if (turn === 2 && plan) {
      return markup('todo_write', { items: JSON.stringify([
        { content: 'Read config', status: 'completed' },
        { content: 'Update report', status: 'in_progress' },
        { content: 'Run the tests', status: 'pending' }
      ]) });
    }
    return `Writing the report now.\n${markup('write_file', { path: 'report.md', content: 'A' })}`;
  });
  const { events, emit } = buildEmitRecorder();
  const toolStarts = () => events.filter((e) => e.type === 'tool_loop:tool_execute').length;
  return { registry, write, read, chat, recorder, events, emit, toolStarts };
}

describe('final answer after a "kept repeating" stop (A1, 2026-12-17)', () => {
  it('ends on the model\'s no-tools summary and runs no further tool calls', async () => {
    const run = repeatingRun(() => 'Read config.yml and wrote report.md once; I was re-writing report.md with the same content when it repeated. Left: the report needs the new section and the tests have not run.');
    const result = await new ToolUseLoop(run.registry, testCtx, { maxIterations: 20, emitEvent: run.emit }).run('Update the report.', run.chat);
    expect(result.stopReason).toBe('no_progress');
    expect(result.hitLimit).toBe(true);
    expect(result.finalResponse).toMatch(/^Read config\.yml and wrote report\.md once/);
    expect(result.finalResponse).toContain('request is not complete');
    const stop = run.events.find((e) => e.type === 'tool_loop:no_progress_stop');
    expect(stop?.payload).toMatchObject({ summarySource: 'model' });
    // The closing call offered no tools, its prompt asks for the three parts, and nothing ran after it.
    const last = run.recorder.calls.at(-1)!;
    expect(last.tools).toBeUndefined();
    expect(last.messages.at(-1)?.content).toContain('what you were attempting');
    expect(last.messages.at(-1)?.content).toContain('write_file `report.md`');
    const executedBeforeClose = run.write.mock.calls.length;
    expect(run.events.filter((e) => e.type === 'tool_loop:tool_execute').at(-1)).toBeDefined();
    expect(run.write.mock.calls.length).toBe(executedBeforeClose);
    // Hosts see the closing call as its own model call, without streamed chunks.
    const startIdx = run.events.findIndex((e) => e.type === 'tool_loop:final_report_start');
    const after = run.events.slice(startIdx);
    expect(after.some((e) => e.type === 'tool_loop:llm_start')).toBe(true);
    expect(after.some((e) => e.type === 'tool_loop:llm_chunk')).toBe(false);
    expect(after.some((e) => e.type === 'tool_loop:tool_execute')).toBe(false);
  });

  it.each([
    ['fails', () => new Error('provider 500')],
    ['is empty', () => ''],
    ['is only another tool call', () => markup('write_file', { path: 'report.md', content: 'A' })],
    ['repeats the earlier narration', () => 'Writing the report now.']
  ] as const)('falls back to a summary from the tool log when the closing reply %s', async (_label, closing) => {
    const run = repeatingRun(closing, true);
    const result = await new ToolUseLoop(run.registry, testCtx, { maxIterations: 20, emitEvent: run.emit }).run('Update the report.', run.chat);
    const toolsBefore = run.toolStarts();
    expect(result.stopReason).toBe('no_progress');
    expect(result.finalResponse).toMatch(/^Summary of this turn/);
    expect(result.finalResponse).toContain('- Request: Update the report.');
    expect(result.finalResponse).toContain('read_file `config.yml`');
    expect(result.finalResponse).toMatch(/Being attempted when it stopped[^\n]*write_file `report\.md`/);
    expect(result.finalResponse).toContain('Update report (in progress)');
    expect(result.finalResponse).toContain('Run the tests');
    expect(result.finalResponse).not.toContain('Read config\n');
    expect(result.finalResponse).toContain('request is not complete');
    expect(result.messages.at(-1)).toEqual({ role: 'assistant', content: result.finalResponse });
    expect(run.events.find((e) => e.type === 'tool_loop:no_progress_stop')?.payload).toMatchObject({ summarySource: 'tool_log' });
    // The closing reply's tool call never ran.
    expect(run.toolStarts()).toBe(toolsBefore);
    expect(run.recorder.calls.at(-1)?.tools).toBeUndefined();
  });
});

describe('stop summary helpers', () => {
  it('rejects empty, markup-only and repeated replies', () => {
    const history = [{ role: 'assistant' as const, content: 'I am checking the build output for the failing step now.' }];
    expect(isUsableStopReport('', history)).toBe(false);
    expect(isUsableStopReport(markup('read_file', { path: 'a' }), history)).toBe(false);
    expect(isUsableStopReport('I am checking the build output for the failing step now.', history)).toBe(false);
    expect(isUsableStopReport('I am checking the build output for the failing step now!!', history)).toBe(false);
    expect(isUsableStopReport('The build fails in step lint: 3 errors in src/a.ts. Nothing was changed.', history)).toBe(true);
  });

  it('lists successes, failures, the repeating call and the request when there is no plan', () => {
    const text = buildDeterministicStopSummary({
      goal: 'Fix CI',
      log: [
        { label: 'run_command `make ci`', name: 'run_command', ok: false },
        { label: 'read_file `Makefile`', name: 'read_file', ok: true },
        { label: 'run_command `make ci`', name: 'run_command', ok: true, repeated: true }
      ],
      repeatedCalls: ['run_command `make ci`'],
      lastCalls: []
    });
    expect(text).toContain('- Request: Fix CI');
    expect(text).toContain('- Done: 1 tool call succeeded: read_file `Makefile`.');
    expect(text).toContain('- Failed or refused: run_command `make ci`.');
    expect(text).toContain('kept repeating with nothing changing): run_command `make ci`.');
    expect(text).toContain('- Left: the request is not confirmed complete');
  });
});
