/**
 * Contract tests for `buildBeforeToolExecute` — the per-call permission
 * gate extracted out of performToolUseCompletion in Phase E.
 *
 * These pin the load-bearing behaviors the extraction was meant to
 * preserve: hook denial, policy deny, the four card-resolution branches
 * (once / session / save / deny), turn-local auto-grant dedup, inflight
 * promise sharing for parallel duplicate calls, and the
 * `agent.autoApproveEdits` config bypass. A regression in any of these
 * is a user-visible UX bug (duplicate prompts, missed denials, the deny-
 * with-notes phrasing the model relies on to NOT retry the same call),
 * not a refactor miss.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEntry } from '../../src/services/conversationTypes';
import { TurnState } from '../../src/agent/turnState';

const vscodeMock = vi.hoisted(() => ({
  autoApproveEdits: false as boolean,
  // undefined = the user never set banditStealth.agent.permissionMode.
  permissionMode: 'ask' as string | undefined
}));

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: () => ({
      get: <T>(key: string, defaultValue?: T) => {
        if (key === 'agent.autoApproveEdits') return vscodeMock.autoApproveEdits as unknown as T;
        if (key === 'agent.permissionMode') return (vscodeMock.permissionMode ?? defaultValue) as unknown as T;
        return defaultValue;
      },
      // The resolver reads only what the user set (permissionModeResolver).
      inspect: (key: string) =>
        key === 'agent.permissionMode' ? { key, globalValue: vscodeMock.permissionMode } : undefined
    })
  }
}));

const hostKitMock = vi.hoisted(() => ({
  runHooks: vi.fn<(...args: unknown[]) => Promise<Array<{ exitCode: number; stderr: string; stdout: string }>>>(
    async () => []
  ),
  evaluatePermission: vi.fn<(...args: unknown[]) => 'allow' | 'ask' | 'deny'>(() => 'allow'),
  mergePolicies: vi.fn((a: unknown, _b: unknown) => a),
  persistAllowEntry: vi.fn(async () => undefined),
  previewText: (s: string) => s
}));

vi.mock('@burtson-labs/host-kit', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    runHooks: hostKitMock.runHooks,
    evaluatePermission: hostKitMock.evaluatePermission,
    mergePolicies: hostKitMock.mergePolicies,
    persistAllowEntry: hostKitMock.persistAllowEntry,
    previewText: hostKitMock.previewText,
    SessionPermissionStore: class FakeStore {
      private allow = new Set<string>();
      grant(name: string, primary?: string) { this.allow.add(primary ? `${name}:${primary}` : name); }
      // Mirrors the real store: user-driven grants store a pre-computed rule
      // verbatim so the stored scope matches what the card rendered.
      grantRule(rule: string) { this.allow.add(rule); }
      toPolicy() { return { allow: [...this.allow], deny: [], ask: [] }; }
    }
  };
});

import { SessionPermissionStore, AutoApprovalLedger, type HookSettings } from '@burtson-labs/host-kit';
import { buildBeforeToolExecute, securityGuardWithDefault, type BeforeToolExecuteDeps } from '../../src/agent/beforeToolExecute';
import { setPermissionModePolicyReaderForTests } from '../../src/helpers/permissionModeResolver';
import type { PermissionModePolicyView } from '../../src/helpers/permissionModePolicy';
import type { PermissionGateService } from '../../src/provider/services/permissionGateService';

interface FakeGate {
  service: PermissionGateService;
  resolveNext: (choice: 'once' | 'session' | 'save' | 'deny', notes?: string) => Promise<void>;
  callCount: () => number;
  pendingCount: () => number;
  waitForPending: () => Promise<void>;
}

function makeFakeGate(): FakeGate {
  const resolvers: Array<(v: { choice: 'once' | 'session' | 'save' | 'deny'; notes?: string }) => void> = [];
  let calls = 0;
  const service = {
    request: () => {
      calls += 1;
      return new Promise<{ choice: 'once' | 'session' | 'save' | 'deny'; notes?: string }>((resolve) => {
        resolvers.push(resolve);
      });
    }
  } as unknown as PermissionGateService;
  const waitForPending = async () => {
    // beforeToolExecute reaches `permissionGate.request()` only after a
    // chain of awaits (runHooks → mergePolicies → turnLog.append →
    // notifyUser). Flush the microtask queue until a resolver lands or
    // we time out — both paths surface a clean failure message.
    for (let i = 0; i < 50 && resolvers.length === 0; i++) {
      await new Promise((r) => setImmediate(r));
    }
    if (resolvers.length === 0) throw new Error('no pending permission request to resolve after wait');
  };
  return {
    service,
    resolveNext: async (choice, notes) => {
      await waitForPending();
      const r = resolvers.shift()!;
      r({ choice, notes });
    },
    callCount: () => calls,
    pendingCount: () => resolvers.length,
    waitForPending
  };
}

function makeEntry(): ConversationEntry {
  return { id: 'a-1', role: 'assistant', content: '', timestamp: 0, payload: '' };
}

function makeTurnLog() {
  const entries: Array<Record<string, unknown>> = [];
  return {
    log: {
      filePath: '/tmp/turn.jsonl',
      append: async (entry: Record<string, unknown>) => { entries.push(entry); }
    } as unknown as BeforeToolExecuteDeps['turnLog'],
    entries
  };
}

function makeDeps(overrides: Partial<BeforeToolExecuteDeps> = {}): BeforeToolExecuteDeps {
  const gate = makeFakeGate();
  return {
    state: new TurnState(makeEntry()),
    assistantEntry: makeEntry(),
    permissionGate: gate.service,
    permissionStore: new SessionPermissionStore(),
    // These tests pin the later layers (hooks, policy, cards, modes), several
    // with calls the security guard would stop first; the guard has its own
    // tests at the end, with the default settings.
    hookSettings: {
      permissions: { allow: [], deny: [], ask: [] },
      security: { guard: { enabled: false } }
    } as unknown as HookSettings,
    workspaceRoot: '/tmp/ws',
    userGoal: 'do the thing',
    turnLog: null,
    notifyUser: vi.fn(),
    autoLedger: new AutoApprovalLedger(),
    ...overrides
  };
}

let policyView: PermissionModePolicyView = {};

beforeEach(() => {
  vscodeMock.autoApproveEdits = false;
  vscodeMock.permissionMode = 'ask';
  // Never the real machine policy file (this Mac is enrolled in an org).
  policyView = {};
  setPermissionModePolicyReaderForTests(() => policyView);
  hostKitMock.runHooks.mockReset();
  hostKitMock.runHooks.mockResolvedValue([]);
  hostKitMock.evaluatePermission.mockReset();
  hostKitMock.evaluatePermission.mockReturnValue('allow');
  hostKitMock.mergePolicies.mockClear();
  hostKitMock.persistAllowEntry.mockClear();
});

describe('buildBeforeToolExecute', () => {
  it('denies when a PreToolUse hook exits non-zero, with the hook stderr as the reason', async () => {
    const { log, entries } = makeTurnLog();
    hostKitMock.runHooks.mockResolvedValueOnce([{ exitCode: 1, stderr: 'blocked by policy script', stdout: '' }]);
    const before = buildBeforeToolExecute(makeDeps({ turnLog: log }));

    const result = await before({ name: 'run_command', params: { cmd: 'rm', args: '-rf /' } });

    expect(result).toEqual({ allow: false, reason: 'blocked by policy script' });
    expect(entries[0]).toMatchObject({ type: 'permission-denied', source: 'hook', name: 'run_command' });
  });

  it('denies when policy returns "deny" without ever opening a card', async () => {
    const { log, entries } = makeTurnLog();
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValueOnce('deny');
    const before = buildBeforeToolExecute(makeDeps({ turnLog: log, permissionGate: gate.service }));

    const result = await before({ name: 'write_file', params: { path: 'foo.ts', content: 'x' } });

    expect(result).toMatchObject({ allow: false });
    expect((result as { reason: string }).reason).toContain('denied by permission policy');
    expect(gate.callCount()).toBe(0);
    expect(entries[0]).toMatchObject({ type: 'permission-denied', source: 'policy' });
  });

  it('on "ask" → user picks "once": allows, sets toolStartedAt, logs the decision', async () => {
    const { log, entries } = makeTurnLog();
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ turnLog: log, permissionGate: gate.service });
    const before = buildBeforeToolExecute(deps);

    const pending = before({ name: 'write_file', params: { path: 'foo.ts', content: 'x' } });
    await gate.resolveNext('once');
    const result = await pending;

    expect(result).toEqual({ allow: true });
    expect(deps.state.toolStartedAt.get('write_file')).toBeTypeOf('number');
    expect(entries.some((e) => e.type === 'permission-decision' && e.choice === 'once')).toBe(true);
  });

  // Previously this stored the bare tool name, so approving `git status` for
  // the session authorized every shell command — `rm -rf /` included. The
  // stored rule is now the command shape the card rendered.
  it('on "ask" → "session": stores the command-shaped rule, not the whole tool', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service });
    const grantRuleSpy = vi.spyOn(deps.permissionStore, 'grantRule');
    const before = buildBeforeToolExecute(deps);

    const pending = before({ name: 'run_command', params: { cmd: 'git', args: 'status' } });
    await gate.resolveNext('session');
    await pending;

    expect(grantRuleSpy).toHaveBeenCalledWith('run_command:git status*');
    expect(grantRuleSpy).toHaveBeenCalledTimes(1);
  });

  it('on "ask" → "save": persists exactly the rule the card showed', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service, workspaceRoot: '/tmp/ws' });
    const grantRuleSpy = vi.spyOn(deps.permissionStore, 'grantRule');
    const before = buildBeforeToolExecute(deps);

    const pending = before({ name: 'write_file', params: { path: 'foo.ts', content: 'x' } });
    await gate.resolveNext('save');
    await pending;
    // persistAllowEntry is fire-and-forget — flush the microtask queue.
    await new Promise((r) => setImmediate(r));

    // Path-narrow, not tool-broad: one click on one file's card must not
    // persist blanket write access to the whole project.
    expect(grantRuleSpy).toHaveBeenCalledWith('write_file:foo.ts');
    expect(hostKitMock.persistAllowEntry).toHaveBeenCalledWith('/tmp/ws', 'write_file:foo.ts');
  });

  it('never persists a rule wider than the tool the card was for', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service, workspaceRoot: '/tmp/ws' });
    const before = buildBeforeToolExecute(deps);

    const pending = before({
      name: 'run_command',
      params: { cmd: 'npx', args: 'create-vite my-app --template react' }
    });
    await gate.resolveNext('save');
    await pending;
    await new Promise((r) => setImmediate(r));

    // The old code persisted `run_command:npx`, pre-approving every future
    // `npx <anything>` across every session.
    expect(hostKitMock.persistAllowEntry).toHaveBeenCalledWith(
      '/tmp/ws',
      'run_command:npx create-vite*'
    );
  });

  it('on "ask" → "deny" with notes: builds a guidance-aware reason that tells the model NOT to retry', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const pending = before({ name: 'run_command', params: { cmd: 'rm', args: '-rf node_modules' } });
    await gate.resolveNext('deny', 'use git clean instead');
    const result = await pending;

    expect(result.allow).toBe(false);
    const reason = (result as { reason: string }).reason;
    expect(reason).toContain('use git clean instead');
    expect(reason).toContain('Do not retry this tool call with the same arguments');
    expect(reason).toContain('adjust your plan based on the user\'s guidance');
  });

  it('after "once", a second call for the same (tool, primary) skips the gate (turn-local auto-grant)', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const first = before({ name: 'apply_edit', params: { path: 'a.ts' } });
    await gate.resolveNext('once');
    await first;
    const second = await before({ name: 'apply_edit', params: { path: 'a.ts' } });

    expect(second).toEqual({ allow: true });
    expect(gate.callCount()).toBe(1); // only the first call opened a card
  });

  it('two parallel calls for the same (tool, primary) share one card (inflight dedup)', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const first = before({ name: 'apply_edit', params: { path: 'a.ts' } });
    // Let the first call populate the inflight map before we kick off
    // the second — production calls are serialized through agent-core's
    // for-await loop, so this mirrors the real path (the test isn't
    // probing a hypothetical truly-parallel race).
    await gate.waitForPending();
    const second = before({ name: 'apply_edit', params: { path: 'a.ts' } });
    // Flush microtasks so `second` reaches the inflight check + awaits
    // the shared promise rather than racing past it.
    await new Promise((r) => setImmediate(r));

    expect(gate.callCount()).toBe(1);

    await gate.resolveNext('once');
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual({ allow: true });
    expect(r2).toEqual({ allow: true });
    expect(gate.pendingCount()).toBe(0);
  });

  it('when agent.autoApproveEdits is on, edit tools bypass the card but run_command does not', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    vscodeMock.autoApproveEdits = true;
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const editResult = await before({ name: 'write_file', params: { path: 'foo.ts', content: 'x' } });
    expect(editResult).toEqual({ allow: true });
    expect(gate.callCount()).toBe(0);

    // run_command still requires an explicit choice.
    const runPending = before({ name: 'run_command', params: { cmd: 'ls' } });
    await gate.waitForPending();
    expect(gate.callCount()).toBe(1);
    await gate.resolveNext('once');
    await runPending;
  });

  it('allow path sets state.toolStartedAt on every branch (auto-grant, autoApprove, post-card)', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service });
    const before = buildBeforeToolExecute(deps);

    // post-card path
    const p1 = before({ name: 'write_file', params: { path: 'a.ts', content: 'x' } });
    await gate.resolveNext('once');
    await p1;
    expect(deps.state.toolStartedAt.get('write_file')).toBeTypeOf('number');

    // turn-local auto-grant path (same key as p1)
    deps.state.toolStartedAt.delete('write_file');
    await before({ name: 'write_file', params: { path: 'a.ts', content: 'y' } });
    expect(deps.state.toolStartedAt.get('write_file')).toBeTypeOf('number');

    // autoApprove path
    vscodeMock.autoApproveEdits = true;
    deps.state.toolStartedAt.delete('apply_edit');
    await before({ name: 'apply_edit', params: { path: 'b.ts' } });
    expect(deps.state.toolStartedAt.get('apply_edit')).toBeTypeOf('number');
  });
});

/**
 * Auto mode and the destructive-action floor, exercised through the extension
 * gate rather than host-kit directly — the two hosts previously open-coded
 * their own precedence and drifted, so the wiring is what needs pinning here.
 */
