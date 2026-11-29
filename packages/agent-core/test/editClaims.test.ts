/**
 * claimedEditedFiles — which files a final answer claims to have edited.
 * Fixtures come from Mark's overnight CLI session (2026-11-28/29), where
 * the old count-every-file-token heuristic misfired three times.
 */
import { describe, expect, it } from 'vitest';
import { claimedEditedFiles } from '../src/tools/loop/editClaims';

const sorted = (s: Set<string>) => [...s].sort();

describe('claimedEditedFiles', () => {
  it('counts files next to an edit verb', () => {
    expect(sorted(claimedEditedFiles('I updated src/a.ts and src/b.ts'))).toEqual(['a.ts', 'b.ts']);
  });

  it('handles a file at the end of a sentence', () => {
    expect(sorted(claimedEditedFiles('I updated src/a.ts.'))).toEqual(['a.ts']);
  });

  it('overnight #1: scripts that were ran/used are not edit claims', () => {
    const answer =
      'Fixed the heartbeat interval in `heartbeat.rs` so the agent reports every 30 s. ' +
      '`machine_id.rs` and `policy_service.rs` are unchanged from the earlier session. ' +
      'I ran `wx.sh` to build in the Windows VM and used `guest-ps.py` to start the agent; both passed.';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['heartbeat.rs']);
  });

  it('overnight #2: files described as already staged / never edited are not claims', () => {
    const answer =
      'Only `tasks.json` was edited this turn: I added the vm-e2e task to it. ' +
      'The other files — `vm-e2e.mjs` (renamed from `run-e2e.mjs`), `site.mjs` and `fakeollama.mjs` — ' +
      'were descriptions of files already staged on the hypervisor from the earlier session. I never edited them.';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['tasks.json']);
  });

  it('overnight #2 variant: "I never edited them" in the same sentence', () => {
    const answer =
      'Updated `tasks.json`. `vm-e2e.mjs` (renamed from `run-e2e.mjs`) and `site.mjs` were copied over earlier and I never edited them.';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['tasks.json']);
  });

  it('semicolon clause: "Only tasks.json changed; … were already on the server"', () => {
    const answer = 'Only tasks.json changed; vm-e2e.mjs, site.mjs and fakeOllama.mjs were already on the server';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['tasks.json']);
  });

  it('ignores paths inside fenced code blocks even with an edit verb nearby', () => {
    const answer = 'I edited the config as follows:\n```\nnode scripts/build.mjs --edit\n```\nThat is all.';
    expect(sorted(claimedEditedFiles(answer))).toEqual([]);
  });

  it('a negated nearest verb disclaims ("updated a.ts but never touched b.ts")', () => {
    expect(sorted(claimedEditedFiles('I updated a.ts but never touched b.ts.'))).toEqual(['a.ts']);
  });

  it('strips URLs before counting', () => {
    const answer = 'Created `report.md`. Artifact: https://stealth.banditailabs.com/artifacts?a=owner%2Fid-report.md';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['report.md']);
  });

  it('mentions without an edit verb do not count', () => {
    expect(sorted(claimedEditedFiles('The logic lives in src/foo.ts and src/bar.ts.'))).toEqual([]);
  });

  it('original gpt-oss overclaim still yields every claimed file', () => {
    const answer =
      'I refactored `src/foo.ts`, `src/bar.ts`, and `src/baz.ts` to use the new API.';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['bar.ts', 'baz.ts', 'foo.ts']);
  });

  it('bullet lists: each line with a verb counts', () => {
    const answer = '- Modified `FileController.cs` (class + 3 methods)\n- Updated `HealthController.cs` (class + method)';
    expect(sorted(claimedEditedFiles(answer))).toEqual(['filecontroller.cs', 'healthcontroller.cs']);
  });
});
