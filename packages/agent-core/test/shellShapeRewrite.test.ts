/**
 * Shell shapes with an exact in-process equivalent are rewritten to the
 * run_command params; everything else stays refused. Cases are the shapes
 * refused in Mark's CLI sessions 2026-11-29 .. 2026-12-12 (paths generic).
 */
import { describe, expect, it } from 'vitest';

import { rewriteShellShapedRunCommand } from '../src/tools/loop/shellShapeRewrite';
import { normalizeToolCallBatch } from '../src/tools/loop/toolCallNormalize';
import { shellOperatorRefusal, shellTokenize } from '../src/tools/core-tools';
import { quoteArg } from '../src/tools/loop/shellShapeRewrite';

const rw = (cmd: string, args = '', extra: Record<string, string> = {}) =>
  rewriteShellShapedRunCommand({ cmd, args, ...extra });

const argv = (p: Record<string, string>): string[] => shellTokenize(p.args);

describe('rewriteShellShapedRunCommand — rewritten', () => {
  it('| head -20 and 2>/dev/null (git branch -r 2>/dev/null | head -20)', () => {
    const r = rw('git', 'branch -r 2>/dev/null | head -20');
    expect(r?.params.cmd).toBe('git');
    expect(argv(r!.params)).toEqual(['branch', '-r']);
    expect(r?.params.head).toBe('20');
    expect(shellOperatorRefusal(argv(r!.params), 'git')).toBeNull();
  });

  it('whole line in cmd (find ~ -name x 2>/dev/null | head -20)', () => {
    const r = rw('find ~/work -name "*assemble.py" -o -name "*check.py" 2>/dev/null | head -20');
    expect(r?.params.cmd).toBe('find');
    expect(argv(r!.params)).toEqual(['~/work', '-name', '*assemble.py', '-o', '-name', '*check.py']);
    expect(r?.params.head).toBe('20');
  });

  it('| grep -E pattern | head -20 (gh run view --log)', () => {
    const r = rw('gh', 'run view 123 --log | grep -E "(error|Error|FAIL|failed)" | head -20');
    expect(argv(r!.params)).toEqual(['run', 'view', '123', '--log']);
    expect(r?.params.grep).toBe('(error|Error|FAIL|failed)');
    expect(r?.params.head).toBe('20');
  });

  it('grep -i becomes (?i) and tail -n N', () => {
    const r = rw('kubectl', 'logs pod-1 --tail=2000 | grep -iE "fallback|gpu" | tail -n 30');
    expect(r?.params.grep).toBe('(?i)fallback|gpu');
    expect(r?.params.tail).toBe('30');
  });

  it('cd DIR && prog → cwd (cd ~/site/web && npm install)', () => {
    const r = rw('cd', '~/site/web && npm install');
    expect(r?.params.cwd).toBe('~/site/web');
    expect(r?.params.cmd).toBe('npm');
    expect(argv(r!.params)).toEqual(['install']);
  });

  it('JSON-array args are left alone (every element is quoted, so "|" may be literal)', () => {
    expect(rw('git', '["log", "--oneline", "|", "head", "-5"]')).toBeNull();
  });
});

describe('quoteArg round-trips through shellTokenize', () => {
  it.each([['plain'], ['two words'], ["it's"], ['a"b'], ['(error|Error)'], ['$HOME'], ['back\\slash'], [''], ['*.py'], ['~/x']])('%s', (a) => {
    expect(shellTokenize(quoteArg(a))).toEqual([a]);
  });

  it('the rewritten args read like the command', () => {
    const r = rw('git', 'log --format="%h %s" | head -3');
    expect(r?.params.args).toBe("log '--format=%h %s'");
    expect(argv(r!.params)).toEqual(['log', '--format=%h %s']);
  });
});

describe('rewriteShellShapedRunCommand — left alone (still refused)', () => {
  it.each([
    ['git', 'rev-parse --verify main 2>/dev/null || echo NO_MAIN'],
    ['git', 'fetch origin && git log --oneline -3'],
    ['gh', 'api repos/o/r/contents/x > /tmp/x.yaml'],
    ['ps', 'aux | grep -v grep'],
    ['ls', '| wc -l'],
    ['git', 'log | head -5 | grep x'],
    ['grep', '-E "a|b" file.txt'],
    ['echo', '"|" literal'],
    ['curl', '-fsSL https://example.test/x.tar.gz | sha256sum'],
    ['git', 'status'],
  ])('%s %s', (cmd, args) => {
    expect(rw(cmd, args)).toBeNull();
  });

  it('does not override a filter the model already set', () => {
    expect(rw('git', 'log | head -5', { head: '3' })).toBeNull();
  });

  it('cd with an explicit cwd is left alone', () => {
    expect(rw('cd', 'a && npm test', { cwd: 'b' })).toBeNull();
  });
});

describe('normalizeToolCallBatch applies the rewrite before anything runs', () => {
  it('rewrites run_command and reports it; other tools pass through', () => {
    const events: Array<[string, unknown]> = [];
    const res = normalizeToolCallBatch({
      toolCalls: [
        { name: 'run_command', params: { cmd: 'git', args: 'ls-files src/ | head -5' }, raw: 'a' },
        { name: 'read_file', params: { path: 'a | b' }, raw: 'b' },
      ],
      iteration: 3,
      maxParallelTools: 8,
      maxTotalTools: 100,
      totalToolsExecuted: 0,
      emit: (t, p) => events.push([t, p]),
    });
    expect(res.accepted[0].params).toMatchObject({ cmd: 'git', head: '5' });
    expect(res.accepted[0].params.args).toBe('ls-files src/');
    expect(res.accepted[1].params).toEqual({ path: 'a | b' });
    expect(events.find(([t]) => t === 'tool_loop:shell_shape_rewritten')).toBeTruthy();
  });
});
