/**
 * Plan close-out at turn end (loop/planCloseout.ts).
 *
 * Repro of the Stealth IDE 0.2.165 report (2026-12-06): the model set up
 * a four-item plan, ticked item 1, did the rest of the work (write_file,
 * write_file, apply_edit, typecheck) and posted its summary without a
 * final todo_write. The Plan card stayed at "1/4 done" with item 2 in
 * progress. The loop now asks once for the plan's true status, keeps the
 * summary as the final answer, and never ticks items itself.
 */
import { describe, expect, it } from 'vitest';
import { ToolRegistry, ToolUseLoop } from '../src/index';
import type { AgentTool, ToolResult } from '../src/index';
import { testCtx, buildMockChat, buildEmitRecorder, buildReadFileTool } from './_helpers';
import {
  parsePlanItems,
  openPlanItems,
  buildPlanCloseoutNudge
} from '../src/tools/loop/planCloseout';

function buildTodoWriteTool(captured: { items: string[] }): AgentTool {
  return {
    name: 'todo_write',
    description: 'Write the agent todo list.',
    parameters: [{ name: 'items', description: 'JSON array.', required: true }],
    async execute(params: Record<string, string>): Promise<ToolResult> {
      captured.items.push(params.items);
      return { output: 'Plan updated.' };
    }
  };
}

function buildWriteTool(): AgentTool {
  return {
    name: 'write_file',
    description: 'Write a file.',
    parameters: [
      { name: 'path', description: 'path', required: true },
      { name: 'content', description: 'content', required: true }
    ],
    async execute(params: Record<string, string>): Promise<ToolResult> {
      return { output: `Wrote 1 lines to ${params.path}. File saved.` };
    }
  };
}

function todoCall(items: Array<{ content: string; status: string }>): string {
  return `<tool_call>${JSON.stringify({ name: 'todo_write', params: { items: JSON.stringify(items) } })}</tool_call>`;
}

const STEPS = [
  'Analyze the project for cleanup opportunities.',
  'Automate blog post registration with import.meta.glob.',
  'Implement the automated post loading logic.',
  'Verify the blog list and posts still render.'
];
const plan = (statuses: string[]) => STEPS.map((content, i) => ({ content, status: statuses[i] }));
// No edit claims: turns in these tests that never call an edit tool would
// otherwise trip the false-completion detector first.
const NOTE = 'Here is where things stand on the blog post system after looking through src/posts.';
const SUMMARY = "I've implemented a high-value cleanup in the blog post system. Previously every markdown file needed a manual import; it now loads them with import.meta.glob and the typecheck passes.";

function setup(responder: (turn: number) => string) {
  const todo = { items: [] as string[] };
  const registry = new ToolRegistry();
  registry.register(buildTodoWriteTool(todo));
  registry.register(buildWriteTool());
  registry.register(buildReadFileTool({ paths: [] }));
  let turn = 0;
  const { chat, recorder } = buildMockChat(() => responder(++turn));
  const { events, emit } = buildEmitRecorder();
  const loop = new ToolUseLoop(registry, testCtx, { emitEvent: emit, maxIterations: 20 });
  return { todo, chat, recorder, events, loop };
}

describe('plan helpers', () => {
  it('parses string and object items and treats unknown statuses as open', () => {
    const items = parsePlanItems('[{"content":"a","status":"done"},{"title":"b","state":"in-progress"},"c",{"text":"d","status":"failed"}]');
    expect(items).toEqual([
      { content: 'a', status: 'done' },
      { content: 'b', status: 'in-progress' },
      { content: 'c', status: 'pending' },
      { content: 'd', status: 'failed' }
    ]);
    expect(openPlanItems(items!).map((t) => t.content)).toEqual(['b', 'c']);
  });

  it('reads JSON-shaped string entries as objects (providers that stringify nested values)', () => {
    const items = parsePlanItems(['{"content":"a","status":"done"}', 'plain']);
    expect(items).toEqual([
      { content: 'a', status: 'done' },
      { content: 'plain', status: 'pending' }
    ]);
  });

  it('returns null for a param that is not a plan', () => {
    expect(parsePlanItems('not json')).toBeNull();
    expect(parsePlanItems('{"a":1}')).toBeNull();
  });

  it('lists the open items and forbids ticking unfinished work', () => {
    const msg = buildPlanCloseoutNudge(plan(['completed', 'in_progress', 'pending', 'pending']));
    expect(msg).toContain('1/4 done');
    expect(msg).toContain('Implement the automated post loading logic.');
    expect(msg).not.toContain('Analyze the project');
    expect(msg).toMatch(/only if you actually finished it/);
  });
});

