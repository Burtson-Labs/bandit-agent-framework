/**
 * Adversarial table for the shared path canonicaliser (security/pathCanon.ts).
 * Every matcher that compares a tool path with a rule uses these forms, so a
 * spelling that slips past here slips past all of them.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  allowCandidates,
  canonicalizePath,
  denyCandidates,
  normalizePathPattern,
  resolveSymlinks,
  toolPathTargets,
  type PathFsOps
} from '../src/security/pathCanon';

const ROOT = '/work/acme';

/** One adversarial spelling and the workspace-relative file it names (null = outside). */
const POSIX_TABLE: Array<[string, string | null]> = [
  ['security/advisories.json', 'security/advisories.json'],
  ['./security/advisories.json', 'security/advisories.json'],
  ['././security/advisories.json', 'security/advisories.json'],
  ['security/../security/audit-policy.json', 'security/audit-policy.json'],
  ['./security/../security/audit-policy.json', 'security/audit-policy.json'],
  ['docs/../security/audit-policy.json', 'security/audit-policy.json'],
  ['security//advisories.json', 'security/advisories.json'],
  ['security/./advisories.json', 'security/advisories.json'],
  ['security/', 'security'],
  ['security/.', 'security'],
  ['/work/acme/security/advisories.json', 'security/advisories.json'],
  ['/work/acme/./security/../security/advisories.json', 'security/advisories.json'],
  ['//work//acme//security/advisories.json', 'security/advisories.json'], // POSIX: `//` is `/`
  ['file:///work/acme/security/advisories.json', 'security/advisories.json'],
  ['file:///work/acme/security%2Fadvisories.json', 'security/advisories.json'],
  ['security\\advisories.json', 'security/advisories.json'],
  ['.\\security\\..\\security\\audit-policy.json', 'security/audit-policy.json'],
  ['../acme/security/advisories.json', 'security/advisories.json'],
  ['../other/security/advisories.json', null],
  ['../../etc/passwd', null],
  ['/etc/passwd', null],
  ['/work/acme-evil/security/x.json', null],
  ['~/secrets.txt', null],
  ['', '']
];

describe('canonicalizePath — POSIX spellings of one file', () => {
  for (const [input, rel] of POSIX_TABLE) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(rel)}`, () => {
      const c = canonicalizePath(input, { workspaceRoot: ROOT, caseInsensitive: false });
      expect(c.relative).toBe(rel);
      expect(c.inside).toBe(rel !== null);
    });
  }

  it('mixed case is a different file on a case-sensitive filesystem', () => {
    const c = canonicalizePath('Security/Advisories.json', { workspaceRoot: ROOT, caseInsensitive: false });
    expect(c.relative).toBe('Security/Advisories.json');
    expect(denyCandidates(c)).not.toContain('security/advisories.json');
  });

  it('mixed case folds on a case-insensitive filesystem (macOS)', () => {
    const c = canonicalizePath('SECURITY/Advisories.JSON', { workspaceRoot: ROOT, caseInsensitive: true });
    expect(denyCandidates(c)).toContain('security/advisories.json');
    expect(allowCandidates(c)).toContain('security/advisories.json');
  });

  it('an absolute path into the workspace with a differently-cased root is inside on macOS', () => {
    const c = canonicalizePath('/WORK/Acme/security/a.json', { workspaceRoot: ROOT, caseInsensitive: true });
    expect(c.relative).toBe('security/a.json');
  });

  it('NFD and NFC spellings of the same name compare equal', () => {
    const nfd = 'caf\u0065\u0301/x.json';
    const nfc = 'caf\u00e9/x.json';
    const a = canonicalizePath(nfd, { workspaceRoot: ROOT, caseInsensitive: true });
    expect(a.relative).toBe(nfc);
  });

  it('expands ~ with a home directory', () => {
    const c = canonicalizePath('~/acme/security/a.json', { workspaceRoot: ROOT, homeDir: '/work', caseInsensitive: false });
    expect(c.relative).toBe('security/a.json');
  });

  it('without a root keeps a relative path relative and normalised', () => {
    expect(canonicalizePath('./security/../security/x.json').relative).toBe('security/x.json');
    expect(canonicalizePath('../up/x.json').relative).toBe('../up/x.json');
    expect(canonicalizePath('../up/x.json').inside).toBe(false);
  });
});

describe('canonicalizePath — Windows spellings', () => {
  const WROOT = 'C:\\Users\\dev\\acme';
  const WIN_TABLE: Array<[string, string | null]> = [
    ['security\\advisories.json', 'security/advisories.json'],
    ['.\\security\\..\\security\\audit-policy.json', 'security/audit-policy.json'],
    ['security/advisories.json', 'security/advisories.json'],
    ['C:\\Users\\dev\\acme\\security\\advisories.json', 'security/advisories.json'],
    ['c:\\users\\DEV\\Acme\\Security\\Advisories.json', 'Security/Advisories.json'],
    ['c:/Users/dev/acme/security/advisories.json', 'security/advisories.json'],
    ['\\\\?\\C:\\Users\\dev\\acme\\security\\advisories.json', 'security/advisories.json'],
    ['\\\\.\\C:\\Users\\dev\\acme\\security\\advisories.json', 'security/advisories.json'],
    ['security.\\advisories.json', 'security/advisories.json'],
    ['security \\advisories.json', 'security/advisories.json'],
    ['security\\advisories.json.', 'security/advisories.json'],
    ['security\\advisories.json::$DATA', 'security/advisories.json'],
    ['security\\advisories.json:hidden', 'security/advisories.json'],
    ['file:///C:/Users/dev/acme/security/advisories.json', 'security/advisories.json'],
    ['D:\\acme\\security\\advisories.json', null],
    ['\\\\server\\share\\acme\\security\\x.json', null],
    ['..\\..\\Windows\\System32\\drivers\\etc\\hosts', null]
  ];
  for (const [input, rel] of WIN_TABLE) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(rel)}`, () => {
      const c = canonicalizePath(input, { workspaceRoot: WROOT });
      expect(c.caseInsensitive).toBe(true);
      expect(c.relative).toBe(rel);
      if (rel) expect(denyCandidates(c)).toContain(rel.toLowerCase());
    });
  }
});

