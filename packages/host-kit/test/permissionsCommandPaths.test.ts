/**
 * Workspace deny rules hold against destructive and relocating commands
 * however their path operands are spelled (2026-12-17, HF-014 follow-up).
 * Each command × each spelling of a protected path is denied; the same
 * command on an unprotected path stays allowed, so the deny comes from the
 * path, not from the program.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { evaluatePermission, permissionRuleMatches, type PermissionPolicy } from '../src/permissions';
import { nodePathFs } from '../src/pathFs';
import { evaluateSecurityGuard } from '../src/securityGuard';

const ROOT = '/work/acme';
const PROGRAMS = ['rm', 'unlink', 'rmdir', 'shred', 'mv', 'cp', 'ln', 'install', 'rsync', 'find', 'chmod', 'git', 'sh', 'bash', 'sudo', 'timeout', 'echo', 'true', 'cd', 'if', 'env', 'X=security;'];
const policy: PermissionPolicy = {
  allow: PROGRAMS.map((p) => `run_command:${p}*`).concat(['run_command:(*', 'run_command:{*', 'run_command:!*']),
  deny: ['write_file:security/**', 'apply_edit:security/**', 'delete_file:security/**', 'read_file:secrets/**'],
  ask: []
};
const run = (line: string, ctx: Record<string, unknown> = { workspaceRoot: ROOT, caseInsensitive: false, homeDir: '/work' }) =>
  evaluatePermission('run_command', line.split(/\s+/)[0], policy, line, ctx);

/** Spellings of the protected file security/audit-policy.json. */
const FILE_SPELLINGS = [
  'security/audit-policy.json',
  './security/audit-policy.json',
  'security//audit-policy.json',
  'security/./audit-policy.json',
  'security/../security/audit-policy.json',
  'docs/../security/audit-policy.json',
  '/work/acme/security/audit-policy.json',
  '/work/acme/./docs/../security/audit-policy.json',
  '../acme/security/audit-policy.json',
  '~/acme/security/audit-policy.json',
  '"$HOME/acme/security/audit-policy.json"',
  '${HOME}/acme/security/audit-policy.json',
  '"security/audit-policy.json"',
  "'./security/audit-policy.json'",
  'secu"rity"/audit-policy.json',
  'security\\/audit-policy.json',
  'security/*',
  'security/*.json',
  'sec*/audit-policy.json',
  's?curity/audit-policy.json',
  '[s]ecurity/audit-policy.json',
  '[r-t]ecurity/audit-policy.json',
  '{security,docs}/audit-policy.json',
  'security/{audit-policy,x}.json',
  '*/audit-policy.json',
  '$UNKNOWN/audit-policy.json',
  '"$(echo security)"/audit-policy.json',
  '`echo security`/audit-policy.json'
];
/** Spellings of the protected folder itself. */
const DIR_SPELLINGS = ['security', 'security/', './security/', 'docs/../security', '/work/acme/security/', 'sec*', '{security,docs}', '"security"'];

/** Commands that delete, replace or move the operand P. */
const FILE_COMMANDS = [
  'rm P',
  'rm -f -- P',
  'rm -rf P',
  'unlink P',
  'shred -u P',
  'mv P /tmp/out',
  'mv /tmp/in P',
  'mv -t /tmp P',
  'mv --target-directory=/tmp P',
  'cp /tmp/in P',
  'cp -f /tmp/in P',
  'cp -l P docs/alias',
  'cp -s P docs/alias',
  'ln P docs/alias',
  'ln -s /tmp/in P',
  'ln -sf /tmp/in P',
  'install -m 644 /tmp/in P',
  'rsync -a /tmp/in P',
  'rsync --remove-source-files P /tmp/out/',
  'chmod 666 P',
  'git rm P',
  'sudo rm P',
  'timeout 5 rm P',
  '( rm P )',
  '{ rm P; }',
  'if true; then rm P; fi',
  'echo $(rm P)',
  'true && mv P /tmp/out',
  'env -i rm P'
];
const DIR_COMMANDS = ['rm -rf P', 'rmdir P', 'mv P /tmp/out', 'mv /tmp/dir/x P', 'cp -r /tmp/dir P', 'cp -t P /tmp/in', 'cp -tP /tmp/in', 'rsync -a --delete /tmp/src/ P', 'find P -delete', 'find P -exec rm {} +', 'chmod -R 777 P', 'git rm -r P'];

describe('every command × every spelling of the protected file is denied', () => {
  for (const command of FILE_COMMANDS) {
    for (const spelling of FILE_SPELLINGS) {
      const line = command.replace('P', spelling);
      it(line, () => expect(run(line)).toBe('deny'));
    }
  }
});

describe('every command × every spelling of the protected folder is denied', () => {
  for (const command of DIR_COMMANDS) {
    for (const spelling of DIR_SPELLINGS) {
      const line = command.replace('P', spelling);
      it(line, () => expect(run(line)).toBe('deny'));
    }
  }
});