describe('permission modes', () => {
  it('auto mode runs routine calls with no card', async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = 'auto';
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service });
    const before = buildBeforeToolExecute(deps);

    const result = await before({ name: 'apply_edit', params: { path: 'src/a.ts' } });

    expect(result).toEqual({ allow: true });
    expect(gate.callCount()).toBe(0);
    expect(deps.autoLedger.size()).toBe(1);
  });

  it('auto mode still shows a card for elevated calls', async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = 'auto';
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service });
    const before = buildBeforeToolExecute(deps);

    const pending = before({ name: 'run_command', params: { cmd: 'npm', args: 'install' } });
    await gate.waitForPending();
    expect(gate.callCount()).toBe(1);
    await gate.resolveNext('once');
    await pending;
  });

  // The floor. If this stops holding, auto mode has become a bypass.
  it('auto mode NEVER skips the card for a destructive call', async () => {
    for (const call of [
      { name: 'delete_file', params: { path: 'src/a.ts' } },
      { name: 'run_command', params: { cmd: 'rm', args: '-rf build' } },
      { name: 'run_command', params: { cmd: 'git', args: 'push --force origin main' } },
      { name: 'apply_edit', params: { path: '../../etc/hosts' } }
    ]) {
      const gate = makeFakeGate();
      vscodeMock.permissionMode = 'auto';
      hostKitMock.evaluatePermission.mockReturnValue('ask');
      const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

      const pending = before(call);
      await gate.waitForPending();
      expect(gate.callCount(), JSON.stringify(call)).toBe(1);
      await gate.resolveNext('deny');
      await pending;
    }
  });

  // A saved allow rule must not be able to wave through a destructive call.
  it('a policy that says allow cannot waive the floor', async () => {
    const gate = makeFakeGate();
    hostKitMock.evaluatePermission.mockReturnValue('allow');
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const pending = before({ name: 'run_command', params: { cmd: 'git', args: 'push --force' } });
    await gate.waitForPending();
    expect(gate.callCount()).toBe(1);
    await gate.resolveNext('deny');
    await pending;
  });

  it('the autoApproveEdits toggle cannot silently write outside the workspace', async () => {
    const gate = makeFakeGate();
    vscodeMock.autoApproveEdits = true;
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const pending = before({ name: 'write_file', params: { path: '../../../etc/hosts', content: 'x' } });
    await gate.waitForPending();
    expect(gate.callCount()).toBe(1);
    await gate.resolveNext('deny');
    await pending;
  });

  it('dangerous mode skips every card, including destructive ones', async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = 'dangerous';
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service }));

    const result = await before({ name: 'run_command', params: { cmd: 'rm', args: '-rf /' } });

    expect(result).toEqual({ allow: true });
    expect(gate.callCount()).toBe(0);
  });

  // A remote-control turn is text that arrived from the gateway. The remote
  // surface is promised plan mode, so the local setting — even `dangerous`
  // — does not apply to it: writes and commands are denied, reads run.
  it('holds a remote-control turn to plan mode whatever the local mode is', async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = 'dangerous';
    vscodeMock.autoApproveEdits = true;
    hostKitMock.evaluatePermission.mockReturnValue('allow');
    let remote = true;
    const before = buildBeforeToolExecute(makeDeps({ permissionGate: gate.service, isRemoteTurn: () => remote }));

    const write = await before({ name: 'write_file', params: { path: 'foo.ts', content: 'x' } });
    expect(write).toMatchObject({ allow: false });
    expect((write as { reason: string }).reason).toContain('plan mode');
    const cmd = await before({ name: 'run_command', params: { cmd: 'npm', args: 'test' } });
    expect(cmd).toMatchObject({ allow: false });
    const read = await before({ name: 'read_file', params: { path: 'foo.ts' } });
    expect(read).toEqual({ allow: true });
    expect(gate.callCount()).toBe(0);

    // Back at the keyboard, the local mode applies again.
    remote = false;
    expect(await before({ name: 'write_file', params: { path: 'foo.ts', content: 'x' } })).toEqual({ allow: true });
  });
});

