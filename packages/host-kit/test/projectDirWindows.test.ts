/**
 * .bandit/.gitignore on Windows. Up to 0.4.98 it was never written there, so
 * the turn logs, which hold prompts, showed in `git status`: a recursive mkdir
 * names the first folder it made as `\\?\W:\repo\.bandit`, and that was
 * compared with `W:\repo\.bandit`. The Windows cases run on any system: the
 * platform and the file system are simulated.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROJECT_GITIGNORE,
  ensureProjectGitignore,
  mkdirInProjectBandit,
  mkdirInProjectBanditSync,
} from '../src/projectDir';

type Make = (root: string, dir: string) => Promise<void> | void;
const MAKE: Array<[string, Make]> = [
  ['mkdirInProjectBandit', mkdirInProjectBandit],
  ['mkdirInProjectBanditSync', mkdirInProjectBanditSync],
];

let n = 0;

// projectDir.ts reads `import * as fs`; the sync makes that see the spies.
afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

describe.each(MAKE)('%s on Windows', (_, make) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let written: string[];
  /** What exists: "link" and "folder" by plain path. */
  let disk: Record<string, 'folder' | 'link' | 'file'>;
  let made: string | undefined;

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    written = [];
    disk = {};
    const write = (file: unknown, _text: unknown, options: unknown) => {
      expect(options).toMatchObject({ flag: 'wx' });
      written.push(String(file));
    };
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => made);
    vi.spyOn(fs.promises, 'mkdir').mockImplementation(async () => made);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(write);
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args) => write(...args));
    vi.spyOn(fs, 'lstatSync').mockImplementation(((file: unknown) => {
      const kind = disk[String(file)] ?? (/\.bandit$/.test(String(file)) ? 'folder' : undefined);
      return (
        kind && { isDirectory: () => kind === 'folder', isSymbolicLink: () => kind === 'link' }
      );
    }) as never);
    syncBuiltinESMExports();
  });
  afterEach(() => void Object.defineProperty(process, 'platform', platform));

  /** A project of its own: a session looks at each one once. */
  const repo = (base = 'W:\\work') => `${base}\\repo${++n}`;
  const run = async (root: string, first: string | undefined, dir = `${root}\\.bandit\\turns`) => {
    made = first;
    await make(root, dir);
    return written;
  };
  /** The project was looked at before in this session. */
  const seen = async (root: string) => {
    await run(root, undefined);
    written.length = 0;
  };

  it.each<[string, (root: string) => string]>([
    ['the plain path', (r) => `${r}\\.bandit`],
    ['an extended-length path', (r) => `\\\\?\\${r}\\.bandit`],
    ['a device path', (r) => `\\\\.\\${r}\\.bandit`],
    ['a top-level folder', (r) => `\\\\?\\${r}\\.bandit\\turns`],
    ['a trailing backslash', (r) => `\\\\?\\${r}\\.bandit\\`],
    ['forward slashes', (r) => `//?/${r.replace(/\\/g, '/')}/.bandit/turns/`],
    ['another case of the drive letter', (r) => `\\\\?\\w${r.slice(1)}\\.bandit`],
  ])('writes .bandit/.gitignore when mkdir gives back %s', async (__, first) => {
    const root = repo();
    await seen(root);
    expect(await run(root, first(root))).toEqual([`${root}\\.bandit\\.gitignore`]);
  });

  it.each([
    ['\\\\?\\UNC\\server\\share', '\\\\server\\share'],
    ['\\\\?\\unc\\SERVER\\share', '\\\\server\\share'],
    ['//?/UNC/server/share', '\\\\server\\share'],
  ])('the same on a network share (%s)', async (first, base) => {
    const root = repo(base);
    await seen(root);
    const name = root.slice(base.length);
    expect(await run(root, `${first}${name}\\.bandit`)).toEqual([`${root}\\.bandit\\.gitignore`]);
  });

  it.each([
    ['with forward slashes', (r: string) => r.replace(/\\/g, '/')],
    ['with a trailing separator', (r: string) => `${r}\\`],
    ['with the prefix', (r: string) => `\\\\?\\${r}`],
  ])('the same for a project folder given %s', async (__, given) => {
    const root = repo();
    await seen(given(root));
    const files = await run(given(root), `\\\\?\\${root}\\.bandit`);
    expect(files.map((file) => file.replace('\\\\?\\', ''))).toEqual([
      `${root}\\.bandit\\.gitignore`,
    ]);
  });

  it.each<[string, (root: string) => string | undefined]>([
    ['nothing new', () => undefined],
    ['a deeper folder', (r) => `\\\\?\\${r}\\.bandit\\checkpoints\\t1`],
    ['a folder beside .bandit', (r) => `\\\\?\\${r}\\.bandit2`],
    ['the folder of another project', (r) => `\\\\?\\${r}x\\.bandit`],
    ['the same path on another drive', (r) => `\\\\?\\X${r.slice(1)}\\.bandit`],
    ['the same path on a share', (r) => `\\\\?\\UNC\\w\\${r.slice(3)}\\.bandit`],
  ])('writes nothing when mkdir made %s', async (__, first) => {
    const root = repo();
    await seen(root);
    expect(await run(root, first(root))).toEqual([]);
  });

  it('a project that an older version left without it gets it, once in a session', async () => {
    const root = repo();
    expect(await run(root, undefined)).toEqual([`${root}\\.bandit\\.gitignore`]);
    await run(root, undefined);
    await run(`w${root.slice(1)}\\`, undefined);
    expect(written).toHaveLength(1);
  });

  it.each(['file', 'link'] as const)('leaves a .gitignore alone that is a %s', async (kind) => {
    const root = repo();
    disk[`${root}\\.bandit\\.gitignore`] = kind;
    expect(await run(root, `\\\\?\\${root}\\.bandit\\turns`)).toEqual([]);
  });

  it('writes nothing through a .bandit that is a link or a junction', async () => {
    const root = repo();
    disk[`${root}\\.bandit`] = 'link';
    expect(await run(root, `\\\\?\\${root}\\.bandit\\turns`)).toEqual([]);
  });
});

