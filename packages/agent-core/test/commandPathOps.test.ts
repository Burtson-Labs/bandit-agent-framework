/**
 * Path operands of destructive and relocating commands (2026-12-17, HF-014
 * follow-up): every operand of rm / mv / cp / ln / install / rsync / find
 * with its role, recursion and pattern-ness, through every shell spelling.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { commandWrites, type CommandPathOp } from '../src/security/commandPaths';
import { braceExpand, expandPathGlob, pathGlobOverlaps } from '../src/security/pathGlob';
import type { PathFsOps } from '../src/security/pathCanon';

const ROOT = '/work/acme';
const opts = { workspaceRoot: ROOT, caseInsensitive: false, homeDir: '/work' };
const ops = (line: string, o: Parameters<typeof commandWrites>[1] = opts) =>
  commandWrites(line, o).ops.map((op: CommandPathOp) => `${op.role}:${op.path}${op.recursive ? ' (r)' : ''}`);

describe('roles: sources and destinations', () => {
  const table: Array<[string, string[]]> = [
    ['rm a', ['delete:a']],
    ['rm -rf a b', ['delete:a (r)', 'delete:b (r)']],
    ['rm -Rf -- -weird', ['delete:-weird (r)']],
    ['rm --recursive a', ['delete:a (r)']],
    ['unlink a', ['delete:a']],
    ['rmdir a', ['delete:a']],
    ['shred -n 3 -u a', ['delete:a']],
    ['mv a dir/', ['delete:a (r)', 'write:dir/', 'write:dir/a (r)']],
    ['mv -t dir a b', ['delete:a (r)', 'delete:b (r)', 'write:dir', 'write:dir/a (r)', 'write:dir/b (r)']],
    ['mv -tdir a', ['delete:a (r)', 'write:dir', 'write:dir/a (r)']],
    ['mv --target-directory=dir a', ['delete:a (r)', 'write:dir', 'write:dir/a (r)']],
    ['mv -T a b', ['delete:a (r)', 'write:b (r)']],
    ['cp a b', ['read:a', 'write:b', 'write:b/a']],
    ['cp -r a .', ['read:a (r)', 'write:.', 'write:./a (r)']],
    ['cp -a a b/', ['read:a (r)', 'write:b/', 'write:b/a (r)']],
    ['cp -rt dir a', ['read:a (r)', 'write:dir', 'write:dir/a (r)']],
    ['cp -l a b', ['write:a', 'write:b', 'write:b/a']],
    ['cp --symbolic-link a b', ['write:a', 'write:b', 'write:b/a']],
    ['ln a b', ['write:a', 'write:b', 'write:b/a']],
    ['ln a', ['write:a', 'write:.', 'write:./a']],
    ['ln -s ../x d/link', ['write:../x', 'write:d/link', 'write:d/link/x', 'write:d/link/../x', 'write:d/../x']],
    ['install -m 644 a dest', ['read:a', 'write:dest', 'write:dest/a']],
    ['install -d d1 d2', ['write:d1', 'write:d2']],
    ['rsync -a src/ dest', ['read:src/ (r)', 'write:dest (r)']],
    ['rsync -a src dest', ['read:src (r)', 'write:dest (r)', 'write:dest/src (r)']],
    ['rsync -a --delete src dest', ['read:src (r)', 'write:dest (r)', 'write:dest/src (r)']],
    ['rsync --remove-source-files a host:/x', ['delete:a']],
    ['rsync -e ssh a b', ['read:a', 'write:b', 'write:b/a']],
    ['rsync a', []],
    ['chmod -R 755 d', ['write:d (r)']],
    ['chmod -x f', ['write:f']],
    ['chown --reference=r f', ['write:f']],
    ['find d -delete', ['delete:d (r)']],
    ['find -name x -delete', ['delete:. (r)']],
    ['find d -exec rm {} +', ['delete:d (r)']],
    ['find d -exec rm -f {} \\;', ['delete:d (r)']],
    ['find d -exec mv {} out/ \\;', ['write:out/', 'delete:d (r)']],
    ['find d -exec cp {} /tmp \\;', ['write:/tmp', 'read:d (r)']],
    ['find d -name x', []],
    ['find d -fprint list.txt', ['write:list.txt']],
    ['git rm -r d', ['delete:d (r)']],
    ['git restore --source HEAD d', ['write:d (r)']],
    ['git -C sub rm x', ['delete:sub/x (r)']],
    ['echo x > f', ['write:f']],
  ];
  for (const [line, expected] of table) {it(line, () => expect(ops(line, {})).toEqual(expected));}
});

describe('the program behind keywords, wrappers and subshells', () => {
  const lines = [
    '( rm security/a )',
    '(rm security/a)',
    '{ rm security/a; }',
    'if true; then rm security/a; fi',
    'while false; do rm security/a; done',
    '! rm security/a',
    'time rm security/a',
    'timeout 5 rm security/a',
    'timeout -s KILL 5 rm security/a',
    'sudo -u root rm security/a',
    'env -i FOO=1 rm security/a',
    'nice -n 5 rm security/a',
    'stdbuf -o L rm security/a',
    'nohup rm security/a',
    'command rm security/a',
    'exec rm security/a',
    'echo $(rm security/a)',
    'echo "$(rm security/a)"',
    'echo `rm security/a`',
    'cat <(rm security/a)',
    "sh -c 'rm security/a'",
    "bash -lc \"rm security/a\"",
    'true && rm security/a',
    'false || rm security/a',
    'true; rm security/a',
    'true\nrm security/a',
    'echo x | xargs rm security/a',
  ];
  for (const line of lines) {
    it(line, () => expect(commandWrites(line, opts).ops.some((op) => op.path === 'security/a' && op.role === 'delete')).toBe(true));
  }
  it('xargs adds an unknown operand', () => {
    expect(ops('find . -name x | xargs rm')).toContain('delete:**');
  });
});

describe('working directory, variables, braces', () => {
  it('cd applies to the commands after it, not before', () => {
    expect(ops('rm a; cd docs && rm ../security/x')).toEqual(['delete:a', 'delete:docs/../security/x']);
    expect(ops('cd docs; cd ..; rm security/x')).toEqual(['delete:docs/../security/x']);
    expect(ops('cd /tmp && rm x')).toEqual(['delete:/tmp/x']);
    expect(ops('cd "$DIR" && rm x')).toEqual(['delete:**/x']);
    expect(ops('cd - && rm x')).toEqual(['delete:**/x']);
    expect(ops('cd && rm acme/security/x')).toEqual(['delete:/work/acme/security/x']);
  });
  it('a subshell cd ends with the subshell; env -C / git -C only for that command', () => {
    expect(ops('(cd docs && rm a); rm b')).toEqual(['delete:docs/a', 'delete:b']);
    expect(ops('env -C docs rm a; rm b')).toEqual(['delete:docs/a', 'delete:b']);
  });
  it('variables: known assignments, $HOME, $PWD; unknown ones are patterns', () => {
    expect(ops('X=security; rm -rf $X')).toEqual(['delete:security (r)']);
    expect(ops('X=security; rm -rf "${X}/a"')).toEqual(['delete:security/a (r)']);
    expect(ops('rm "$HOME/acme/security/a"')).toEqual(['delete:/work/acme/security/a']);
    expect(ops('rm -rf "$PWD"')).toEqual(['delete:/work/acme (r)']);
    expect(ops('rm -rf $UNKNOWN/a')).toEqual(['delete:**/a (r)']);
    expect(ops("rm '$X'")).toEqual(['delete:$X']);
    expect(ops('rm $(cat list)')).toEqual(['delete:**']);
  });
  it('brace lists expand; sequences and quoted braces do not', () => {
    expect(ops('rm {security,docs}/a')).toEqual(['delete:security/a', 'delete:docs/a']);
    expect(ops('rm security/{a,b{1,2}}.json')).toEqual(['delete:security/a.json', 'delete:security/b1.json', 'delete:security/b2.json']);
    expect(ops('rm x{1..3}')).toEqual(['delete:x*']);
    expect(ops("rm '{security,docs}/a'")).toEqual(['delete:{security,docs}/a']);
    expect(braceExpand('plain')).toEqual(['plain']);
  });
  it('quoting and escapes give the literal path', () => {
    for (const w of ['"security/a"', "'security/a'", 'secu"rity"/a', "sec'urity/a'", 'security\\/a', '"security"/"a"']) {
      expect(ops(`rm ${w}`), w).toEqual(['delete:security/a']);
    }
  });
  it('JSON argv keeps every argument one operand and literal', () => {
    expect(ops('rm ["-rf","./security/a b"]')).toEqual(['delete:./security/a b (r)']);
    expect(ops('mv ["security/*","/tmp"]')).toEqual(['delete:security/* (r)', 'write:/tmp (r)', 'write:/tmp/* (r)']);
  });
});

