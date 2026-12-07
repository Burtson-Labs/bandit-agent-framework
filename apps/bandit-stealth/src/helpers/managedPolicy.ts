/**
 * The organization's managed policy, as the Bandit extension for VS Code
 * reads it for its MCP gate (C2): the same machine file and tenant-signed
 * policy the Stealth IDE and the Bandit CLI enforce, verified by the same
 * reference code (@burtson-labs/stealth-policy-core, published from
 * bandit-stealth's scripts/stealth-policy-core.mjs; no copy here).
 *
 * Sources, as in the CLI (bandit-stealth apps/bandit-cli/src/policy/
 * managedPolicy.ts): the machine file (`policy.json`, host-kit
 * `machinePolicyPath`); with `trust`, the machine folder's
 * `policy.signed.json` and, while `trust.policyUrl` is set, the documents
 * the CLI (`~/.bandit/policy.fetched.json`), Stealth and Bandit Desktop
 * fetched from the policy service. Of those that verify, the higher serial
 * applies; none verifying = the lockdown profile. The anti-rollback record
 * is the CLI's (`~/.bandit/policy-state.json`, only ever raised), with the
 * desktop apps' records as floors.
 *
 * Mode: `cli.mode` governs the Bandit agent outside the Stealth IDE (the
 * CLI and this extension). Absent = `watch`: a server the policy refuses is
 * still registered, and the refusal is logged and written to the audit
 * trail; `enforce` refuses it.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { machinePolicyPath } from '@burtson-labs/host-kit';
import {
  DEFAULT_LOCKDOWN,
  advanceState,
  mergePolicies,
  parseMachine,
  strictJsonParse,
  verifySigned,
  type PolicyFragment,
  type RollbackState,
  type TrustAnchors
} from '@burtson-labs/stealth-policy-core';

export type PolicyMode = 'watch' | 'enforce';

export interface ExtensionManagedPolicy {
  /** `none`, `unsigned`, `ok`, `invalid`, or a signed-policy failure code. */
  status: string;
  reason?: string;
  file: string | null;
  policy: PolicyFragment;
  lockdown: boolean;
  mode: PolicyMode;
  organization?: string;
  signed?: { from: string; serial: number };
}

export const DESKTOP_APP_IDS = ['ai.bandit.ide', 'ai.bandit.desktop'];

export function appLocalDataDir(
  id: string,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = os.homedir()
): string {
  if (platform === 'darwin') {return path.join(home, 'Library', 'Application Support', id);}
  if (platform === 'win32') {
    return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), id);
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), id);
}

/** The CLI's data directory (`$BANDIT_HOME`, else `~/.bandit`). */
export function banditDataDir(
  env: Record<string, string | undefined> = process.env,
  home: string = os.homedir()
): string {
  const raw = (env.BANDIT_HOME ?? '').trim();
  if (!raw) {return path.join(home, '.bandit');}
  const expanded = raw === '~' ? home : raw.replace(/^~(?=[/\\])/, home);
  return path.resolve(expanded);
}

export interface LoadOptions {
  file?: string | null;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  home?: string;
  now?: number;
  stateFile?: string;
  fetchedFiles?: string[];
  peerStateFiles?: string[];
  checkOwnership?: boolean;
}

function readText(file: string): string | null | false {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {return null;}
    return false;
  }
}

