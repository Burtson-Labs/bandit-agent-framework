/**
 * Shell-free spawning. The quoting is checked as exact strings on every OS;
 * on Windows the same nasty arguments also go through a real npm-style .cmd
 * shim (`node script.js %*`) and must arrive byte-for-byte, with no second
 * command started.
 */
import { describe, it, expect } from 'vitest';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  escapeCmdArgument,
  escapeCmdCommand,
  resolveSpawn,
  resolveWindowsExecutable,
  shellInvocation,
} from '../src/spawnCommand';

const NASTY = [
  'plain',
  'with space',
  'a&b',
  'x" & echo PWNED & "',
  '%PATH%',
  '%OS%',
  '^caret',
  'pipe|gt>lt<',
  '!bang!',
  'back\\slash\\',
  'quote"inside',
  '',
  '(paren)',
  ';,=',
  'https://example.com/?a=1&b=2',
];

describe('escapeCmdArgument', () => {
  it('quotes and caret-escapes every cmd.exe metacharacter', () => {
    expect(escapeCmdArgument('plain')).toBe('^"plain^"');
    expect(escapeCmdArgument('a&b')).toBe('^"a^&b^"');
    expect(escapeCmdArgument('with space')).toBe('^"with^ space^"');
    expect(escapeCmdArgument('%PATH%')).toBe('^"^%PATH^%^"');
    expect(escapeCmdArgument('')).toBe('^"^"');
  });

  it('applies MSVCRT backslash/quote rules before escaping', () => {
    // a"b  ->  "a\"b"  ->  carets on the quotes
    expect(escapeCmdArgument('a"b')).toBe('^"a\\^"b^"');
    // trailing backslashes are doubled so they do not eat the closing quote
    expect(escapeCmdArgument('dir\\')).toBe('^"dir\\\\^"');
    // backslashes before a quote are doubled, plus one for the quote
    expect(escapeCmdArgument('a\\"b')).toBe('^"a\\\\\\^"b^"');
  });

  it('double-escapes for batch files, which re-parse their arguments', () => {
    expect(escapeCmdArgument('a&b', true)).toBe('^^^"a^^^&b^^^"');
  });

  it('leaves no unescaped operator in an injection attempt', () => {
    const out = escapeCmdArgument('x" & calc & "', true);
    // every & and " is preceded by a caret
    expect(/(^|[^^])[&"]/.test(out)).toBe(false);
  });
});

describe('escapeCmdCommand', () => {
  it('escapes spaces and parens in a program path', () => {
    expect(escapeCmdCommand('C:\\Program Files (x86)\\nodejs\\npm.cmd')).toBe(
      'C:\\Program^ Files^ ^(x86^)\\nodejs\\npm.cmd',
    );
  });
});

describe('resolveWindowsExecutable', () => {
  const files = new Set([
    'C:\\tools\\npm.CMD',
    'C:\\Windows\\System32\\where.exe',
    'C:\\repo\\git.cmd',
    'C:\\repo\\bin\\local.bat',
    'C:\\Program Files\\Git\\cmd\\git.exe',
  ]);
  // Windows file names are case-insensitive; PATHEXT supplies upper-case extensions.
  const lower = new Set([...files].map((f) => f.toLowerCase()));
  const isFile = (p: string) => lower.has(p.toLowerCase());
  const find = (cmd: string, extra: { cwd?: string } = {}) => resolveWindowsExecutable(cmd, { env, isFile, ...extra })?.toLowerCase() ?? null;
  const env = { Path: 'C:\\tools;"C:\\Program Files\\Git\\cmd";relative\\dir;C:\\Windows\\System32', PATHEXT: '.COM;.EXE;.BAT;.CMD' };

  it('walks PATH x PATHEXT, reading env names case-insensitively', () => {
    expect(find('npm')).toBe('c:\\tools\\npm.cmd');
    expect(find('where')).toBe('c:\\windows\\system32\\where.exe');
  });

  it('never searches the current directory (a planted git.cmd loses)', () => {
    expect(find('git', { cwd: 'C:\\repo' })).toBe('c:\\program files\\git\\cmd\\git.exe');
  });

  it('resolves an explicit relative path against cwd', () => {
    expect(find('.\\bin\\local', { cwd: 'C:\\repo' })).toBe('c:\\repo\\bin\\local.bat');
  });

  it('takes a name that already has an extension as-is', () => {
    expect(find('where.exe')).toBe('c:\\windows\\system32\\where.exe');
    expect(find('npm.exe')).toBeNull();
  });

  it('returns null when not found', () => {
    expect(find('nope')).toBeNull();
  });
});

describe('resolveSpawn', () => {
  const isFile = (p: string) => p === 'C:\\tools\\npm.cmd' || p === 'C:\\tools\\node.exe';
  const env = { PATH: 'C:\\tools', PATHEXT: '.exe;.cmd', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };

  it('is the identity on POSIX', () => {
    expect(resolveSpawn('npm', ['i', 'a&b'], { platform: 'linux' })).toEqual({ file: 'npm', args: ['i', 'a&b'] });
  });

  it('spawns a native .exe directly by absolute path, no shell', () => {
    expect(resolveSpawn('node', ['-v', 'a&b'], { platform: 'win32', env, isFile })).toEqual({
      file: 'C:\\tools\\node.exe',
      args: ['-v', 'a&b'],
    });
  });

  it('runs a .cmd shim through cmd.exe with every argument escaped', () => {
    const plan = resolveSpawn('npm', ['view', 'a&b'], { platform: 'win32', env, isFile });
    expect(plan.file).toBe('C:\\Windows\\system32\\cmd.exe');
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.args).toEqual(['/d', '/s', '/c', '"C:\\tools\\npm.cmd ^^^"view^^^" ^^^"a^^^&b^^^""']);
  });

  it('refuses a line break in a batch-file argument', () => {
    expect(() => resolveSpawn('npm', ['a\nb'], { platform: 'win32', env, isFile })).toThrow(/line break/);
  });

  it('falls back to the bare name when not found, so spawn reports ENOENT', () => {
    expect(resolveSpawn('ghost', ['x'], { platform: 'win32', env, isFile })).toEqual({ file: 'ghost', args: ['x'] });
  });
});

describe('shellInvocation', () => {
  it('names /bin/sh on POSIX with the line as one argument', () => {
    expect(shellInvocation('echo hi && ls', { platform: 'darwin' })).toEqual({ file: '/bin/sh', args: ['-c', 'echo hi && ls'] });
  });

  it('names cmd.exe /d /s /c on Windows', () => {
    expect(shellInvocation('dir & ver', { platform: 'win32', env: { COMSPEC: 'C:\\W\\cmd.exe' } })).toEqual({
      file: 'C:\\W\\cmd.exe',
      args: ['/d', '/s', '/c', '"dir & ver"'],
      windowsVerbatimArguments: true,
    });
  });

  it('runs a real shell line', () => {
    const plan = shellInvocation('echo one&& echo two');
    const r = cp.spawnSync(plan.file, plan.args, { encoding: 'utf8', windowsVerbatimArguments: plan.windowsVerbatimArguments });
    expect(r.status).toBe(0);
    expect(r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).toEqual(['one', 'two']);
  });
});

describe.runIf(process.platform === 'win32')('resolveSpawn on Windows (real cmd.exe)', () => {
  it('passes every nasty argument through an npm-style .cmd shim unchanged', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk spawn ('));
    try {
      fs.writeFileSync(path.join(dir, 'echoargs.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
      // Same shape as npm's cmd-shim: forwards %* to node.
      fs.writeFileSync(path.join(dir, 'echoargs.cmd'), '@"' + process.execPath + '" "%~dp0echoargs.js" %*\r\n');
      const env = { ...process.env, PATH: `${dir};${process.env.PATH ?? ''}` };
      const plan = resolveSpawn('echoargs', NASTY, { env });
      expect(plan.windowsVerbatimArguments).toBe(true);
      const r = cp.spawnSync(plan.file, plan.args, { encoding: 'utf8', env, windowsVerbatimArguments: true });
      expect(r.stderr).toBe('');
      expect(r.stdout).not.toMatch(/PWNED/);
      expect(JSON.parse(r.stdout)).toEqual(NASTY);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('spawns a native exe (node) directly with argv intact', () => {
    const plan = resolveSpawn('node', ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...NASTY]);
    expect(plan.windowsVerbatimArguments).toBeUndefined();
    expect(plan.file.toLowerCase().endsWith('node.exe')).toBe(true);
    const r = cp.spawnSync(plan.file, plan.args, { encoding: 'utf8' });
    expect(JSON.parse(r.stdout)).toEqual(NASTY);
  });
});