describe('variants keep command rules on the canonical spelling', () => {
  it('canonical relative and absolute forms of the written operand', () => {
    const v = commandWrites('cd docs && rm ../security/../security/a.json', opts).variants;
    expect(v).toEqual(expect.arrayContaining(['cd docs && rm security/a.json', 'cd docs && rm /work/acme/security/a.json']));
  });
});

describe('pathGlobOverlaps: could the operand pattern name a path the rule covers?', () => {
  const yes: Array<[string, string]> = [
    ['security/*', 'security/**'],
    ['sec*/a.json', 'security/**'],
    ['s?curity/a.json', 'security/**'],
    ['[s]ecurity/a.json', 'security/**'],
    ['[!x]ecurity/a.json', 'security/**'],
    ['*/a.json', 'security/**'],
    ['*', 'security'],
    ['**', 'security/**'],
    ['**/a.json', 'security/**'],
    ['./**', './**'],
    ['security/**', 'security/audit-policy.json'],
    ['/work/acme/sec*/x', '/work/acme/security/**'],
    ['docs/**', '**/.env'],
    ['*.json', '{security,x}/**'.replace('{security,x}/**', '*.json')],
    ['a/b/**', 'a/*/c'],
  ];
  const no: Array<[string, string]> = [
    ['docs/*', 'security/**'],
    ['sec*/a.json', 'secrets/b/**'],
    ['x*/a.json', 'security/**'],
    ['[a-r]ecurity/a', 'security/**'],
    ['security?/a', 'security/**'],
    ['*.md', 'security/**'],
    ['docs/**', 'security/**'],
  ];
  for (const [p, r] of yes) {it(`${p} ~ ${r}`, () => expect(pathGlobOverlaps(p, r)).toBe(true));}
  for (const [p, r] of no) {it(`${p} !~ ${r}`, () => expect(pathGlobOverlaps(p, r)).toBe(false));}
  it('folds case only where the filesystem does', () => {
    expect(pathGlobOverlaps('SEC*/a', 'security/**', true)).toBe(true);
    expect(pathGlobOverlaps('SEC*/a', 'security/**', false)).toBe(false);
  });
  it('a single-segment star does not cross a slash, a rule star does', () => {
    expect(pathGlobOverlaps('*', 'security/a.json')).toBe(false);
    expect(pathGlobOverlaps('security', 'sec*')).toBe(true);
  });
});