describe('security guard: on by default, as in the CLI and the agent runner', () => {
  it('blocks a catastrophic command with no security settings at all', async () => {
    const gate = makeFakeGate();
    const before = buildBeforeToolExecute(
      makeDeps({
        permissionGate: gate.service,
        hookSettings: { permissions: { allow: [], deny: [], ask: [] } } as unknown as HookSettings
      })
    );
    const r = await before({ name: 'run_command', params: { cmd: 'rm', args: '-rf /' } });
    expect(r.allow).toBe(false);
    expect(r.reason).toContain('security guard blocked');
    expect(gate.callCount()).toBe(0);
  });

  it('security.guard.enabled: false turns it off', async () => {
    vscodeMock.permissionMode = 'dangerous';
    const deps = makeDeps({
      hookSettings: {
        permissions: { allow: [], deny: [], ask: [] },
        security: { guard: { enabled: false } }
      } as unknown as HookSettings
    });
    const before = buildBeforeToolExecute(deps);
    const r = await before({ name: 'run_command', params: { cmd: 'rm', args: '-rf /' } });
    expect(r).toEqual({ allow: true });
  });

  it('keeps the user\'s extra rules when defaulting it on', () => {
    expect(securityGuardWithDefault(undefined)).toEqual({ enabled: true });
    expect(securityGuardWithDefault({ blockCommands: ['x'] })).toEqual({ enabled: true, blockCommands: ['x'] });
    expect(securityGuardWithDefault({ enabled: false })).toEqual({ enabled: false });
  });
});

