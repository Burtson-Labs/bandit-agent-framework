/**
 * Rename-leftovers helpers (bench ag-holdout-07: false completion on a
 * cross-file rename).
 */
import { describe, expect, it } from 'vitest';
import { parseRenameGoal, renameLeftoverHits } from '../src/tools/loop/renameLeftovers';

describe('parseRenameGoal', () => {
  it('parses backticked names with a kind word', () => {
    expect(parseRenameGoal('Rename the function `getUser` to `fetchUser` everywhere.')).toEqual({
      oldName: 'getUser',
      newName: 'fetchUser'
    });
  });

  it('parses arrows and bare names', () => {
    expect(parseRenameGoal('please rename OldThing → NewThing across the repo')).toEqual({
      oldName: 'OldThing',
      newName: 'NewThing'
    });
    expect(parseRenameGoal('rename class user_store -> UserStore')).toEqual({
      oldName: 'user_store',
      newName: 'UserStore'
    });
  });

  it('strips trailing sentence punctuation', () => {
    expect(parseRenameGoal('rename computeTotal to calculateTotal.')).toEqual({
      oldName: 'computeTotal',
      newName: 'calculateTotal'
    });
  });

  it('returns null for non-renames and kind-word-only phrasing', () => {
    expect(parseRenameGoal('fix the login bug')).toBeNull();
    expect(parseRenameGoal('rename the function to fooBar')).toBeNull();
    expect(parseRenameGoal(undefined)).toBeNull();
    expect(parseRenameGoal('rename abc to abc')).toBeNull();
  });
});

describe('renameLeftoverHits', () => {
  const out = [
    '/ws/src/a.ts:3:import { getUser } from "./user";',
    '/ws/src/b.ts:12:  const u = getUser(id);',
    '/ws/src/b.ts:12:  const u = getUser(id);',
    '/ws/src/c.ts:4:  const u = getUserById(id);',
    '/ws/CHANGELOG.md:3:- renamed getUser to fetchUser',
    '/ws/README.md:10:getUser()',
    '/ws/docs/api.md:2:getUser',
    '/ws/pnpm-lock.yaml:9:getUser',
    '/ws/.git/COMMIT_EDITMSG:1:getUser',
    'No other output'
  ].join('\n');

  it('keeps code hits, drops docs/lock/.git, whole-word only, dedupes, strips root', () => {
    expect(renameLeftoverHits(out, 'getUser', '/ws')).toEqual(['src/a.ts:3', 'src/b.ts:12']);
  });

  it('returns [] for empty or no-match output', () => {
    expect(renameLeftoverHits('', 'getUser')).toEqual([]);
    expect(renameLeftoverHits('No matches found for "getUser".', 'getUser')).toEqual([]);
  });

  it('inspects only the first 4 KB', () => {
    const filler = 'x/y.ts:1:nothing here\n'.repeat(300);
    expect(renameLeftoverHits(filler + 'src/z.ts:5:getUser()', 'getUser')).toEqual([]);
  });
});
