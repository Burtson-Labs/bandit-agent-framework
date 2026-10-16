/**
 * The post-edit type check races `tsc` against a 30 s cap. The cap timer
 * must not outlive the race: a pending timer keeps Node's event loop
 * alive, so a one-shot CLI run that edited a `.ts` file used to exit up to
 * 30 s after its final answer (found by the Stealth agent benchmark, where
 * a scripted edit-then-answer TypeScript task took ~32 s instead of ~1 s).
 *
 * Pins:
 *  - tsc finishing first leaves no timer behind.
 *  - tsc never finishing still resolves at the cap, without a warning.
 *  - the cap timer is unref'd, so it cannot hold the process open alone.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runPostEditTypeCheck } from '../src/tools/post-edit-checks';
import type { ToolExecutionContext } from '../src/tools/tool-types';

type RunResult = { stdout: string; stderr: string; exitCode: number };

function tsProject(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-edit-timer-'));
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{}\n');
  fs.mkdirSync(path.join(dir, 'node_modules', 'typescript'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'typescript', 'package.json'), '{}\n');
  fs.mkdirSync(path.join(dir, 'src'));
  const file = path.join(dir, 'src', 'invoice.ts');
  fs.writeFileSync(file, 'export const total = 1;\n');
  return { dir, file };
}

function ctxWith(runCommand: () => Promise<RunResult>): ToolExecutionContext {
  return { runCommand } as unknown as ToolExecutionContext;
}

describe('runPostEditTypeCheck cap timer', () => {
  let project: { dir: string; file: string };

  beforeEach(() => {
    project = tsProject();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(project.dir, { recursive: true, force: true });
  });

  it('clears the 30 s cap when tsc finishes first', async () => {
    vi.useFakeTimers();
    const result = await runPostEditTypeCheck(
      project.file,
      ctxWith(async () => ({ stdout: '', stderr: '', exitCode: 0 })),
    );
    expect(result.newErrorCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still resolves at the cap when tsc never returns', async () => {
    vi.useFakeTimers();
    const pending = runPostEditTypeCheck(
      project.file,
      ctxWith(() => new Promise<RunResult>(() => undefined)),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    const result = await pending;
    expect(result).toEqual({ newErrorCount: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unrefs the cap timer so it cannot hold the process open by itself', async () => {
    const unref = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      const handle = realSetTimeout(fn, ms);
      const originalUnref = handle.unref.bind(handle);
      handle.unref = () => {
        unref(ms);
        return originalUnref();
      };
      return handle;
    }) as typeof setTimeout);
    await runPostEditTypeCheck(
      project.file,
      ctxWith(async () => ({ stdout: '', stderr: '', exitCode: 0 })),
    );
    expect(unref).toHaveBeenCalledWith(30_000);
  });
});
