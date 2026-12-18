/**
 * The turn log lost its `plan-auto-advance` line on Windows (VM run
 * 2026-12-12, 1 of 3): the old append ran unordered next to the others and
 * dropped a write that hit a briefly locked file. the appender queues lines
 * in order, retries transient errors and makes `await append` a flush.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { describe, expect, it } from 'vitest';

import { createTurnLogAppender, openTurnLog } from '../src/turnLog';

const lines = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe('createTurnLogAppender', () => {
  it('retries a line that hits a locked file (EBUSY/EPERM) instead of dropping it', async () => {
    const written: string[] = [];
    const failures = ['EBUSY', 'EPERM'];
    const log = createTurnLogAppender('t.jsonl', {
      retryDelayMs: 0,
      appendFile: async (_f, data) => {
        const code = failures.shift();
        if (code) throw errno(code);
        written.push(data);
      },
    });
    await log.append({ type: 'plan-auto-advance', done: ['Step 1'] });
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0])).toMatchObject({ type: 'plan-auto-advance' });
  });

  it('writes fire-and-forget lines in order, and awaiting a later line waits for them', async () => {
    const written: string[] = [];
    let first = true;
    const log = createTurnLogAppender('t.jsonl', {
      retryDelayMs: 0,
      appendFile: async (_f, data) => {
        // The first write is slow, as on a busy Windows disk.
        if (first) {
          first = false;
          await new Promise((r) => setTimeout(r, 30));
        }
        written.push((JSON.parse(data) as { type: string }).type);
      },
    });
    void log.append({ type: 'plan-auto-advance' });
    void log.append({ type: 'tool-result' });
    await log.append({ type: 'final-response' });
    expect(written).toEqual(['plan-auto-advance', 'tool-result', 'final-response']);
  });

  it('gives up quietly on a lasting or non-transient error and keeps logging', async () => {
    const written: string[] = [];
    let calls = 0;
    const log = createTurnLogAppender('t.jsonl', {
      retries: 2,
      retryDelayMs: 0,
      appendFile: async (_f, data) => {
        calls++;
        if (data.includes('bad')) throw errno(calls === 1 ? 'ENOSPC' : 'EBUSY');
        written.push(data);
      },
    });
    await expect(log.append({ type: 'bad' })).resolves.toBeUndefined();
    expect(calls).toBe(1); // ENOSPC is not retried
    await log.append({ type: 'bad' });
    expect(calls).toBe(4); // EBUSY: 1 + 2 retries
    await log.append({ type: 'ok' });
    expect(written).toHaveLength(1);
  });

  it('writes host-kit lines (timestamp, secrets redacted) to a real file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turnlog-'));
    try {
      const file = path.join(dir, 'turn-x.jsonl');
      const log = createTurnLogAppender(file);
      for (let i = 0; i < 20; i++) void log.append({ type: 'tool-execute', iteration: i });
      void log.append({ type: 'tool-result', outputPreview: 'token ghp_' + 'a'.repeat(36) });
      await log.flush();
      const events = lines(file);
      expect(events.map((e) => e.iteration).slice(0, 20)).toEqual([...Array(20).keys()]);
      expect(typeof events[0].t).toBe('string');
      expect(JSON.stringify(events[20])).not.toContain('a'.repeat(36));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('openTurnLog returns the ordered appender', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turnlog-open-'));
    try {
      const log = await openTurnLog(dir);
      void log.append({ type: 'user-prompt' });
      void log.append({ type: 'plan-auto-advance' });
      await log.append({ type: 'final-response' });
      expect(lines(log.filePath).map((e) => e.type)).toEqual(['user-prompt', 'plan-auto-advance', 'final-response']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
