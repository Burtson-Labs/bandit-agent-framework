/**
 * What `.bandit/.gitignore` keeps out of git, and what it must leave alone.
 * git itself decides here, on files as Bandit's programs write them.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROJECT_GITIGNORE } from '../src/projectDir';

/** Prompts, tool input and output, file excerpts, or state of one computer. */
const PRIVATE = [
  'turns/turn-2026-12-26T10-00-00-000Z-ab12.jsonl',
  'turns/.deleted.json',
  'tool-details/read_file-abc-1234.json',
  'checkpoints/turn-1/0001.json',
  'sessions/current.json',
  'sessions/s1.json.tmp',
  'active-turns/t1.json',
  'active-turns/t1.json.tmp',
  'plans/conversation/run/report.json',
  'plans/conversation/run/plan.json',
  'agent-report.json',
  'backups/2026-12-26/src/a.ts.bak',
  'artifacts/report.html',
  'pastes/paste-1.png',
  'tmp/graph-run.1.x.json',
  'cache/x',
  'graph-run.json',
  'graph-run.earlier.local.json',
  'graph-run.x.tmp.local.json',
  'stdout-trace.log',
  'embeddings.json',
  'workspace-index-v1.json',
  'migration-preview/plan.json',
  'migration-preview/memory/auth.md',
  'config.local.json',
  'settings.local.json',
  'settings.json.tmp-123-0',
  'memory/auth.md.123.tmp',
];

/** Written by people, or for a team. */
const SHARED = [
  '.gitignore',
  'BANDIT.md',
  'CLAUDE.md',
  'memory.md',
  'lessons.md',
  'config.json',
  'settings.json',
  'mcp-servers.json',
  'model-profiles.json',
  'skills/release.md',
  'skills/release/SKILL.md',
  'skills/release/script.sh',
  // The new entries hold for the top of .bandit only.
  'skills/release/plans/steps.md',
  'skills/release/tool-details/a.md',
  'skills/search/embeddings.json',
  'memory/MEMORY.md',
  'memory/auth.md',
  'memory/plans/q1.md',
  'specs/feature.md',
  'evals/add-field.mjs',
];

describe('PROJECT_GITIGNORE', () => {
  let root: string;
  let ignored: Set<string>;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-list-'));
    const git = (...args: string[]) =>
      // No ignore rules of this computer.
      execFileSync('git', ['-c', 'core.excludesFile=', ...args], { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    for (const name of [...PRIVATE, ...SHARED]) {
      const file = path.join(root, '.bandit', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'x');
    }
    fs.writeFileSync(path.join(root, '.bandit', '.gitignore'), PROJECT_GITIGNORE);
    const seen = git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
    ignored = new Set([...PRIVATE, ...SHARED].filter((name) => !seen.includes(`.bandit/${name}`)));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each(PRIVATE)('keeps %s out of git', (name) => expect(ignored.has(name)).toBe(true));
  it.each(SHARED)('leaves %s for git', (name) => expect(ignored.has(name)).toBe(false));
});