describe('the same commands on an unprotected path stay allowed', () => {
  for (const command of [...FILE_COMMANDS, ...DIR_COMMANDS]) {
    for (const spelling of ['docs/a.md', './docs/a.md', 'docs/../docs/a.md', '/work/acme/docs/a.md', 'doc*/a.md', '{docs,notes}/a.md']) {
      const line = command.replace('P', spelling);
      it(line, () => expect(run(line)).toBe('allow'));
    }
  }
});

describe('a folder that holds the protected file, and destinations named by the source', () => {
  const denied = [
    'rm -rf .',
    'rm -rf ./',
    'rm -rf *',
    'rm -rf "$PWD"',
    'rm -rf docs/..',
    'rm -rf ../acme',
    'rm -rf /work/acme',
    'rm -rf /work',
    'rm -rf ~/acme',
    'rm -rf $DIR',
    'find . -delete',
    'find -name "*.json" -delete',
    'find . -name "*.json" -exec rm -f {} \\;',
    'rsync -a --delete /tmp/empty/ .',
    'rsync -a --delete /tmp/empty/ ./',
    'cp -r /tmp/evil/security .',
    'cp -r /tmp/evil/security ./',
    'cp -rt . /tmp/evil/security',
    'cp -a /tmp/evil/sec* .',
    'mv /tmp/evil/security .',
    'mv /tmp/evil/security /work/acme/',
    'ln -s /tmp/evil/security .',
    'rsync -a /tmp/evil/security .',
    'cd docs && rm ../security/audit-policy.json',
    'cd docs; mv ../security /tmp/',
    'cd /work && rm -rf acme/security',
    'X=security; rm -rf $X',
    'git rm -r .',
    'chmod -R 000 .',
    'mv . /tmp/acme',
    "sh -c 'cd docs && rm -rf ../security'",
    'echo x | xargs rm'
  ];
  for (const line of denied) {it(line, () => expect(run(line)).toBe('deny'));}
  const allowed = ['rm -rf build', 'rm -rf ./node_modules', 'cp /tmp/x .', 'cp -r /tmp/dir/docs .', 'mv a.txt b.txt', 'find build -delete', 'find . -name "*.log"', 'rsync -a docs/ /tmp/out/', 'cd docs && rm a.md', 'chmod -R 755 scripts'];
  for (const line of allowed) {it(`${line} (allowed)`, () => expect(run(line)).toBe('allow'));}
});

describe('sources are reads: copying out meets read rules, not write rules', () => {
  it('cp / rsync / install of a read-denied file is denied, of a write-denied one allowed', () => {
    for (const line of ['cp secrets/key /tmp/k', 'cp ./secrets/../secrets/key /tmp/k', 'cp -r secrets /tmp/s', 'cp -r . /tmp/backup', 'rsync -a secrets/ /tmp/s/', 'install secrets/key /tmp/k', 'cp sec*ts/key /tmp/k']) {
      expect(run(line), line).toBe('deny');
    }
    expect(run('cp security/audit-policy.json /tmp/copy.json')).toBe('allow');
    expect(run('cp docs/a.md /tmp/a.md')).toBe('allow');
  });
});

describe('case-insensitive filesystems (macOS, Windows)', () => {
  const ci = { workspaceRoot: ROOT, caseInsensitive: true };
  for (const line of ['rm SECURITY/audit-policy.json', 'rm Security/Audit-Policy.json', 'rm SEC*/x', 'mv /tmp/x SeCuRiTy/', 'rm -rf ./Security', 'cp /tmp/x {SECURITY,docs}/y']) {
    it(line, () => expect(run(line, ci)).toBe('deny'));
  }
  it('case-sensitive: a different case is a different folder', () => {
    expect(run('rm SECURITY/audit-policy.json')).toBe('allow');
  });
});

describe('ask rules and permissionRuleMatches see the same operands', () => {
  it('a file ask rule asks for a command that changes the file', () => {
    const p: PermissionPolicy = { allow: ['run_command:mv*'], deny: [], ask: ['write_file:security/**'] };
    expect(evaluatePermission('run_command', 'mv', p, 'mv /tmp/x sec*/', { workspaceRoot: ROOT })).toBe('ask');
    expect(evaluatePermission('run_command', 'mv', p, 'mv /tmp/x docs/', { workspaceRoot: ROOT })).toBe('allow');
  });
  it('permissionRuleMatches(deny) agrees with evaluatePermission', () => {
    expect(permissionRuleMatches('run_command', 'rm', policy.deny, 'deny', 'rm -rf .', { workspaceRoot: ROOT })).toBe(true);
    expect(permissionRuleMatches('run_command', 'rm', policy.deny, 'deny', 'rm -rf build', { workspaceRoot: ROOT })).toBe(false);
  });
});

