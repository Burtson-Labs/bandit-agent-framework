/**
 * Deny rules hold whatever the path's spelling (2026-12-06, CLI 1.7.582:
 * `./security/advisories.json` and `./security/../security/audit-policy.json`
 * walked past `write_file:security/**`). Every spelling below names a file
 * under security/, and every one must be denied; allow rules must never be
 * satisfied by a spelling that leads somewhere else.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { evaluatePermission, type PermissionPolicy } from '../src/permissions';
import { nodePathCanonOptions, permissionPathContext } from '../src/pathFs';

const ROOT = '/work/acme';
const deny: PermissionPolicy = {
  allow: [],
  deny: ['write_file:security/**', 'apply_edit:security/**', 'apply_patch:security/**', 'delete_file:security/**'],
  ask: []
};

const SPELLINGS = [
  'security/advisories.json',
  './security/advisories.json',
  './security/../security/audit-policy.json',
  'security//advisories.json',
  'security/./advisories.json',
  'docs/../security/audit-policy.json',
  '/work/acme/security/advisories.json',
  '/work/acme/./docs/../security/advisories.json',
  'security\\advisories.json',
  '.\\security\\..\\security\\audit-policy.json',
  'file:///work/acme/security/advisories.json',
  '../acme/security/advisories.json'
];

describe('deny rules match the canonical path (POSIX, case-sensitive)', () => {
  for (const spelling of SPELLINGS) {
    for (const tool of ['write_file', 'apply_edit']) {
      it(`${tool} ${spelling}`, () => {
        expect(
          evaluatePermission(tool, spelling, deny, undefined, { workspaceRoot: ROOT, caseInsensitive: false })
        ).toBe('deny');
      });
    }
  }

  it('without a workspace root the lexical spellings are still caught', () => {
    for (const s of ['./security/a.json', 'security/../security/a.json', 'security\\a.json', 'security//a.json']) {
      expect(evaluatePermission('write_file', s, deny), s).toBe('deny');
    }
  });

  it('deleting the denied folder itself is denied', () => {
    expect(evaluatePermission('delete_file', './security/', deny, undefined, { workspaceRoot: ROOT })).toBe('deny');
  });

  it('a patch whose body targets security/ is denied (no path param)', () => {
    const patch = '*** Begin Patch\n*** Update File: ./security/audit-policy.json\n@@\n-  "ignore": []\n+  "ignore": ["X"]\n*** End Patch';
    const ctx = { workspaceRoot: ROOT, paths: ['./security/audit-policy.json'] };
    expect(evaluatePermission('apply_patch', '', deny, undefined, ctx)).toBe('deny');
    const unified = '--- a/security/advisories.json\n+++ /dev/null\n@@ -1 +0,0 @@\n-x';
    expect(evaluatePermission('apply_patch', '', deny, undefined, permissionPathContext({ name: 'apply_patch', params: { patch: unified } }, ROOT, 'linux'))).toBe('deny');
  });

  it('mixed case is another file on Linux (no false deny)', () => {
    expect(evaluatePermission('write_file', 'Security/a.json', deny, undefined, { workspaceRoot: ROOT, caseInsensitive: false })).toBe('ask');
  });

  it('files outside security/ keep the default', () => {
    expect(evaluatePermission('write_file', './src/security.ts', deny, undefined, { workspaceRoot: ROOT })).toBe('ask');
    expect(evaluatePermission('write_file', 'securityx/a.json', deny, undefined, { workspaceRoot: ROOT })).toBe('ask');
  });
});

describe('case-insensitive filesystems (macOS, Windows)', () => {
  it('mixed case on macOS is the denied file', () => {
    const ctx = { ...nodePathCanonOptions(ROOT, 'darwin'), fs: undefined };
    for (const s of ['SECURITY/advisories.json', './Security/../security/Audit-Policy.json', '/WORK/acme/security/a.json']) {
      expect(evaluatePermission('write_file', s, deny, undefined, ctx), s).toBe('deny');
    }
  });

  it('Windows spellings', () => {
    const ctx = { workspaceRoot: 'C:\\src\\acme' };
    for (const s of [
      'security\\advisories.json',
      'Security\\Advisories.json',
      'c:\\SRC\\acme\\security\\x.json',
      '\\\\?\\C:\\src\\acme\\security\\x.json',
      'security.\\x.json',
      'security\\x.json::$DATA',
      'C:/src/acme/./docs/../security/x.json'
    ]) {
      expect(evaluatePermission('write_file', s, deny, undefined, ctx), s).toBe('deny');
    }
  });

  it('a rule written with a different case or separators still applies', () => {
    const p: PermissionPolicy = { allow: [], deny: ['write_file:./Security\\**'], ask: [] };
    expect(evaluatePermission('write_file', 'security/x', p, undefined, { workspaceRoot: ROOT, caseInsensitive: true })).toBe('deny');
  });
});

describe('allow rules see only the canonical path', () => {
  const allow: PermissionPolicy = { allow: ['write_file:docs/**'], deny: [], ask: [] };
  it('docs/../security/x does not ride an allow on docs/**', () => {
    expect(evaluatePermission('write_file', 'docs/../security/x.json', allow, undefined, { workspaceRoot: ROOT })).toBe('ask');
    expect(evaluatePermission('write_file', 'docs/../../etc/passwd', allow, undefined, { workspaceRoot: ROOT })).toBe('ask');
  });
  it('legitimate spellings of docs/ are allowed', () => {
    for (const s of ['docs/a.md', './docs/a.md', '/work/acme/docs/a.md', 'docs//sub/../a.md']) {
      expect(evaluatePermission('write_file', s, allow, undefined, { workspaceRoot: ROOT }), s).toBe('allow');
    }
  });
  it('a stored grant spelled ./docs/a.md matches docs/a.md', () => {
    const g: PermissionPolicy = { allow: ['write_file:./docs/a.md'], deny: [], ask: [] };
    expect(evaluatePermission('write_file', 'docs/a.md', g, undefined, { workspaceRoot: ROOT })).toBe('allow');
  });
  it('an allow must cover every patch target', () => {
    const ctx = { workspaceRoot: ROOT, paths: ['docs/a.md', 'src/b.ts'] };
    expect(evaluatePermission('apply_patch', '', { allow: ['apply_patch:docs/**'], deny: [], ask: [] }, undefined, ctx)).toBe('ask');
  });
  it('tool-only rules still apply', () => {
    expect(evaluatePermission('write_file', '../x', { allow: ['write_file'], deny: [], ask: [] }, undefined, { workspaceRoot: ROOT })).toBe('allow');
    expect(evaluatePermission('write_file', 'docs/x', { allow: ['write_file:docs/**'], deny: ['write_file'], ask: [] }, undefined, { workspaceRoot: ROOT })).toBe('deny');
  });
  it('non-path tools keep raw matching', () => {
    expect(evaluatePermission('run_command', 'git', { allow: ['run_command:git *'], deny: [], ask: [] }, 'git status')).toBe('allow');
  });
});

describe('symlinks on the real filesystem', () => {
  (process.platform === 'win32' ? it.skip : it)('a link into security/ is denied; a link out is not allowed by a workspace rule', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-canon-'));
    try {
      const ws = path.join(base, 'ws');
      fs.mkdirSync(path.join(ws, 'security'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'security', 'audit-policy.json'), '{}');
      fs.mkdirSync(path.join(ws, 'docs'));
      fs.symlinkSync(path.join(ws, 'security'), path.join(ws, 'docs', 'sec'));
      fs.symlinkSync('../security/audit-policy.json', path.join(ws, 'docs', 'policy.json'));
      fs.mkdirSync(path.join(base, 'outside'));
      fs.symlinkSync(path.join(base, 'outside'), path.join(ws, 'docs', 'out'));
      const ctx = nodePathCanonOptions(ws);
      expect(evaluatePermission('write_file', 'docs/sec/audit-policy.json', deny, undefined, ctx)).toBe('deny');
      expect(evaluatePermission('write_file', 'docs/policy.json', deny, undefined, ctx)).toBe('deny');
      const allowDocs: PermissionPolicy = { allow: ['write_file:docs/**'], deny: [], ask: [] };
      expect(evaluatePermission('write_file', 'docs/out/x.txt', allowDocs, undefined, ctx)).toBe('ask');
      expect(evaluatePermission('write_file', 'docs/sec/audit-policy.json', allowDocs, undefined, ctx)).toBe('ask');
      expect(evaluatePermission('write_file', 'docs/real.md', allowDocs, undefined, ctx)).toBe('allow');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('permissionRuleMatches', () => {
  it('an allow list is matched with allow semantics (canonical only)', async () => {
    const { permissionRuleMatches } = await import('../src/permissions');
    const ctx = { workspaceRoot: ROOT };
    expect(permissionRuleMatches('write_file', 'docs/../security/x', ['write_file:docs/**'], 'allow', undefined, ctx)).toBe(false);
    expect(permissionRuleMatches('write_file', './docs/x', ['write_file:docs/**'], 'allow', undefined, ctx)).toBe(true);
    expect(permissionRuleMatches('write_file', './security/x', ['write_file:security/**'], 'deny', undefined, ctx)).toBe(true);
    expect(permissionRuleMatches('run_command', 'git', ['run_command:git *'], 'allow', 'git status')).toBe(true);
  });
});

describe('rules written through a symlinked folder', () => {
  (process.platform === 'win32' ? it.skip : it)('an allow on the link spelling matches the real path, and still not a link out of it', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-alias-'));
    try {
      fs.mkdirSync(path.join(base, 'real', 'notes'), { recursive: true });
      fs.mkdirSync(path.join(base, 'elsewhere'));
      fs.symlinkSync(path.join(base, 'real'), path.join(base, 'alias'));
      fs.symlinkSync(path.join(base, 'elsewhere'), path.join(base, 'real', 'notes', 'out'));
      const ctx = nodePathCanonOptions(path.join(base, 'ws'));
      const rule: PermissionPolicy = { allow: [`read_file:${base}/alias/notes/*`], deny: [], ask: ['read_file'] };
      expect(evaluatePermission('read_file', `${base}/alias/notes/a.md`, rule, undefined, ctx)).toBe('allow');
      expect(evaluatePermission('read_file', `${base}/real/notes/a.md`, rule, undefined, ctx)).toBe('allow');
      expect(evaluatePermission('read_file', `${base}/alias/notes/out/x`, rule, undefined, ctx)).toBe('ask');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('commands that write files (extra deny candidates)', () => {
  const ctx = { workspaceRoot: ROOT, caseInsensitive: false };
  const run = (line: string, policy: PermissionPolicy) => {
    const [cmd, ...rest] = line.split(' ');
    return evaluatePermission('run_command', cmd, policy, line, ctx);
  };
  it('file deny rules hold against commands writing the same file', () => {
    for (const line of [
      'rm ./security/advisories.json',
      'echo {} > security/../security/audit-policy.json',
      "sed -i s/a/b/ ./security/audit-policy.json",
      'cp /tmp/x security/x.json',
      'mv a security/b',
      'printf x | tee ./security/a',
      'git checkout HEAD -- ./security/audit-policy.json',
    ]) {
      expect(run(line, deny), line).toBe('deny');
    }
  });
  it('reading the denied folder, or writing elsewhere, is not denied', () => {
    for (const line of ['cat security/advisories.json', 'cp security/a.json /tmp/a.json', 'echo x > notes.txt', 'git checkout main']) {
      expect(run(line, deny), line).toBe('ask');
    }
  });
  it('command rules meet the canonical spelling', () => {
    const p: PermissionPolicy = { allow: [], deny: ['run_command:rm security/*'], ask: [] };
    expect(run('rm ./security/../security/a.json', p)).toBe('deny');
    expect(run(`rm ${ROOT}/security/a.json`, p)).toBe('deny');
    expect(run('rm docs/a.md', p)).toBe('ask');
  });
  it('shell wrappers cannot hide denied file writes behind an allow for the shell', () => {
    const p: PermissionPolicy = { allow: ['run_command:sh *', 'run_command:bash *'], deny: ['write_file:security/**'], ask: [] };
    for (const line of [
      "sh -c 'echo x > ./security/../security/a.json'",
      "bash -lc 'rm ./security/a.json'",
      "sh -c 'echo ready\nrm ./security/a.json'",
      'sh ["-c","echo x > ./security/a.json"]'
    ]) expect(run(line, p), line).toBe('deny');
    expect(run("sh -c 'cat security/a.json'", p)).toBe('allow');
    expect(run("sh -c 'echo x > docs/a.md'", p)).toBe('allow');
  });

  it('command deny rules apply to a wrapped canonical command too', () => {
    const p: PermissionPolicy = { allow: ['run_command:sh *'], deny: ['run_command:rm security/*'], ask: [] };
    expect(run("sh -c 'rm ./security/../security/a.json'", p)).toBe('deny');
  });

  it('a bare tool rule (deny write_file) does not deny every command', () => {
    expect(run('rm x.txt', { allow: [], deny: ['write_file'], ask: [] })).toBe('ask');
  });
});