describe.each(MAKE)('%s on this computer', (_, make) => {
  let root: string;
  beforeEach(() => void (root = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-gitignore-'))));
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...names: string[]) => path.join(root, ...names);

  it('writes it with the folder, and never over a file that is there', async () => {
    await make(root, at('.bandit', 'turns'));
    expect(fs.readFileSync(at('.bandit', '.gitignore'), 'utf8')).toBe(PROJECT_GITIGNORE);
    fs.writeFileSync(at('.bandit', '.gitignore'), '');
    await make(root, at('.bandit', 'tmp'));
    expect(fs.readFileSync(at('.bandit', '.gitignore'), 'utf8')).toBe('');
  });

  it.runIf(process.platform !== 'win32')('a folder that was there keeps it away', async () => {
    fs.mkdirSync(at('.bandit', 'turns'), { recursive: true });
    await make(root, at('.bandit', 'turns', 'x'));
    expect(fs.existsSync(at('.bandit', '.gitignore'))).toBe(false);
  });

  it('writes it when the project folder itself is new', async () => {
    await make(at('new'), at('new', '.bandit', 'turns'));
    expect(fs.existsSync(at('new', '.bandit', '.gitignore'))).toBe(true);
  });

  it.runIf(process.platform !== 'win32')('a deeper folder does not bring it back', async () => {
    await make(root, at('.bandit', 'checkpoints', 't1'));
    fs.rmSync(at('.bandit', '.gitignore'));
    await make(root, at('.bandit', 'checkpoints', 't2'));
    expect(fs.existsSync(at('.bandit', '.gitignore'))).toBe(false);
  });

  it('follows no link out of the project', async () => {
    fs.mkdirSync(at('elsewhere'));
    fs.mkdirSync(at('project'));
    fs.symlinkSync(at('elsewhere'), at('project', '.bandit'), 'junction');
    await make(at('project'), at('project', '.bandit', 'turns'));
    expect(fs.readdirSync(at('elsewhere'))).toEqual(['turns']);
  });

  it.runIf(process.platform !== 'win32')('writes through no link named .gitignore', async () => {
    fs.mkdirSync(at('.bandit'));
    fs.symlinkSync(at('target'), at('.bandit', '.gitignore'));
    await make(root, at('.bandit', 'turns'));
    expect(fs.existsSync(at('target'))).toBe(false);
  });
});

describe('ensureProjectGitignore', () => {
  let root: string;
  beforeEach(() => void (root = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-gitignore-'))));
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('says whether it wrote the file', async () => {
    expect(await ensureProjectGitignore(root)).toBe(false);
    fs.mkdirSync(path.join(root, '.bandit'));
    expect(await ensureProjectGitignore(root)).toBe(true);
    expect(await ensureProjectGitignore(root)).toBe(false);
  });

  it('writes nothing through a .bandit that is a link', async () => {
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, '.bandit'), 'junction');
    expect(await ensureProjectGitignore(root)).toBe(false);
    expect(fs.readdirSync(path.join(root, 'elsewhere'))).toEqual([]);
  });
});