describe('real filesystem: globs expand, folders are told from files, symlinks followed', () => {
  const nodeFs: PathFsOps = {
    lstat(p) {
      try {
        const s = fs.lstatSync(p);
        return s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
      } catch {
        return null;
      }
    },
    readlink(p) {
      try {
        return fs.readlinkSync(p);
      } catch {
        return null;
      }
    },
    readdir(p) {
      try {
        return fs.readdirSync(p);
      } catch {
        return null;
      }
    },
  };
  const withWs = (fn: (ws: string) => void) => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cmdops-')));
    const ws = path.join(base, 'ws');
    try {
      fs.mkdirSync(path.join(ws, 'security'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'security', 'audit-policy.json'), '{}');
      fs.writeFileSync(path.join(ws, 'docs', 'a.md'), 'x');
      fs.symlinkSync('../security', path.join(ws, 'docs', 'sec'));
      fn(ws);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  };
  it('expandPathGlob lists matches, through a symlinked folder too', () =>
    withWs((ws) => {
      expect(expandPathGlob(`${ws}/sec*/*.json`, nodeFs)).toEqual([`${ws}/security/audit-policy.json`]);
      expect(expandPathGlob(`${ws}/docs/s?c/*`, nodeFs)).toEqual([`${ws}/docs/sec/audit-policy.json`]);
      expect(expandPathGlob(`${ws}/nothing*/x`, nodeFs)).toEqual([]);
      expect(expandPathGlob(`${ws}/**/x`, nodeFs)).toBeNull();
      expect(expandPathGlob(`${ws}/*`, { lstat: nodeFs.lstat, readlink: nodeFs.readlink })).toBeNull();
    }));
  it('glob operands add what they name on disk; a file is not recursive; a folder destination takes the name', () =>
    withWs((ws) => {
      const o = { workspaceRoot: ws, caseInsensitive: false, fs: nodeFs };
      expect(ops('rm docs/s*/audit-policy.json', o)).toEqual(['delete:docs/s*/audit-policy.json', `delete:${ws}/docs/sec/audit-policy.json`]);
      expect(ops('mv docs/a.md docs/sec', o)).toEqual(['delete:docs/a.md', 'write:docs/sec', 'write:docs/sec/a.md']);
      expect(ops('mv docs/a.md docs/new.md', o)).toEqual(['delete:docs/a.md', 'write:docs/new.md']);
      expect(ops('cp -r docs .', o)).toEqual(['read:docs (r)', 'write:.', 'write:./docs (r)']);
    }));
});
