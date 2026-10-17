import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { deleteConversationTurnLogs, TURN_TOMBSTONE_FILE } from '../src';

async function withWorkspace<T>(fn: (root: string) => Promise<T> | T): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), 'bandit-turn-delete-'));
  try {
    mkdirSync(path.join(root, '.bandit', 'turns'), { recursive: true });
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const turn = (conversationId?: string) =>
  [
    JSON.stringify({ t: '2026-10-16T10:00:00.000Z', type: 'user-prompt', prompt: 'tidy the footer', ...(conversationId ? { conversationId } : {}) }),
    JSON.stringify({ t: '2026-10-16T10:00:05.000Z', type: 'final-response', iterations: 1, hitLimit: false, finalPreview: 'done' })
  ].join('\n') + '\n';

describe('deleteConversationTurnLogs', () => {
  it('removes the conversation’s turn logs and checkpoints and tombstones them', async () => {
    await withWorkspace(async (root) => {
      const turns = path.join(root, '.bandit', 'turns');
      writeFileSync(path.join(turns, 'turn-a.jsonl'), turn('conv-1'));
      writeFileSync(path.join(turns, 'turn-b.jsonl'), turn('conv-1'));
      writeFileSync(path.join(turns, 'turn-c.jsonl'), turn('conv-2'));
      writeFileSync(path.join(turns, 'turn-legacy.jsonl'), turn());
      const checkpoints = path.join(root, '.bandit', 'checkpoints');
      mkdirSync(path.join(checkpoints, 'turn-a'), { recursive: true });
      writeFileSync(path.join(checkpoints, 'turn-a', 'chk-a-001.json'), '{}');
      writeFileSync(
        path.join(checkpoints, 'index.json'),
        JSON.stringify([{ id: 'chk-a-001', turnId: 'turn-a' }, { id: 'chk-c-001', turnId: 'turn-c' }])
      );

      const res = await deleteConversationTurnLogs(root, 'conv-1');

      expect(res.removed.sort()).toEqual(['turn-a.jsonl', 'turn-b.jsonl']);
      expect(res.failed).toEqual([]);
      expect(existsSync(path.join(turns, 'turn-c.jsonl'))).toBe(true);
      expect(existsSync(path.join(turns, 'turn-legacy.jsonl'))).toBe(true);
      expect(existsSync(path.join(checkpoints, 'turn-a'))).toBe(false);
      expect(JSON.parse(readFileSync(path.join(checkpoints, 'index.json'), 'utf8'))).toEqual([
        { id: 'chk-c-001', turnId: 'turn-c' }
      ]);
      const tomb = JSON.parse(readFileSync(path.join(turns, TURN_TOMBSTONE_FILE), 'utf8'));
      expect(tomb.conversations).toEqual(['conv-1']);
      expect(tomb.files.sort()).toEqual(['turn-a.jsonl', 'turn-b.jsonl']);
    });
  });

  it('is a no-op for a workspace without turn logs', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'bandit-turn-delete-'));
    try {
      expect(await deleteConversationTurnLogs(root, 'conv-1')).toEqual({ removed: [], failed: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
