/**
 * The extension's permission-mode resolver (auto default since 2026-12-18)
 * and the managed policy reader behind it: default auto, the user's own
 * setting wins, the .bandit/settings.json fallback, the policy default, the
 * ceiling (maxPermissionMode / requireApproval), fail closed on a broken
 * policy file, and the cycle under a ceiling.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const vscodeMock = {
  inspected: undefined as Record<string, unknown> | undefined
};

const configuration = {
  get: <T>(_key: string, defaultValue?: T) => defaultValue,
  inspect: (key: string) =>
    key === 'agent.permissionMode' ? { key, defaultValue: 'auto', ...vscodeMock.inspected } : undefined
} as unknown as import('vscode').WorkspaceConfiguration;

import {
  aboveCeiling,
  allowedCycleModes,
  clampMessage,
  clampNoticeOnce,
  describePermissionModeSource,
  effectivePermissionMode,
  nextAllowedMode,
  rememberWorkspaceSettingsMode,
  resolveEffectivePermissionMode,
  setPermissionModePolicyReaderForTests,
  userChosenPermissionMode
} from '../../src/helpers/permissionModeResolver';
import { readPermissionModePolicy, type PermissionModePolicyView } from '../../src/helpers/permissionModePolicy';

const noEnv = {};

const writePolicy = (body: string) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-ext-mode-')), 'policy.json');
  fs.writeFileSync(file, body);
  return file;
};

describe('resolveEffectivePermissionMode', () => {
  it('defaults to auto when nobody chose', () => {
    const eff = resolveEffectivePermissionMode({ policy: {}, env: noEnv });
    expect(eff).toMatchObject({ mode: 'auto', source: 'default' });
    expect(eff.clamped).toBeUndefined();
    expect(describePermissionModeSource(eff)).toBe('the default');
  });

  it("the user's own setting wins over the workspace file and the policy default", () => {
    const eff = resolveEffectivePermissionMode({
      userSetting: 'ask',
      workspaceSettingsMode: 'plan',
      policy: { defaultMode: 'plan' },
      env: noEnv
    });
    expect(eff).toMatchObject({ mode: 'ask', source: 'settings', settingsOrigin: 'user' });
    expect(describePermissionModeSource(eff)).toBe('your setting');
  });

  it('falls back to .bandit/settings.json when the setting is unset', () => {
    const eff = resolveEffectivePermissionMode({ workspaceSettingsMode: 'plan', policy: { defaultMode: 'ask' }, env: noEnv });
    expect(eff).toMatchObject({ mode: 'plan', source: 'settings', settingsOrigin: 'workspace' });
    expect(describePermissionModeSource(eff)).toBe("this workspace's .bandit/settings.json");
  });

  it("uses the policy default when neither the user nor the workspace chose", () => {
    const eff = resolveEffectivePermissionMode({ policy: { defaultMode: 'ask', organization: 'Acme' }, env: noEnv });
    expect(eff).toMatchObject({ mode: 'ask', source: 'policy' });
    expect(describePermissionModeSource(eff)).toBe("Acme's policy");
  });

  it('the environment still wins over everything but the ceiling', () => {
    expect(
      resolveEffectivePermissionMode({ userSetting: 'auto', policy: {}, env: { BANDIT_PERMISSION_MODE: 'plan' } })
    ).toMatchObject({ mode: 'plan', source: 'env' });
  });

  it('the ceiling lowers a wider choice and says so', () => {
    const eff = resolveEffectivePermissionMode({
      userSetting: 'auto',
      policy: { maxMode: 'ask', organization: 'Acme' },
      env: noEnv
    });
    expect(eff).toMatchObject({ mode: 'ask', source: 'settings', maxMode: 'ask', clamped: { requested: 'auto', max: 'ask' } });
    expect(clampMessage(eff)).toBe("Acme's policy allows at most ask");
    // The product default is lowered too.
    expect(resolveEffectivePermissionMode({ policy: { maxMode: 'plan' }, env: noEnv })).toMatchObject({
      mode: 'plan',
      clamped: { requested: 'auto', max: 'plan' }
    });
    // A narrower choice is left alone.
    expect(resolveEffectivePermissionMode({ userSetting: 'plan', policy: { maxMode: 'ask' }, env: noEnv }).clamped).toBeUndefined();
  });

  it('a broken policy file caps at ask and the message carries the reason', () => {
    const file = writePolicy('{not json');
    const eff = resolveEffectivePermissionMode({ policy: readPermissionModePolicy(file), env: noEnv });
    expect(eff.mode).toBe('ask');
    expect(clampMessage(eff)).toBe(
      `your organization's policy allows at most ask (the managed policy at ${file} could not be used (not valid JSON))`
    );
  });
});

describe('readPermissionModePolicy', () => {
  it('no file: no policy', () => {
    expect(readPermissionModePolicy(path.join(os.tmpdir(), 'no-such-dir-bandit-mode', 'policy.json'))).toEqual({});
  });

  it('reads the default, the ceiling and the organization', () => {
    expect(readPermissionModePolicy(writePolicy('{"organization":"Acme","version":1}'))).toEqual({ organization: 'Acme' });
    expect(
      readPermissionModePolicy(
        writePolicy('{"organization":"Acme","agent":{"permissionMode":"ask","maxPermissionMode":"auto"}}')
      )
    ).toEqual({ organization: 'Acme', defaultMode: 'ask', maxMode: 'auto' });
  });

  it('requireApproval caps at ask, the smaller of that and an explicit ceiling', () => {
    expect(readPermissionModePolicy(writePolicy('{"agent":{"requireApproval":true}}'))).toEqual({ maxMode: 'ask' });
    expect(
      readPermissionModePolicy(writePolicy('{"agent":{"requireApproval":true,"maxPermissionMode":"dangerous"}}'))
    ).toEqual({ maxMode: 'ask' });
    expect(
      readPermissionModePolicy(writePolicy('{"agent":{"requireApproval":true,"maxPermissionMode":"plan"}}'))
    ).toEqual({ maxMode: 'plan' });
    expect(readPermissionModePolicy(writePolicy('{"agent":{"requireApproval":false}}'))).toEqual({});
  });

  it('an unknown default is ignored; an unknown ceiling fails closed', () => {
    expect(readPermissionModePolicy(writePolicy('{"agent":{"permissionMode":"turbo"}}'))).toEqual({});
    const file = writePolicy('{"agent":{"maxPermissionMode":"turbo"}}');
    expect(readPermissionModePolicy(file)).toEqual({
      maxMode: 'ask',
      error: `the managed policy at ${file} could not be used (agent.maxPermissionMode "turbo" is not a mode)`
    });
  });

  it('fails closed on a file it cannot use', () => {
    for (const [body, reason] of [
      ['{not json', 'not valid JSON'],
      ['[]', 'not a JSON object'],
      ['{"agent":[]}', 'agent must be an object'],
      ['{"agent":{"permissionMode":1}}', 'agent.permissionMode must be a string'],
      ['{"agent":{"maxPermissionMode":false}}', 'agent.maxPermissionMode must be a string'],
      ['{"agent":{"requireApproval":"yes"}}', 'agent.requireApproval must be true or false']
    ]) {
      const file = writePolicy(body);
      const view = readPermissionModePolicy(file);
      expect(view.maxMode).toBe('ask');
      expect(view.error).toBe(`the managed policy at ${file} could not be used (${reason})`);
    }
  });
});

describe('the cycle under a ceiling', () => {
  it('rotates ask → auto → plan with no ceiling', () => {
    expect(nextAllowedMode({ mode: 'ask' })).toBe('auto');
    expect(nextAllowedMode({ mode: 'auto' })).toBe('plan');
    expect(nextAllowedMode({ mode: 'plan' })).toBe('ask');
  });

  it('skips modes above the ceiling', () => {
    expect(nextAllowedMode({ mode: 'ask', maxMode: 'ask' })).toBe('plan');
    expect(nextAllowedMode({ mode: 'plan', maxMode: 'ask' })).toBe('ask');
    expect(nextAllowedMode({ mode: 'plan', maxMode: 'plan' })).toBe('plan');
    expect(allowedCycleModes('ask')).toEqual(['ask', 'plan']);
    expect(allowedCycleModes(undefined)).toEqual(['ask', 'auto', 'plan']);
    expect(aboveCeiling('auto', 'ask')).toBe(true);
    expect(aboveCeiling('plan', 'ask')).toBe(false);
    expect(aboveCeiling('auto', undefined)).toBe(false);
  });
});

describe('effectivePermissionMode (VS Code side)', () => {
  let policy: PermissionModePolicyView = {};
  beforeEach(() => {
    vscodeMock.inspected = undefined;
    policy = {};
    setPermissionModePolicyReaderForTests(() => policy);
    rememberWorkspaceSettingsMode(undefined);
  });

  it('the package default is not a choice: only a value the user set counts', () => {
    expect(userChosenPermissionMode(configuration)).toBeUndefined();
    expect(effectivePermissionMode(configuration)).toMatchObject({ mode: 'auto', source: 'default' });
    vscodeMock.inspected = { globalValue: 'ask' };
    expect(userChosenPermissionMode(configuration)).toBe('ask');
    expect(effectivePermissionMode(configuration)).toMatchObject({ mode: 'ask', source: 'settings', settingsOrigin: 'user' });
  });

  it('a workspace value of a machine-scoped setting is not the user choosing', () => {
    vscodeMock.inspected = { workspaceValue: 'dangerous', workspaceFolderValue: 'dangerous' };
    expect(userChosenPermissionMode(configuration)).toBeUndefined();
    expect(effectivePermissionMode(configuration).mode).toBe('auto');
  });

  it('remembers the workspace file value for the synchronous readers', () => {
    rememberWorkspaceSettingsMode('plan');
    expect(effectivePermissionMode(configuration)).toMatchObject({ mode: 'plan', settingsOrigin: 'workspace' });
    expect(effectivePermissionMode(configuration, { workspaceSettingsMode: undefined }).mode).toBe('auto');
  });

  it('shows the clamp notice once per session', () => {
    policy = { maxMode: 'ask', organization: 'Acme' };
    setPermissionModePolicyReaderForTests(() => policy);
    vscodeMock.inspected = { globalValue: 'auto' };
    const eff = effectivePermissionMode(configuration);
    expect(clampNoticeOnce(eff)).toBe("Acme's policy allows at most ask");
    expect(clampNoticeOnce(eff)).toBeNull();
  });
});
