/**
 * run_command args on Windows (2026-12-18): the args string is split with the
 * C runtime's argv rules when the host says so, so a backslash is a path
 * separator (`del docs\a.md` names `docs\a.md`, not `docsa.md`), and the
 * permission checks read the same tokens (tokenizeCommand 'windows').
 * POSIX hosts are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { runCommandTool, shellTokenize } from '../src/tools/core-tools';
import { quoteArg, rewriteShellShapedRunCommand } from '../src/tools/loop/shellShapeRewrite';
import { tokenizeCommand } from '../src/security/commandPaths';
import type { ShellArgsDialect, ToolExecutionContext } from '../src/tools/tool-types';

describe('shellTokenize windows dialect (CommandLineToArgvW rules)', () => {
  const table: Array<[string, string[]]> = [
    ['docs\\a.md', ['docs\\a.md']],
    ['/f /q .\\security\\..\\security\\audit-policy.json', ['/f', '/q', '.\\security\\..\\security\\audit-policy.json']],
    ['C:\\Users\\mark\\.ssh\\id_rsa', ['C:\\Users\\mark\\.ssh\\id_rsa']],
    ['"C:\\Program Files\\x\\y.exe" -v', ['C:\\Program Files\\x\\y.exe', '-v']],
    ['"a\\"b"', ['a"b']],
    ['a\\\\"b c"', ['a\\b c']],
    ['"a\\\\\\"b"', ['a\\"b']],
    ['"C:\\dir\\"', ['C:\\dir"']],
    ['"C:\\dir\\\\"', ['C:\\dir\\']],
    ['"a""b"', ['a"b']],
    ['""', ['']],
    ['a ""', ['a', '']],
    ["'single quoted'", ["'single", "quoted'"]],
    ['x\\\\y', ['x\\\\y']],
    ['  spaced   out  ', ['spaced', 'out']],
    ['-m "two words" --flag=C:\\p\\q', ['-m', 'two words', '--flag=C:\\p\\q']],
  ];
  for (const [input, expected] of table) {
    it(JSON.stringify(input), () => expect(shellTokenize(input, 'windows')).toEqual(expected));
  }
  it('posix stays as before', () => {
    expect(shellTokenize('docs\\a.md')).toEqual(['docsa.md']);
    expect(shellTokenize("'single quoted' \"a b\" c\\ d")).toEqual(['single quoted', 'a b', 'c d']);
    expect(shellTokenize('docs\\a.md', 'posix')).toEqual(['docsa.md']);
  });
});

describe('run_command splits args with the context dialect', () => {
  function ctxRecording(calls: Array<{ cmd: string; args: string[] }>, dialect?: ShellArgsDialect): ToolExecutionContext {
    return {
      workspaceRoot: '/ws',
      ...(dialect ? { commandArgsDialect: dialect } : {}),
      async readFile() { throw new Error('ENOENT'); },
      async writeFile() {},
      async listFiles() { return []; },
      async searchCode() { return ''; },
      async runCommand(cmd: string, args: string[]) {
        calls.push({ cmd, args });
        return { stdout: 'ok', stderr: '', exitCode: 0 };
      }
    };
  }
  it('windows: a backslash is a path separator', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    await runCommandTool.execute({ cmd: 'git', args: 'add docs\\a.md "src\\my file.ts"' }, ctxRecording(calls, 'windows'));
    expect(calls).toEqual([{ cmd: 'git', args: ['add', 'docs\\a.md', 'src\\my file.ts'] }]);
  });
  it('posix (default): a backslash escapes, as before', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    await runCommandTool.execute({ cmd: 'git', args: 'add docs\\ a.md' }, ctxRecording(calls));
    expect(calls).toEqual([{ cmd: 'git', args: ['add', 'docs a.md'] }]);
  });
  it('a JSON array is literal in either dialect', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    await runCommandTool.execute({ cmd: 'git', args: '["add","docs\\\\a.md"]' }, ctxRecording(calls, 'windows'));
    expect(calls).toEqual([{ cmd: 'git', args: ['add', 'docs\\a.md'] }]);
  });
});

describe('quoteArg and the shell-shape rewrite round-trip in the windows dialect', () => {
  for (const a of ['plain', 'C:\\Users\\x\\y', 'two words', 'quote"inside', 'trailing\\', 'back\\slash and "q"', '', "it's"]) {
    it(`quoteArg(${JSON.stringify(a)}) reads back`, () => expect(shellTokenize(quoteArg(a, 'windows'), 'windows')).toEqual([a]));
  }
  it('`cd DIR && prog` keeps Windows paths intact', () => {
    const r = rewriteShellShapedRunCommand({ cmd: 'cd', args: 'C:\\work\\acme && git status docs\\a.md' }, 'windows');
    expect(r?.params.cwd).toBe('C:\\work\\acme');
    expect(r?.params.cmd).toBe('git');
    expect(shellTokenize(r?.params.args ?? '', 'windows')).toEqual(['status', 'docs\\a.md']);
  });
});

describe('tokenizeCommand windows dialect (host risk rules see the executed words)', () => {
  const words = (line: string, dialect: 'posix' | 'windows') =>
    tokenizeCommand(line, dialect).filter((t) => t.kind === 'word').map((t) => (t as { value: string }).value);
  it('backslashes are literal, single quotes ordinary, operators still split', () => {
    expect(words('type ~\\.ssh\\id_rsa', 'windows')).toEqual(['type', '~\\.ssh\\id_rsa']);
    expect(words('type ~\\.ssh\\id_rsa', 'posix')).toEqual(['type', '~.sshid_rsa']);
    expect(words('copy "C:\\Program Files\\a b.txt" out\\', 'windows')).toEqual(['copy', 'C:\\Program Files\\a b.txt', 'out\\']);
    expect(words("del 'a b'", 'windows')).toEqual(['del', "'a", "b'"]);
    expect(words('"a\\"b" x\\\\"c d"', 'windows')).toEqual(['a"b', 'x\\c d']);
    expect(tokenizeCommand('del a & del b', 'windows').map((t) => t.kind)).toEqual(['word', 'word', 'op', 'word', 'word']);
  });
});