function readState(file: string): RollbackState | null {
  const text = readText(file);
  if (typeof text !== 'string') {return null;}
  try {
    const parsed = strictJsonParse(text) as RollbackState;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Per tenant, the highest of each floor across records. */
export function mergeStates(states: Array<RollbackState | null>): RollbackState {
  const tenants: NonNullable<RollbackState['tenants']> = {};
  const num = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
  for (const s of states) {
    if (!s || typeof s.tenants !== 'object' || s.tenants === null) {continue;}
    for (const [tenant, seen] of Object.entries(s.tenants)) {
      if (!seen || typeof seen !== 'object') {continue;}
      const cur = tenants[tenant] ?? { keysetSerial: 0, policySerial: 0, issuedAt: 0 };
      tenants[tenant] = {
        keysetSerial: Math.max(num(cur.keysetSerial), num(seen.keysetSerial)),
        policySerial: Math.max(num(cur.policySerial), num(seen.policySerial)),
        issuedAt: Math.max(num(cur.issuedAt), num(seen.issuedAt))
      };
    }
  }
  return { version: 1, tenants };
}

/** Only an administrator could have written `file` and its folder (the
 *  IDE's rule; not checked on Windows). */
export function adminOnly(file: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {return true;}
  const ok = (p: string) => {
    const st = fs.statSync(p);
    if (st.uid !== 0) {return false;}
    if (st.mode & 0o002) {return false;}
    if (st.mode & 0o020 && !(st.gid === 0 || (platform === 'darwin' && st.gid === 80))) {return false;}
    return true;
  };
  try {
    return ok(file) && ok(path.dirname(file));
  } catch {
    return false;
  }
}

const modeOf = (p: PolicyFragment): PolicyMode => (p.cli?.mode === 'enforce' ? 'enforce' : 'watch');

/** Read, verify and intersect. Never throws. */
export function loadExtensionManagedPolicy(opts: LoadOptions = {}): ExtensionManagedPolicy {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const file = opts.file !== undefined ? opts.file : machinePolicyPath(platform, env);
  const empty: ExtensionManagedPolicy = { status: 'none', file: null, policy: {}, lockdown: false, mode: 'watch' };
  if (!file) {return empty;}
  const checkOwnership = opts.checkOwnership ?? (opts.file === undefined && platform !== 'win32');
  const machineText = readText(file);
  if (machineText === null) {return empty;}
  const lockdown = (status: string, reason: string, ceiling: PolicyFragment, profile?: PolicyFragment): ExtensionManagedPolicy => {
    const policy = mergePolicies(ceiling, profile ?? DEFAULT_LOCKDOWN);
    return { status, reason, file, policy, lockdown: true, mode: modeOf(policy), organization: policy.organization };
  };
  const invalid = (reason: string) => lockdown('invalid', reason, {}, { ai: { mode: 'off' } });
  if (machineText === false) {return invalid(`could not read ${file}`);}
  if (checkOwnership && !adminOnly(file, platform)) {
    return invalid(`${file} (or its folder) can be changed by someone other than an administrator`);
  }
  let machine: { policy: PolicyFragment; trust?: TrustAnchors };
  try {
    machine = parseMachine(machineText);
  } catch (err) {
    return invalid(err instanceof Error ? err.message : String(err));
  }
  if (!machine.trust) {
    return {
      status: 'unsigned',
      file,
      policy: machine.policy,
      lockdown: false,
      mode: modeOf(machine.policy),
      organization: machine.policy.organization
    };
  }
  const trust = machine.trust;
  const dataDir = banditDataDir(env, home);
  const folderFile = path.join(path.dirname(file), 'policy.signed.json');
  const stateFile = opts.stateFile ?? path.join(dataDir, 'policy-state.json');
  const fetchedFiles = trust.policyUrl
    ? (opts.fetchedFiles ?? [
        path.join(dataDir, 'policy.fetched.json'),
        ...DESKTOP_APP_IDS.map((id) => path.join(appLocalDataDir(id, platform, env, home), 'policy.fetched.json'))
      ])
    : [];
  const peerStateFiles =
    opts.peerStateFiles ??
    DESKTOP_APP_IDS.map((id) => path.join(appLocalDataDir(id, platform, env, home), 'policy-state.json'));
  const ownState = readState(stateFile);
  const state = mergeStates([ownState, ...peerStateFiles.map(readState)]);

  type Result = ReturnType<typeof verifySigned>;
  const outcomes: Array<{ from: string; fetched: boolean; result: Result }> = [];
  const folderText = readText(folderFile);
  if (typeof folderText === 'string' && checkOwnership && !adminOnly(folderFile, platform)) {
    outcomes.push({
      from: folderFile,
      fetched: false,
      result: { status: 'insecure-file', reason: `${folderFile} (or its folder) can be changed by someone other than an administrator` }
    });
  } else {
    outcomes.push({ from: folderFile, fetched: false, result: verifySigned({ trust, signedText: folderText, now, state, ceiling: machine.policy }) });
  }
  for (const f of fetchedFiles) {
    const text = readText(f);
    if (text === null) {continue;}
    outcomes.push({ from: f, fetched: true, result: verifySigned({ trust, signedText: text, now, state, ceiling: machine.policy }) });
  }
  let best: { from: string; result: Extract<Result, { status: 'ok' }> } | null = null;
  for (const o of outcomes) {
    if (o.result.status !== 'ok') {continue;}
    const r = o.result as Extract<Result, { status: 'ok' }>;
    if (!best || r.serial > best.result.serial) {best = { from: o.from, result: r };}
  }
  if (best) {
    const next = advanceState(ownState, best.result);
    if (JSON.stringify(next) !== JSON.stringify(ownState)) {
      try {
        fs.mkdirSync(path.dirname(stateFile), { recursive: true });
        const tmp = `${stateFile}.${process.pid}.vscode.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
        fs.renameSync(tmp, stateFile);
      } catch {
        /* a floor, not a requirement */
      }
    }
    const policy = mergePolicies(machine.policy, best.result.fragment);
    return {
      status: 'ok',
      file,
      policy,
      lockdown: false,
      mode: modeOf(policy),
      organization: policy.organization,
      signed: { from: best.from, serial: best.result.serial }
    };
  }
  const failed = outcomes.find((o) => o.fetched) ?? outcomes[0];
  const result = failed.result as { status: string; reason: string };
  return lockdown(result.status, result.reason, machine.policy, trust.lockdownProfile);
}

/* ── The MCP rule ────────────────────────────────────────────────────── */

export interface PolicyRefusal {
  control: string;
  reason: string;
}

/** `mcp.allowed` / `mcp.denied` / `mcp.managedOnly` for one server name
 *  (the CLI's mcpRefusal, word for word). */
export function mcpRefusal(p: ExtensionManagedPolicy, server: string): PolicyRefusal | null {
  const m = p.policy.mcp;
  if (!m) {return null;}
  const who = p.organization ?? 'your organization';
  if (m.denied?.includes(server)) {
    return { control: 'mcp-denied', reason: `The MCP server "${server}" is blocked by ${who}.` };
  }
  if (m.allowed && !m.allowed.includes(server)) {
    return { control: 'mcp-not-allowed', reason: `The MCP server "${server}" is not on ${who}'s list of allowed servers.` };
  }
  if (m.managedOnly && !m.allowed) {
    return { control: 'mcp-managed-only', reason: `${who} allows only MCP servers its policy lists, and it lists none.` };
  }
  return null;
}

export interface SettleOptions {
  /** Audit file (default `<bandit data>/audit/bandit-audit-<day>.jsonl`, the CLI's trail). */
  auditFile?: string;
  note?: (line: string) => void;
  now?: () => Date;
}

/** Settle a refusal under the policy's mode: the reason to refuse with
 *  (enforce), or null (none, or watch: logged and audited). One JSON line
 *  goes to the audit trail either way, in the CLI's record shape with
 *  `client: vscode`. */
export function settle(
  p: ExtensionManagedPolicy,
  refusal: PolicyRefusal | null,
  tool: string,
  opts: SettleOptions = {}
): string | null {
  if (!refusal) {return null;}
  const now = (opts.now ?? (() => new Date()))();
  const enforce = p.mode === 'enforce';
  const file =
    opts.auditFile ?? path.join(banditDataDir(), 'audit', `bandit-audit-${now.toISOString().slice(0, 10)}.jsonl`);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(
      file,
      JSON.stringify({
        at: now.toISOString(),
        kind: 'policy',
        client: 'vscode',
        action: enforce ? 'refused' : 'would-refuse',
        control: refusal.control,
        mode: p.mode,
        tool,
        reason: refusal.reason,
        status: p.status,
        ...(p.organization ? { organization: p.organization } : {})
      }) + '\n',
      { mode: 0o600 }
    );
  } catch {
    /* an audit write never stops anything */
  }
  const note = opts.note ?? ((line: string) => console.warn(line));
  if (enforce) {
    note(`[bandit][policy] refused ${tool}: ${refusal.reason}`);
    return refusal.reason;
  }
  note(`[bandit][policy] watch mode, not enforced: would refuse ${tool}: ${refusal.reason}`);
  return null;
}