/**
 * Auto became the default on 2026-12-18. The gate goes through the shared
 * resolver, so an unset setting, the workspace file and the managed policy
 * all reach it.
 */
describe('permission mode resolution in the gate', () => {
  it('an unset setting runs in auto: a routine call needs no card', async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = undefined;
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service });
    const result = await buildBeforeToolExecute(deps)({ name: 'apply_edit', params: { path: 'src/a.ts' } });
    expect(result).toEqual({ allow: true });
    expect(gate.callCount()).toBe(0);
  });

  it('with the setting unset, .bandit/settings.json permissions.mode applies', async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = undefined;
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({
      permissionGate: gate.service,
      hookSettings: { permissions: { allow: [], deny: [], ask: [], mode: 'ask' } } as unknown as HookSettings
    });
    const pending = buildBeforeToolExecute(deps)({ name: 'apply_edit', params: { path: 'src/a.ts' } });
    await gate.waitForPending();
    expect(gate.callCount()).toBe(1);
    await gate.resolveNext('once');
    await pending;
  });

  it("a managed ceiling of ask lowers the user's auto: the routine call shows a card", async () => {
    const gate = makeFakeGate();
    vscodeMock.permissionMode = 'auto';
    policyView = { maxMode: 'ask', organization: 'Acme' };
    setPermissionModePolicyReaderForTests(() => policyView);
    hostKitMock.evaluatePermission.mockReturnValue('ask');
    const deps = makeDeps({ permissionGate: gate.service });
    const pending = buildBeforeToolExecute(deps)({ name: 'apply_edit', params: { path: 'src/a.ts' } });
    await gate.waitForPending();
    expect(gate.callCount()).toBe(1);
    await gate.resolveNext('once');
    await pending;
  });
});
