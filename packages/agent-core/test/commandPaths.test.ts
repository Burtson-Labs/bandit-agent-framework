import { describe, expect, it } from 'vitest';
import { commandWrites } from '../src/security/commandPaths';

const ROOT = '/work/acme';
const w = (line: string) => commandWrites(line, { workspaceRoot: ROOT, caseInsensitive: false });

describe('commandWrites: files a command line writes', () => {
  const table: Array<[string, string[]]> = [
    ['rm ./security/advisories.json', ['./security/advisories.json']],
    ['rm -rf security/../security', ['security/../security']],
    ['mv a.json security/x.json', ['a.json', 'security/x.json']],
    ['cp /tmp/x ./security/', ['./security/']],
    ['cp -t security a b', ['security']],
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
    ['cd sub && rm ../security/a', ['../security/a']],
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

  it('never throws on odd input', () => {
    expect(w('"unterminated').targets).toEqual([]);
    expect(w('').targets).toEqual([]);
  });
});