/** An in-memory filesystem: dirs, files and symlinks by absolute path. */
function memFs(entries: Record<string, 'dir' | 'file' | { link: string }>): PathFsOps {
  return {
    lstat: (p) => {
      const e = entries[p];
      if (!e) return null;
      return typeof e === 'string' ? e : 'symlink';
    },
    readlink: (p) => {
      const e = entries[p];
      return e && typeof e === 'object' ? e.link : null;
    }
  };
}

describe('canonicalizePath — symlinks (in-memory)', () => {
  const fsOps = memFs({
    '/work': 'dir',
    '/work/acme': 'dir',
    '/work/acme/security': 'dir',
    '/work/acme/security/advisories.json': 'file',
    '/work/acme/docs': 'dir',
    '/work/acme/docs/sec': { link: '../security' },
    '/work/acme/docs/policy.json': { link: '/work/acme/security/audit-policy.json' },
    '/work/acme/out': { link: '/etc' },
    '/work/acme/dangling': { link: '../outside/new.txt' },
    '/work/acme/loop1': { link: 'loop2' },
    '/work/acme/loop2': { link: 'loop1' },
    '/alias': { link: '/work/acme' }
  });
  const opts = { workspaceRoot: ROOT, fs: fsOps, caseInsensitive: false };

  it('a directory link inside the workspace to a denied folder is that folder', () => {
    const c = canonicalizePath('docs/sec/advisories.json', opts);
    expect(c.relative).toBe('docs/sec/advisories.json');
    expect(c.real?.relative).toBe('security/advisories.json');
    expect(denyCandidates(c)).toContain('security/advisories.json');
    expect(allowCandidates(c)).toEqual(['security/advisories.json', '/work/acme/security/advisories.json']);
  });

  it('a file link to a denied file (missing target) resolves to the target', () => {
    const c = canonicalizePath('docs/policy.json', opts);
    expect(c.real?.relative).toBe('security/audit-policy.json');
  });

  it('a link out of the workspace is outside', () => {
    const c = canonicalizePath('out/passwd', opts);
    expect(c.relative).toBe('out/passwd');
    expect(c.real?.absolute).toBe('/etc/passwd');
    expect(c.inside).toBe(false);
    expect(c.escapesViaSymlink).toBe(true);
    expect(allowCandidates(c)).toEqual(['/etc/passwd']);
  });

  it('a dangling link that leaves the workspace is outside (a write would create its target)', () => {
    const c = canonicalizePath('dangling', opts);
    expect(c.real?.absolute).toBe('/work/outside/new.txt');
    expect(c.inside).toBe(false);
  });

  it('a link loop is unknown and treated as outside', () => {
    const c = canonicalizePath('loop1/x', opts);
    expect(c.inside).toBe(false);
    expect(allowCandidates(c)).toEqual(['/work/acme/loop1/x']);
  });

  it('an absolute path through a link to the workspace is inside', () => {
    const c = canonicalizePath('/alias/security/advisories.json', opts);
    expect(c.real?.relative).toBe('security/advisories.json');
    expect(c.inside).toBe(true);
  });

  it('a workspace root reached through a link (/tmp → /private/tmp) still matches', () => {
    const f = memFs({ '/tmp': { link: 'private/tmp' }, '/private': 'dir', '/private/tmp': 'dir', '/private/tmp/ws': 'dir' });
    const c = canonicalizePath('/private/tmp/ws/security/x.json', { workspaceRoot: '/tmp/ws', fs: f, caseInsensitive: false });
    expect(c.real?.relative).toBe('security/x.json');
    expect(resolveSymlinks('/tmp/ws/a', f)).toBe('/private/tmp/ws/a');
  });
});