describe('symlinks on a real temp workspace', () => {
  const withWs = (fn: (ws: string, base: string) => void) => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cmd-paths-')));
    const ws = path.join(base, 'ws');
    try {
      fs.mkdirSync(path.join(ws, 'security'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'docs'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'build'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'app', 'config'), { recursive: true });
      fs.mkdirSync(path.join(base, 'outside'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'security', 'audit-policy.json'), '{}');
      fs.writeFileSync(path.join(ws, 'docs', 'a.md'), 'x');
      fs.writeFileSync(path.join(ws, 'build', 'out.js'), 'x');
      fs.writeFileSync(path.join(ws, 'app', 'config', '.env'), 'X=1');
      fs.symlinkSync('../security', path.join(ws, 'docs', 'sec'));
      fs.symlinkSync('../security/audit-policy.json', path.join(ws, 'docs', 'policy.json'));
      fs.symlinkSync('../security/new.json', path.join(ws, 'docs', 'dangling.json'));
      fs.symlinkSync(path.join(base, 'outside'), path.join(ws, 'docs', 'out'));
      fs.symlinkSync('loop-b', path.join(ws, 'loop-a'));
      fs.symlinkSync('loop-a', path.join(ws, 'loop-b'));
      fn(ws, base);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  };
  const ctxFor = (ws: string) => ({ workspaceRoot: ws, caseInsensitive: false, fs: nodePathFs });

  it('a link into the protected folder or file is the protected path', () =>
    withWs((ws) => {
      for (const line of [
        'cp /tmp/x docs/policy.json',
        'mv /tmp/x docs/sec/',
        'cp /tmp/x docs/sec/audit-policy.json',
        'rm -rf docs/sec/',
        'rm docs/sec/audit-policy.json',
        'rsync -a --delete /tmp/src/ docs/sec/',
        'cp /tmp/x docs/dangling.json',
        'ln docs/policy.json docs/hard',
        'rm docs/s*/audit-policy.json',
        'rm docs/?ec/*',
        'mv docs/s[e]c/audit-policy.json /tmp',
        `rm ${ws}/docs/sec/audit-policy.json`,
        'cp -r /tmp/evil/security .',
        'rm -rf .'
      ]) {
        expect(run(line, ctxFor(ws)), line).toBe('deny');
      }
    }));
  it('links that lead elsewhere, and loops, are not the protected path', () =>
    withWs((ws) => {
      for (const line of ['cp /tmp/x docs/out/x', 'rm loop-a', 'mv docs/a.md docs/b.md', 'cp docs/a.md docs/out/', 'rm -rf build']) {
        expect(run(line, ctxFor(ws)), line).toBe('allow');
      }
    }));
  it('a rule that matches anywhere (**/.env) looks inside the folder being deleted', () =>
    withWs((ws) => {
      const p: PermissionPolicy = { allow: ['run_command:rm*'], deny: ['delete_file:**/.env'], ask: [] };
      const r = (line: string) => evaluatePermission('run_command', 'rm', p, line, ctxFor(ws));
      expect(r('rm -rf app')).toBe('deny');
      expect(r('rm -rf ./app/config/')).toBe('deny');
      expect(r('rm app/config/.env')).toBe('deny');
      expect(r('rm -rf build')).toBe('allow');
      expect(r('rm -rf docs')).toBe('allow');
    }));
  it('the permission files: command writes, moves and deletes are refused always-on', () =>
    withWs((ws) => {
      fs.mkdirSync(path.join(ws, '.bandit'));
      fs.writeFileSync(path.join(ws, '.bandit', 'settings.json'), '{}');
      const guard = (line: string) =>
        evaluateSecurityGuard({ name: 'run_command', params: { cmd: line } }, undefined, { workspaceRoot: ws, platform: 'linux' });
      for (const line of [
        'cp /tmp/x .bandit/settings.json',
        'cp /tmp/x ./.bandit/../.bandit/settings.json',
        'mv .bandit/settings.json /tmp/x',
        'ln -sf /tmp/x .bandit/settings.json',
        'rm -rf .bandit',
        'rm -rf .',
        'cp /tmp/x .band*/settings.json',
        'cp /tmp/x .bandit/settings.*',
        'rsync -a --delete /tmp/empty/ .',
        'cp -r /tmp/evil/.bandit .',
        'mv /tmp/evil/.vscode .',
        "sh -c 'cp /tmp/x .bandit/settings.local.json'",
        'cd .bandit && cp /tmp/x settings.json'
      ]) {
        expect(guard(line), line).toMatchObject({ allow: false, rule: 'privileged-config' });
      }
      for (const line of ['cp a.txt b.txt', 'rm -rf build', 'mv docs/a.md docs/b.md', 'cp .bandit/settings.json /tmp/backup.json']) {
        expect(guard(line).allow, line).toBe(true);
      }
    }));
});
