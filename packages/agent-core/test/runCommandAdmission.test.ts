/**
 * run_command admission (2026-11-29): which programs run, who admits the
 * rest, and what the model is told instead of "not in the allow-list".
 *
 * Overnight 2026-11-28/29 the CLI's permission card approved `ssh …` twice
 * and the tool still refused it: the hardcoded list was the only check, so an
 * approval, a session grant and a settings rule all changed nothing. Pipes
 * and `&&` produced seven more cards for commands that cannot run without a
 * shell. The contracts below pin the replacement.
 */
import { describe, expect, it } from 'vitest';
import {
  applyOutputFilters,
  commandBaseName,
  FORBIDDEN_COMMANDS,
  forbiddenCommandReason,
  isBuiltinCommand,
  parseOutputFilters,
  runCommandRefusal,
  runCommandTool,
  shellOperatorRefusal,
  watchCommandTool
} from '../src/tools/core-tools';
import type { ToolExecutionContext } from '../src/tools/tool-types';

function ctxWith(
  calls: Array<{ cmd: string; args: string[] }>,
  extra: Partial<ToolExecutionContext> = {},
  stdout = 'ok'
): ToolExecutionContext {
  return {
    workspaceRoot: '/ws',
    async readFile() { throw new Error('ENOENT'); },
    async writeFile() {},
    async listFiles() { return []; },
    async searchCode() { return ''; },
    async runCommand(cmd: string, args: string[]) {
      calls.push({ cmd, args });
      return { stdout, stderr: '', exitCode: 0 };
    },
    ...extra
  };
}

describe('built-in programs', () => {
  it('include the research-computing interpreters and Slurm', () => {
    for (const p of ['R', 'Rscript', 'julia', 'perl', 'sbatch', 'srun', 'squeue', 'sacct', 'sinfo', 'scancel', 'scontrol']) {
      expect(isBuiltinCommand(p), p).toBe(true);
    }
    expect(isBuiltinCommand('/usr/local/bin/Rscript')).toBe(true);
    expect(isBuiltinCommand('git.exe')).toBe(true);
    expect(commandBaseName('C:\\Program Files\\Git\\git.exe')).toBe('git');
  });

  it('do not include ssh, rsync or ffmpeg — those need the host', () => {
    for (const p of ['ssh', 'rsync', 'ffmpeg', 'scp']) {expect(isBuiltinCommand(p), p).toBe(false);}
  });

  it('runs an R script inside the built-in set without any host hook', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const r = await runCommandTool.execute({ cmd: 'Rscript', args: 'tests/run_tests.R' }, ctxWith(calls));
    expect(r.isError).toBeFalsy();
    expect(calls).toEqual([{ cmd: 'Rscript', args: ['tests/run_tests.R'] }]);
  });
});

describe('forbidden programs never run, approvals included', () => {
  it('names shells, privilege escalation and rm', () => {
    for (const p of ['bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd', 'sudo', 'su', 'doas', 'rm', 'unlink']) {
      expect(FORBIDDEN_COMMANDS.has(p), p).toBe(true);
      expect(forbiddenCommandReason(p), p).toBeTruthy();
    }
    expect(forbiddenCommandReason('git')).toBeNull();
    expect(forbiddenCommandReason('ssh')).toBeNull();
  });

  it('refuses `sh -c` even when the host would admit everything', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const ctx = ctxWith(calls, { commandAllowed: () => true });
    const r = await runCommandTool.execute({ cmd: 'sh', args: '-c "ps aux | grep node"' }, ctx);
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/shell interpreter/);
    expect(r.output).toMatch(/grep\/head\/tail params/);
    expect(calls).toHaveLength(0);
  });

  it('refuses sudo with the shared-host guidance and rm with the dedicated tool', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const sudo = await runCommandTool.execute({ cmd: 'sudo', args: 'fuser -k 8766/tcp' }, ctxWith(calls, { commandAllowed: () => true }));
    expect(sudo.isError).toBe(true);
    expect(sudo.output).toMatch(/privilege escalation/);
    expect(sudo.output).toMatch(/shared or remote host/);
    const rm = await runCommandTool.execute({ cmd: 'rm', args: '-f x.txt' }, ctxWith(calls, { commandAllowed: () => true }));
    expect(rm.isError).toBe(true);
    expect(rm.output).toMatch(/delete_file/);
    expect(calls).toHaveLength(0);
  });
});

describe('shell operators are refused before anything runs', () => {
  it('recognizes standalone operator tokens only', () => {
    expect(shellOperatorRefusal(['aux', '|', 'grep', 'node'])).toMatch(/grep="<regex>"/);
    expect(shellOperatorRefusal(['status', '&&', 'git', 'log'])).toMatch(/one run_command call per program/);
    expect(shellOperatorRefusal(['show', 'HEAD:x', '>', '/tmp/x'])).toMatch(/write_file/);
    expect(shellOperatorRefusal(['-E', 'a|b', 'file.txt'])).toBeNull();
    expect(shellOperatorRefusal(['-c', 'import sys; print(1)'])).toBeNull();
    // find's -exec list ends with a literal `;` or `+`.
    expect(shellOperatorRefusal(['.', '-exec', 'rm', '{}', ';'], 'find')).toBeNull();
    expect(shellOperatorRefusal(['.', '-exec', 'rm', '{}', ';'], 'ls')).toMatch(/NO shell/);
  });

  it('does not spawn a piped command and points at the filter params', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const r = await runCommandTool.execute({ cmd: 'ps', args: 'aux | grep ollama' }, ctxWith(calls));
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/ONE program with NO shell/);
    expect(calls).toHaveLength(0);
  });

  it('applies to watch_command too', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const r = await watchCommandTool.execute({ cmd: 'npm', args: 'run dev 2>&1' }, ctxWith(calls));
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/NO shell/);
    expect(calls).toHaveLength(0);
  });
});

