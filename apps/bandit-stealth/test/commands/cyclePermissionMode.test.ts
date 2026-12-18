/**
 * The status-bar / keybinding cycle starts from the effective mode and skips
 * modes above a managed policy's ceiling.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const vs = vi.hoisted(() => ({
  globalValue: undefined as string | undefined,
  updates: [] as Array<[string, unknown]>,
  messages: [] as string[]
}));

vi.mock('vscode', () => ({
  ConfigurationTarget: { Global: 1 },
  window: { setStatusBarMessage: (m: string) => { vs.messages.push(m); } },
  workspace: {
    getConfiguration: () => ({
      get: <T>(_k: string, d?: T) => d,
      inspect: (key: string) => (key === 'agent.permissionMode' ? { key, globalValue: vs.globalValue } : undefined),
      update: async (key: string, value: unknown) => {
        vs.updates.push([key, value]);
        vs.globalValue = value as string;
      }
    })
  }
}));

import { cyclePermissionMode } from '../../src/commands/cyclePermissionMode';
import { rememberWorkspaceSettingsMode, setPermissionModePolicyReaderForTests } from '../../src/helpers/permissionModeResolver';
import type { PermissionModePolicyView } from '../../src/helpers/permissionModePolicy';

let policy: PermissionModePolicyView = {};

beforeEach(() => {
  vs.globalValue = undefined;
  vs.updates = [];
  vs.messages = [];
  policy = {};
  setPermissionModePolicyReaderForTests(() => policy);
  rememberWorkspaceSettingsMode(undefined);
});

describe('cyclePermissionMode', () => {
  it('from the auto default, the first press goes to plan', async () => {
    await cyclePermissionMode(() => undefined);
    expect(vs.updates).toEqual([['agent.permissionMode', 'plan']]);
  });

  it('under a ceiling of ask, cycles ask ↔ plan and never writes auto', async () => {
    policy = { maxMode: 'ask', organization: 'Acme' };
    setPermissionModePolicyReaderForTests(() => policy);
    vs.globalValue = 'ask';
    await cyclePermissionMode(() => undefined);
    await cyclePermissionMode(() => undefined);
    await cyclePermissionMode(() => undefined);
    expect(vs.updates.map(([, v]) => v)).toEqual(['plan', 'ask', 'plan']);
  });

  it('the auto default lowered to ask by a ceiling cycles to plan', async () => {
    policy = { maxMode: 'ask' };
    setPermissionModePolicyReaderForTests(() => policy);
    await cyclePermissionMode(() => undefined);
    expect(vs.updates).toEqual([['agent.permissionMode', 'plan']]);
  });

  it('with a ceiling of plan there is nothing to switch to, and it says so', async () => {
    policy = { maxMode: 'plan', organization: 'Acme' };
    setPermissionModePolicyReaderForTests(() => policy);
    await cyclePermissionMode(() => undefined);
    expect(vs.updates).toEqual([]);
    expect(vs.messages[0]).toContain("Acme's policy allows at most plan");
  });
});
