/**
 * run_command / watch_command spawn without a shell on every OS: shell
 * metacharacters in the model's arguments reach the program as plain bytes
 * and never start a second command. (On Windows the .cmd shim path is
 * covered by host-kit's spawnCommand tests, which run there in CI.)
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CliToolExecutionContext } from '../src/cliToolContext';

const ARGS = ['a&b', 'x" & echo PWNED>pwned.txt & "', '$(echo PWNED>pwned.txt)', '`id`', '%PATH%', 'pipe|gt>lt<', ';', ''];
const PRINT = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';

describe('CliToolExecutionContext spawns without a shell', () => {
  it('runCommand passes metacharacter arguments verbatim', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-noshell-'));
    try {
      const ctx = new CliToolExecutionContext(dir);
      const r = await ctx.runCommand(process.execPath, ['-e', PRINT, ...ARGS], dir);
      expect(r.exitCode).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual(ARGS);
      expect(fs.existsSync(path.join(dir, 'pwned.txt'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('watchCommand passes metacharacter arguments verbatim', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-noshell-'));
    try {
      const ctx = new CliToolExecutionContext(dir);
      const r = await ctx.watchCommand(process.execPath, ['-e', PRINT, ...ARGS], dir, 5000);
      expect(JSON.parse(r.stdout)).toEqual(ARGS);
      expect(fs.existsSync(path.join(dir, 'pwned.txt'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