describe('the host admits programs that are not built in', () => {
  it('runs ssh when ctx.commandAllowed says yes, with the argv the host saw', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const seen: Array<{ base: string; argv: string[] }> = [];
    const ctx = ctxWith(calls, {
      commandAllowed: (base, argv) => {
        seen.push({ base, argv });
        return base === 'ssh';
      }
    });
    const r = await runCommandTool.execute(
      { cmd: 'ssh', args: '-S /Users/mark/.ssh/son-of-anton.sock -o ConnectTimeout=8 mburtson@192.168.1.2 echo ok' },
      ctx
    );
    expect(r.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe('ssh');
    expect(seen[0].base).toBe('ssh');
    expect(seen[0].argv.slice(0, 3)).toEqual(['ssh', '-S', '/Users/mark/.ssh/son-of-anton.sock']);
  });

  it('refuses when the host says no, without an "allow-list" and without "retry"', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const r = await runCommandTool.execute({ cmd: 'ssh', args: 'host echo ok' }, ctxWith(calls, { commandAllowed: () => false }));
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
    expect(r.output).not.toMatch(/allow-list/);
    expect(r.output).toMatch(/not one of run_command's built-in programs/);
    expect(r.output).toMatch(/run_command:ssh\*/);
    expect(r.output).toMatch(/bandit config add permissions\.allow/);
    expect(r.output).toMatch(/Do not retry the same call/);
  });

  it('keeps the old behaviour for hosts without the hook', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const r = await runCommandTool.execute({ cmd: 'ffmpeg', args: '-i a.mp4 b.mp4' }, ctxWith(calls));
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/brew install ffmpeg/);
    expect(calls).toHaveLength(0);
  });

  it('runCommandRefusal (workspace skills, watch_command) honours the hook and the forbidden set', () => {
    expect(runCommandRefusal('ssh', ['host'])).toMatch(/built-in programs/);
    expect(runCommandRefusal('ssh', ['host'], { commandAllowed: () => true })).toBeNull();
    expect(runCommandRefusal('bash', ['-c', 'x'], { commandAllowed: () => true })).toMatch(/shell interpreter/);
    expect(runCommandRefusal('git', ['log', '|', 'head'], { commandAllowed: () => true })).toMatch(/NO shell/);
    expect(runCommandRefusal('git', ['status'])).toBeNull();
  });

  it('watch_command admits a host-approved program', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const ctx: ToolExecutionContext = {
      ...ctxWith(calls, { commandAllowed: (b) => b === 'hugo' }),
      async watchCommand(cmd, args) {
        calls.push({ cmd, args });
        return { stdout: 'serving', stderr: '', exitCode: null, endedEarly: false };
      }
    };
    const r = await watchCommandTool.execute({ cmd: 'hugo', args: 'server', duration_seconds: '1' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(calls).toEqual([{ cmd: 'hugo', args: ['server'] }]);
  });
});

describe('in-process output filters (the no-shell pipe)', () => {
  it('parses grep/head/tail and rejects bad values before running', async () => {
    expect(parseOutputFilters({ grep: 'err(or)?', head: '3' })).toMatchObject({ head: 3 });
    expect(parseOutputFilters({ grep: '(?i)failed' })).toMatchObject({ grep: /failed/i });
    expect(parseOutputFilters({ tail: 'twenty' })).toMatchObject({ error: expect.stringMatching(/tail param/) });
    expect(parseOutputFilters({ grep: '(' })).toMatchObject({ error: expect.stringMatching(/not a valid regular expression/) });
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const r = await runCommandTool.execute({ cmd: 'ls', args: '-la', tail: 'x' }, ctxWith(calls));
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('applies grep, then head, then tail, and says what it kept', () => {
    const out = applyOutputFilters('a1\nb2\na3\na4\nb5\na6\n', { grep: /^a/, head: 3, tail: 2 });
    expect(out.text).toBe('a3\na4');
    expect(out.note).toContain('2 of 6 lines');
  });

  it('filters stdout only and labels it in the result', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const stdout = ['USER PID CMD', 'mark 1 ollama serve', 'mark 2 node bench', 'mark 3 ollama runner'].join('\n');
    const r = await runCommandTool.execute({ cmd: 'ps', args: 'aux', grep: 'ollama' }, ctxWith(calls, {}, stdout));
    expect(r.isError).toBeFalsy();
    expect(r.output).toContain('stdout (filtered: grep ollama → 2 of 4 lines):');
    expect(r.output).toContain('mark 1 ollama serve');
    expect(r.output).not.toContain('node bench');
    expect(calls).toEqual([{ cmd: 'ps', args: ['aux'] }]);
  });
});

describe('args as a JSON array', () => {
  it('passes array elements through untouched, spaces included', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    await runCommandTool.execute({ cmd: 'git', args: '["commit", "-m", "two words here"]' }, ctxWith(calls));
    expect(calls).toEqual([{ cmd: 'git', args: ['commit', '-m', 'two words here'] }]);
  });
});
