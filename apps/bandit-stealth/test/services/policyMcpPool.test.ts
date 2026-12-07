/**
 * The extension's MCP gate (C2): the organization's `mcp` lists from the
 * verified managed policy (the reference verifier, @burtson-labs/
 * stealth-policy-core), applied at registration. Enforce refuses, watch
 * (the default) registers and audits.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateP256, signJws } from '@burtson-labs/stealth-policy-core';
import { loadExtensionManagedPolicy, mcpRefusal, type ExtensionManagedPolicy } from '../../src/helpers/managedPolicy';
import { PolicyMcpClientPool } from '../../src/provider/services/policyMcpPool';

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86_400;

function tenant(name = 'acme') {
  const root = generateP256();
  const online = generateP256();
  const keyset = signJws(
    { alg: 'ES256', typ: 'stealth-keyset', kid: root.fingerprint, jwk: root.jwk },
    { tenant: name, serial: 3, issuedAt: NOW - DAY, expiresAt: NOW + 30 * DAY, keys: [{ kid: `${name}-1`, jwk: online.jwk, notAfter: NOW + 20 * DAY }] },
    root.privateKeyPem
  );
  const signed = (fields: Record<string, unknown>, serial = 12, expiresAt = NOW + 3 * DAY) =>
    JSON.stringify({
      keyset,
      policy: signJws(
        { alg: 'ES256', typ: 'stealth-policy', kid: `${name}-1` },
        { schema: 2, tenant: name, serial, issuedAt: NOW - 3600, expiresAt, ...fields },
        online.privateKeyPem
      )
    });
  const machine = (extra: Record<string, unknown> = {}, trust: Record<string, unknown> = {}) => ({
    version: 1,
    organization: 'Acme Corp',
    trust: { rootFingerprints: [root.fingerprint], tenant: name, ...trust },
    ...extra
  });
  return { signed, machine };
}

let dir: string;
let home: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-vscode-policy-'));
  home = path.join(dir, 'home');
  fs.mkdirSync(home);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const t = tenant();

function writeMachine(machine: Record<string, unknown>, signed?: string): string {
  const file = path.join(dir, 'policy.json');
  fs.writeFileSync(file, JSON.stringify(machine));
  if (signed !== undefined) {fs.writeFileSync(path.join(dir, 'policy.signed.json'), signed);}
  return file;
}

const load = (file: string) =>
  loadExtensionManagedPolicy({
    file,
    home,
    env: { XDG_DATA_HOME: path.join(home, 'xdg'), LOCALAPPDATA: path.join(home, 'local') },
    checkOwnership: false
  });

function poolUnder(policy: ExtensionManagedPolicy) {
  const notes: string[] = [];
  const auditFile = path.join(dir, 'audit.jsonl');
  const pool = new PolicyMcpClientPool({}, { policy: () => policy, note: (l) => notes.push(l), auditFile });
  const audit = () =>
    fs.existsSync(auditFile)
      ? fs.readFileSync(auditFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  return { pool, notes, audit };
}

describe('extension managed policy', () => {
  it('verifies the signed policy and intersects it with the machine file', () => {
    const file = writeMachine(t.machine({ mcp: { denied: ['a'] } }), t.signed({ mcp: { denied: ['b'] }, cli: { mode: 'enforce' } }));
    const p = load(file);
    expect(p.status).toBe('ok');
    expect(p.mode).toBe('enforce');
    expect([...(p.policy.mcp?.denied ?? [])].sort()).toEqual(['a', 'b']);
    // The CLI's anti-rollback record is raised.
    const state = JSON.parse(fs.readFileSync(path.join(home, '.bandit', 'policy-state.json'), 'utf8'));
    expect(state.tenants.acme.policySerial).toBe(12);
  });

  it('takes the CLI’s fetched document with a policy service, the higher serial winning', () => {
    fs.mkdirSync(path.join(home, '.bandit'), { recursive: true });
    fs.writeFileSync(path.join(home, '.bandit', 'policy.fetched.json'), t.signed({ mcp: { denied: ['fetched'] } }, 20));
    const file = writeMachine(
      t.machine({}, { policyUrl: 'https://policy.acme.example/t/acme/v1/policy' }),
      t.signed({ mcp: { denied: ['folder'] } }, 15)
    );
    const p = load(file);
    expect(p.signed?.serial).toBe(20);
    expect(p.policy.mcp?.denied).toEqual(['fetched']);
  });

  it('a tampered signed policy puts the extension under the lockdown profile; no file means no policy', () => {
    const good = JSON.parse(t.signed({})) as { keyset: string; policy: string };
    const [h, pl, s] = good.policy.split('.');
    const payload = JSON.parse(Buffer.from(pl, 'base64url').toString('utf8'));
    payload.serial = 99;
    const tampered = JSON.stringify({ keyset: good.keyset, policy: [h, Buffer.from(JSON.stringify(payload)).toString('base64url'), s].join('.') });
    const p = load(writeMachine(t.machine(), tampered));
    expect(p.status).toBe('bad-signature');
    expect(p.lockdown).toBe(true);
    expect(load(path.join(dir, 'missing.json')).status).toBe('none');
  });

  it('mcpRefusal: denied, not allowed, managed only', () => {
    const base: ExtensionManagedPolicy = { status: 'ok', file: 'x', policy: {}, lockdown: false, mode: 'enforce', organization: 'Acme Corp' };
    expect(mcpRefusal({ ...base, policy: { mcp: { denied: ['x'] } } }, 'x')?.control).toBe('mcp-denied');
    expect(mcpRefusal({ ...base, policy: { mcp: { allowed: ['y'] } } }, 'x')?.control).toBe('mcp-not-allowed');
    expect(mcpRefusal({ ...base, policy: { mcp: { allowed: ['x'] } } }, 'x')).toBeNull();
    expect(mcpRefusal({ ...base, policy: { mcp: { managedOnly: true } } }, 'x')?.control).toBe('mcp-managed-only');
    expect(mcpRefusal(base, 'x')).toBeNull();
  });
});

describe('PolicyMcpClientPool', () => {
  it('enforce: a refused server is never registered, and the refusal is audited', () => {
    const p = load(writeMachine(t.machine(), t.signed({ mcp: { denied: ['blocked'] }, cli: { mode: 'enforce' } })));
    const { pool, notes, audit } = poolUnder(p);
    pool.register('blocked', { command: 'node', args: ['server.js'] });
    pool.register('fine', { command: 'node', args: ['other.js'] });
    expect(pool.list()).toEqual(['fine']);
    expect(notes.join('\n')).toMatch(/refused mcp:blocked: The MCP server "blocked" is blocked by Acme Corp/);
    expect(audit()).toEqual([
      expect.objectContaining({ kind: 'policy', client: 'vscode', action: 'refused', control: 'mcp-denied', mode: 'enforce', tool: 'mcp:blocked', status: 'ok' })
    ]);
  });

  it('watch (cli.mode absent): registered anyway, the would-refuse logged and audited', () => {
    const p = load(writeMachine(t.machine(), t.signed({ mcp: { allowed: ['ok'] } })));
    expect(p.mode).toBe('watch');
    const { pool, notes, audit } = poolUnder(p);
    pool.register('other', { command: 'node', args: ['s.js'] });
    expect(pool.list()).toEqual(['other']);
    expect(notes.join('\n')).toMatch(/watch mode, not enforced: would refuse mcp:other/);
    expect(audit()[0]).toMatchObject({ action: 'would-refuse', control: 'mcp-not-allowed', mode: 'watch' });
  });

  it('no managed policy: nothing changes, nothing is written', () => {
    const { pool, notes, audit } = poolUnder({ status: 'none', file: null, policy: {}, lockdown: false, mode: 'watch' });
    pool.register('any', { command: 'node', args: [] });
    expect(pool.list()).toEqual(['any']);
    expect(notes).toEqual([]);
    expect(audit()).toEqual([]);
  });
});
