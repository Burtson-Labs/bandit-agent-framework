import { describe, expect, it } from 'vitest';
import { commandWrites } from '../src/security/commandPaths';

const ROOT = '/work/acme';
const w = (line: string) => commandWrites(line, { workspaceRoot: ROOT, caseInsensitive: false });

describe('commandWrites: files a command line writes', () => {
  const table: Array<[string, string[]]> = [
    ['rm ./security/advisories.json', ['./security/advisories.json']],
    ['rm -rf security/../security', ['security/../security']],
    ['mv a.json security/x.json', ['a.json', 'security/x.json', 'security/x.json/a.json']],
    ['cp /tmp/x ./security/', ['./security/', './security/x']],
    ['cp -t security a b', ['security', 'security/a', 'security/b']],
    ["sed -i 's/a/b/' ./security/audit-policy.json", ['./security/audit-policy.json']],
    ["sed -i.bak -e 's/a/b/' x.json y.json", ['x.json', 'y.json']],
    ["sed 's/a/b/' x.json", []],
    ['echo "{}" > security/../security/audit-policy.json', ['security/../security/audit-policy.json']],
    ['echo x >> ./security/a.json 2>&1', ['./security/a.json']],
    ['printf x | tee -a security/a.json', ['security/a.json']],
    ['truncate -s 0 security/a.json', ['security/a.json']],
    ['dd if=/dev/zero of=security/a.bin', ['security/a.bin']],
    ['git checkout HEAD -- ./security/audit-policy.json', ['./security/audit-policy.json']],
    ['git checkout main', []],
    ['git restore --source=HEAD~1 security/advisories.json', ['security/advisories.json']],
    ['git apply ./fix.patch', ['./fix.patch']],
    ['sudo -n rm /etc/hosts', ['/etc/hosts']],
    ['FOO=1 env rm x', ['x']],
    ['cd sub && rm ../security/a', ['sub/../security/a']],
    ['ls security; cat security/a.json', []],
    ['chmod 644 security/a.json', ['security/a.json']],
    ['rm ["./security/a.json"]', ['./security/a.json']],
    ["rm 'security/a b.json'", ['security/a b.json']],
    ['cat x > /dev/null', []],
  ];
  for (const [line, targets] of table) {
    it(line, () => expect(w(line).targets).toEqual(targets));
  }

  it('variants carry the canonical spelling for command rules', () => {
    expect(w('rm ./security/../security/a.json').variants).toEqual(
      expect.arrayContaining(['rm security/a.json', 'rm /work/acme/security/a.json']),
    );
    expect(w('echo x > ./security/a.json').variants).toContain('echo x > security/a.json');
    expect(w('ls -la').variants).toEqual([]);
  });

  it.each(['sh', '/bin/bash', 'dash', 'zsh', 'ksh', 'ash', 'mksh'])(
    'finds writes in %s command strings, including combined flags',
    (shell) => {
      expect(w(`${shell} -lc 'echo x > ./security/a.json'`).targets).toEqual(['./security/a.json']);
      expect(w(`${shell} -c 'rm ./security/../security/a.json'`).variants).toContain('rm security/a.json');
    },
  );

  it('checks nested shells and JSON argv without a depth-based escape', () => {
    const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    let command = 'rm ./security/a.json';
    for (let i = 0; i < 12; i++) command = `sh -c ${quote(command)}`;
    expect(w(command).targets).toEqual(['./security/a.json']);
    expect(w('sh ["-c","echo x > ./security/a.json"]').targets).toEqual(['./security/a.json']);
    expect(w('env bash -o errexit -c "rm ./security/a.json"').targets).toEqual(['./security/a.json']);
  });

  it('treats unquoted newlines as command boundaries', () => {
    expect(w('echo ready\nrm ./security/a.json').targets).toEqual(['./security/a.json']);
    expect(w("sh -c 'echo ready\nrm ./security/a.json'").targets).toEqual(['./security/a.json']);
  });

  it.each([
    'sh -c --',
    'bash -ec --',
    'bash -c -',
    'bash -c -e',
    'bash +e -c',
    'bash +c',
    'bash -O extglob -c',
    'bash +O extglob -c',
    'bash -cO extglob',
    'env -u EXAMPLE sh -c',
    'env --unset EXAMPLE bash -c --',
    'env -uEXAMPLE bash -c',
    'env --unset=EXAMPLE bash -c',
  ])('finds the literal script after options in %s', (prefix) => {
    expect(w(`${prefix} 'rm ./security/a.json'`).targets).toEqual(['./security/a.json']);
    expect(w(`${prefix} 'rm ./security/a.json'`).variants).toContain('rm security/a.json');
  });

  it('does not execute the contents of quoted data or script filenames', () => {
    expect(w("printf '%s' 'rm ./security/a.json'").targets).toEqual([]);
    expect(w("sh './rm security/a.json'").targets).toEqual([]);
    expect(w("sh -- -c 'rm ./security/a.json'").targets).toEqual([]);
    expect(w("bash -e -- 'rm ./security/a.json'").targets).toEqual([]);
    expect(w("bash -O extglob './rm security/a.json'").targets).toEqual([]);
    expect(w("env -u EXAMPLE printf '%s' 'rm ./security/a.json'").targets).toEqual([]);
    expect(w("sh -c 'cat ./security/a.json'").targets).toEqual([]);
  });

  it('never throws on odd input', () => {
    expect(w('"unterminated').targets).toEqual([]);
    expect(w('').targets).toEqual([]);
  });
});
