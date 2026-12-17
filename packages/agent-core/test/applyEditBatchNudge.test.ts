import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '../src/tools/tool-registry';
import { ToolUseLoop } from '../src/tools/tool-use-loop';
import type { ToolExecutionContext } from '../src/tools/tool-types';

const context = { workspaceRoot: '/workspace' } as ToolExecutionContext;
const edit = (path: string) =>
  `<tool_call>${JSON.stringify({ name: 'apply_edit', params: { path, find: 'old', replace: 'new' } })}</tool_call>`;

/** The batching nudge used to replace the iteration it fired on: the fourth
 * one-edit reply in a row was never run and no result said so (Stealth
 * behaviour bench bh-resume-after-kill, 2026-12-08 and 2026-12-17). */
describe('apply_edit batching nudge', () => {
  it('runs every requested edit; the nudge follows the fourth result', async () => {
    const registry = new ToolRegistry();
    const executed: string[] = [];
    registry.register({
      name: 'apply_edit',
      description: 'Edit a file.',
      parameters: [
        { name: 'path', required: true },
        { name: 'find', required: true },
        { name: 'replace', required: true }
      ],
      execute: vi.fn(async (params: Record<string, string>) => {
        executed.push(params.path);
        return { output: `Saved ${params.path}` };
      })
    } as never);
    const events: string[] = [];
    let requests = 0;
    const result = await new ToolUseLoop(registry, context, {
      maxIterations: 10,
      emitEvent: (name: string) => events.push(name)
    }).run('Make four independent edits.', async function* () {
      requests++;
      yield requests <= 4 ? edit(`file-${requests}.txt`) : 'Finished.';
    });
    expect(executed).toEqual(['file-1.txt', 'file-2.txt', 'file-3.txt', 'file-4.txt']);
    expect(events.filter((e) => e === 'tool_loop:apply_edit_batch_nudge')).toHaveLength(1);
    const carrier = result.messages.find(
      (m) => m.role === 'user' && m.content.includes('consecutive iterations on apply_edit alone')
    );
    expect(carrier?.content).toContain('Saved file-4.txt');
    expect(carrier!.content.indexOf('Saved file-4.txt')).toBeLessThan(
      carrier!.content.indexOf('consecutive iterations on apply_edit alone')
    );
    expect(result.hitLimit).toBe(false);
  });
});
