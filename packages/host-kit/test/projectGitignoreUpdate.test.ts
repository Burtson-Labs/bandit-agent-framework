/**
 * A project that has the list an older version wrote gets the present one.
 * Anything else that is there stays as it is, byte for byte.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROJECT_GITIGNORE,
  mkdirInProjectBandit,
  mkdirInProjectBanditSync,
} from '../src/projectDir';

/** host-kit 0.4.73 to 0.4.98, CLI 1.7.501 on, extension 1.7.455 on, Stealth IDE 0.2.143 on. */
const EARLIER = `# Written by Bandit when it created this folder. Bandit never overwrites
# this file; edit or delete it as you like.
# Per-user logs and local state. They can contain prompts, tool arguments
# and excerpts of file contents, so they are kept out of git.
turns/
checkpoints/
sessions/
backups/
artifacts/
tmp/
cache/
pastes/
graph-run.json
*.log
*.local.json
`;

describe.each([
  ['mkdirInProjectBandit', mkdirInProjectBandit],
  ['mkdirInProjectBanditSync', mkdirInProjectBanditSync],
])('%s in a project with a .gitignore from before', (_, make) => {
  let root: string;
  let file: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-update-'));
    file = path.join(root, '.bandit', '.gitignore');
    fs.mkdirSync(path.join(root, '.bandit', 'turns'), { recursive: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  });
  /** A turn, as openTurnLog begins it: the folder is there. */
  const use = () => make(root, path.join(root, '.bandit', 'turns'));
  const names = () => fs.readdirSync(path.join(root, '.bandit')).sort();

  it('replaces the list an older version wrote', async () => {
    fs.writeFileSync(file, EARLIER);
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe(PROJECT_GITIGNORE);
    expect(names()).toEqual(['.gitignore', 'turns']);
  });

  // A checkout with core.autocrlf, the usual choice of Git for Windows.
  it('replaces it with Windows line ends too, and keeps those', async () => {
    fs.writeFileSync(file, EARLIER.replace(/\n/g, '\r\n'));
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe(PROJECT_GITIGNORE.replace(/\n/g, '\r\n'));
    expect(names()).toEqual(['.gitignore', 'turns']);
  });

  it.each([
    ['one line more', `${EARLIER}mine/\n`],
    ['one line less', EARLIER.replace('turns/\n', '')],
    ['another line in a line’s place', EARLIER.replace('tmp/', 'tmq/')],
    ['no last line break', EARLIER.slice(0, -1)],
    ['a Windows line end in one place only', EARLIER.replace('\n', '\r\n')],
    ['Windows line ends and an edit', `${EARLIER}mine/\n`.replace(/\n/g, '\r\n')],
    ['the present list with Windows line ends', PROJECT_GITIGNORE.replace(/\n/g, '\r\n')],
    ['a byte order mark', `\uFEFF${EARLIER}`],
    ['nothing in it', ''],
    ['the present list', PROJECT_GITIGNORE],
  ])('keeps a file with %s', async (__, text) => {
    fs.writeFileSync(file, text);
    const before = fs.statSync(file);
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(fs.statSync(file).ino).toBe(before.ino);
  });

  it('looks once in a session', async () => {
    await use();
    fs.writeFileSync(file, EARLIER);
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe(EARLIER);
  });

  it.runIf(process.platform !== 'win32')('does not bring back a file that was deleted', async () => {
    await use();
    expect(names()).toEqual(['turns']);
  });

  it.runIf(process.platform !== 'win32')('keeps the permissions', async () => {
    fs.writeFileSync(file, EARLIER);
    fs.chmodSync(file, 0o640);
    await use();
    expect(fs.statSync(file).mode & 0o777).toBe(0o640);
    expect(fs.readFileSync(file, 'utf8')).toBe(PROJECT_GITIGNORE);
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'leaves a read-only file alone',
    async () => {
      fs.writeFileSync(file, EARLIER, { mode: 0o444 });
      await use();
      expect(fs.readFileSync(file, 'utf8')).toBe(EARLIER);
    },
  );

  it.runIf(process.platform !== 'win32')('leaves links alone', async () => {
    const target = path.join(root, 'target');
    fs.writeFileSync(target, EARLIER);
    fs.symlinkSync(target, file);
    await use();
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe(EARLIER);
  });

  it.runIf(process.platform !== 'win32')('leaves a .bandit alone that is a link', async () => {
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(file, EARLIER);
    fs.symlinkSync(path.join(root, '.bandit'), path.join(project, '.bandit'));
    await make(project, path.join(project, '.bandit', 'turns'));
    expect(fs.readFileSync(file, 'utf8')).toBe(EARLIER);
  });

  it('leaves a file alone that has a second name', async () => {
    fs.writeFileSync(file, EARLIER);
    fs.linkSync(file, path.join(root, 'second'));
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe(EARLIER);
  });

  it('keeps an edit that lands while it works', async () => {
    fs.writeFileSync(file, EARLIER);
    const write = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
      write(...args);
      write(file, 'mine\n');
    });
    syncBuiltinESMExports();
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe('mine\n');
    expect(names()).toEqual(['.gitignore', 'turns']);
  });

  it('leaves the old list whole when the exchange fails', async () => {
    fs.writeFileSync(file, EARLIER);
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('held'), { code: 'EPERM' });
    });
    syncBuiltinESMExports();
    await use();
    expect(fs.readFileSync(file, 'utf8')).toBe(EARLIER);
    expect(names()).toEqual(['.gitignore', 'turns']);
  });
});

it('a changed list needs the one before it among EARLIER_LISTS', () => {
  // Put the old value of this hash there, and an EARLIER text here to test it.
  expect(createHash('sha256').update(PROJECT_GITIGNORE).digest('hex')).toBe(
    '015ac257b10b04449f1a95f6894cd8da85f46577d4e84d304a41bf7a510175a4');
});