describe('plan close-out (tool_loop:plan_closeout_nudge)', () => {
  it('repro: summary without a plan update gets one request, the update lands, the summary stays final', async () => {
    const { todo, chat, recorder, events, loop } = setup((turn) => {
      if (turn === 1) return todoCall(plan(['in_progress', 'pending', 'pending', 'pending']));
      if (turn === 2) return todoCall(plan(['completed', 'in_progress', 'pending', 'pending']));
      if (turn === 3) return '<tool_call>{"name":"write_file","params":{"path":"src/posts/posts-data.ts","content":"x"}}</tool_call>';
      if (turn === 4) return '<tool_call>{"name":"write_file","params":{"path":"src/posts/index.ts","content":"y"}}</tool_call>';
      if (turn === 5) return SUMMARY;
      if (turn === 6) return todoCall(plan(['completed', 'completed', 'completed', 'completed']));
      return 'Plan updated.';
    });
    const result = await loop.run('find a high-value cleanup and do it', chat);

    const nudges = events.filter((e) => e.type === 'tool_loop:plan_closeout_nudge');
    expect(nudges).toHaveLength(1);
    expect(nudges[0].payload).toMatchObject({ openItems: 3, totalItems: 4 });
    // The request reached the model right after its summary.
    const sent = recorder.calls[recorder.callCount - 1].messages.map((m) => m.content);
    const summaryAt = sent.findIndex((c) => c === SUMMARY);
    expect(summaryAt).toBeGreaterThan(-1);
    expect(sent[summaryAt + 1]).toContain('your plan still shows 1/4 done');
    // The model's own update is the last plan the host sees.
    expect(JSON.parse(todo.items[todo.items.length - 1]).every((t: { status: string }) => t.status === 'completed')).toBe(true);
    // The summary, not the acknowledgement, is the final answer.
    expect(result.finalResponse).toBe(SUMMARY);
    expect(events.some((e) => e.type === 'tool_loop:plan_closeout_result')).toBe(true);
  });

  it('asks only once: a model that ignores the request ends the turn with its plan untouched', async () => {
    const { todo, chat, events, loop } = setup((turn) => {
      if (turn === 1) return todoCall(plan(['completed', 'in_progress', 'pending', 'pending']));
      if (turn === 2) return NOTE;
      return 'Done.';
    });
    const result = await loop.run('do it', chat);
    expect(events.filter((e) => e.type === 'tool_loop:plan_closeout_nudge')).toHaveLength(1);
    expect(todo.items).toHaveLength(1);
    expect(result.finalResponse).toBe(NOTE);
  });

  it('does not fire when the plan is already closed (completed or failed)', async () => {
    const { chat, events, loop, recorder } = setup((turn) => {
      if (turn === 1) return todoCall(plan(['completed', 'completed', 'failed', 'done']));
      return NOTE;
    });
    const result = await loop.run('do it', chat);
    expect(events.filter((e) => e.type === 'tool_loop:plan_closeout_nudge')).toHaveLength(0);
    expect(recorder.callCount).toBe(2);
    expect(result.finalResponse).toBe(NOTE);
  });

  it('does not fire on a turn without a plan', async () => {
    const { chat, events, loop } = setup((turn) =>
      turn === 1 ? '<tool_call>{"name":"read_file","params":{"path":"a.ts"}}</tool_call>' : NOTE
    );
    await loop.run('read a.ts', chat);
    expect(events.filter((e) => e.type === 'tool_loop:plan_closeout_nudge')).toHaveLength(0);
  });

  it('lets the model go back to work: real tool calls after the request make the new answer final', async () => {
    const LATER = 'Everything on the list is complete now, including the render check.';
    const { chat, loop } = setup((turn) => {
      if (turn === 1) return todoCall(plan(['completed', 'in_progress', 'pending', 'pending']));
      if (turn === 2) return NOTE;
      if (turn === 3) return '<tool_call>{"name":"read_file","params":{"path":"src/posts/index.ts"}}</tool_call>';
      if (turn === 4) return todoCall(plan(['completed', 'completed', 'completed', 'completed']));
      return LATER;
    });
    const result = await loop.run('do it', chat);
    expect(result.finalResponse).toBe(LATER);
  });

  it('keeps unfinished items open when the model says so (harness never ticks)', async () => {
    const { todo, chat, loop } = setup((turn) => {
      if (turn === 1) return todoCall(plan(['completed', 'in_progress', 'pending', 'pending']));
      if (turn === 2) return NOTE;
      if (turn === 3) return todoCall(plan(['completed', 'completed', 'completed', 'pending']));
      return '';
    });
    const result = await loop.run('do it', chat);
    const last = JSON.parse(todo.items[todo.items.length - 1]);
    expect(last[3].status).toBe('pending');
    expect(result.finalResponse).toBe(NOTE);
  });

  it('uses the host plan when supplied (merge-style todo_write with a partial update)', async () => {
    const stored = plan(['completed', 'in_progress', 'pending', 'pending']);
    const registry = new ToolRegistry();
    registry.register({
      name: 'todo_write',
      description: 'merge',
      parameters: [{ name: 'items', description: 'JSON array.', required: true }],
      async execute(): Promise<ToolResult> {
        return { output: 'merged' };
      }
    });
    let turn = 0;
    const { chat } = buildMockChat(() => {
      turn += 1;
      // A partial update naming only the first item: on its own it would
      // look like a fully closed plan.
      if (turn === 1) return todoCall([{ content: STEPS[0], status: 'completed' }]);
      return NOTE;
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(registry, testCtx, {
      emitEvent: emit,
      maxIterations: 10,
      getPlanItems: () => stored
    });
    await loop.run('do it', chat);
    const nudges = events.filter((e) => e.type === 'tool_loop:plan_closeout_nudge');
    expect(nudges).toHaveLength(1);
    expect(nudges[0].payload).toMatchObject({ openItems: 3, totalItems: 4 });
  });

  it('does not fire for a plan carried over from an earlier turn that this turn never touched', async () => {
    const registry = new ToolRegistry();
    registry.register(buildTodoWriteTool({ items: [] }));
    registry.register(buildReadFileTool({ paths: [] }));
    let turn = 0;
    const { chat } = buildMockChat(() => {
      turn += 1;
      return turn === 1 ? '<tool_call>{"name":"read_file","params":{"path":"a.ts"}}</tool_call>' : NOTE;
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(registry, testCtx, {
      emitEvent: emit,
      maxIterations: 10,
      getPlanItems: () => plan(['completed', 'pending', 'pending', 'pending'])
    });
    await loop.run('what does a.ts do?', chat);
    expect(events.filter((e) => e.type === 'tool_loop:plan_closeout_nudge')).toHaveLength(0);
  });
});