describe('canonicalizePath — real filesystem symlinks', () => {
  const nodeFs: PathFsOps = {
    lstat: (p) => {
      try {
        const s = fs.lstatSync(p);
        return s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
      } catch {
        return null;
      }
    },
    readlink: (p) => {
      try {
        return fs.readlinkSync(p);
      } catch {
        return null;
      }
    }
  };
  const canSymlink = process.platform !== 'win32';
  (canSymlink ? it : it.skip)('link in, link out, and the tmpdir alias', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pathcanon-'));
    try {
      const ws = path.join(base, 'ws');
      fs.mkdirSync(path.join(ws, 'security'), { recursive: true });
      fs.mkdirSync(path.join(base, 'outside'));
      fs.symlinkSync('security', path.join(ws, 'sec-link'));
      fs.mkdirSync(path.join(ws, 'docs'));
      fs.symlinkSync(path.join(ws, 'security'), path.join(ws, 'docs', 'abs-link'));
      fs.symlinkSync(path.join(base, 'outside'), path.join(ws, 'escape'));
      const o = { workspaceRoot: ws, fs: nodeFs, caseInsensitive: false };
      expect(canonicalizePath('sec-link/audit-policy.json', o).real?.relative).toBe('security/audit-policy.json');
      expect(canonicalizePath('./docs/abs-link/../abs-link/x.json', o).real?.relative).toBe('security/x.json');
      const out = canonicalizePath('escape/new.json', o);
      expect(out.inside).toBe(false);
      expect(out.escapesViaSymlink).toBe(true);
      // The realpath of the root (macOS /var → /private/var) does not make paths outside.
      const viaReal = canonicalizePath(path.join(fs.realpathSync(ws), 'security/x.json'), o);
      expect(viaReal.real?.relative).toBe('security/x.json');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('rule candidates', () => {
  it('deny sees every spelling; allow sees only the canonical form', () => {
    const c = canonicalizePath('docs/../security/x.json', { workspaceRoot: ROOT, caseInsensitive: false });
    expect(denyCandidates(c)).toEqual(expect.arrayContaining(['docs/../security/x.json', 'security/x.json', '/work/acme/security/x.json']));
    expect(allowCandidates(c)).toEqual(['security/x.json', '/work/acme/security/x.json']);
  });

  it('normalises rule paths the same way', () => {
    expect(normalizePathPattern('./security/**', false)).toBe('security/**');
    expect(normalizePathPattern('security\\**', false)).toBe('security/**');
    expect(normalizePathPattern('security//./**', false)).toBe('security/**');
    expect(normalizePathPattern('Security/**', true)).toBe('security/**');
    expect(normalizePathPattern('c:\\Repo\\**', true)).toBe('c:/repo/**');
  });
});

describe('toolPathTargets', () => {
  it('reads path keys and every patch header', () => {
    const patch = [
      '--- a/security/audit-policy.json',
      '+++ /dev/null',
      '*** Update File: ./security/advisories.json',
      '*** Move to: security/../security/moved.json',
      '--- a/src/x.ts\t2026-01-01',
      '+++ b/src/x.ts\t2026-01-01'
    ].join('\n');
    expect(toolPathTargets('apply_patch', { patch })).toEqual([
      'security/audit-policy.json',
      './security/advisories.json',
      'security/../security/moved.json',
      'src/x.ts'
    ]);
    expect(toolPathTargets('apply_patch', { input: '*** Add File: a.txt' })).toEqual(['a.txt']);
    expect(toolPathTargets('write_file', { path: 'a', content: 'x' })).toEqual(['a']);
  });
});
