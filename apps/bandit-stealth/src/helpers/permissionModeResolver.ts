/**
 * The one place the extension works out its permission mode. The permission
 * gate (beforeToolExecute), the status-bar chip, the cycle command, the
 * composer pill's state, the system prompt and the turn telemetry all read it
 * from here so they cannot drift.
 *
 * Resolution (host-kit resolvePermissionMode does the ordering):
 *   1. BANDIT_PERMISSION_MODE / BANDIT_DANGEROUSLY_APPROVE_ALL / BANDIT_AUTO_APPROVE
 *      in the extension host's environment
 *   2. the user's own `banditStealth.agent.permissionMode` — only a value the
 *      user actually set (global / machine); the package.json default is NOT a
 *      choice, so it no longer hides the next step
 *   3. `permissions.mode` from .bandit/settings.json (host-kit has already
 *      dropped a widening value from an untrusted workspace)
 *   4. the managed policy's `agent.permissionMode`
 *   5. the product default, `auto` since 2026-12-18
 * then the managed policy's ceiling (`agent.maxPermissionMode`,
 * `agent.requireApproval`) lowers the result. A remote-control turn is held to
 * plan mode by its caller, before any of this.
 */
// Type-only: this module is loaded by code paths that unit tests exercise
// without a `vscode` mock, so callers hand in their configuration.
import type * as vscode from 'vscode';
import {
  CYCLE_MODES,
  nextCycleMode,
  resolvePermissionMode,
  widerPermissionMode,
  type PermissionMode,
  type ResolvedMode
} from '@burtson-labs/host-kit';
import { readPermissionModePolicy, type PermissionModePolicyView } from './permissionModePolicy';

export const PERMISSION_MODE_SETTING = 'agent.permissionMode';

export interface PermissionModeSources {
  /** The value the user set for `banditStealth.agent.permissionMode`, or undefined when they never did. */
  userSetting?: string;
  /** `permissions.mode` from .bandit/settings.json (trust-filtered by host-kit). */
  workspaceSettingsMode?: string;
  policy: PermissionModePolicyView;
  env?: Record<string, string | undefined>;
}

export interface EffectivePermissionMode extends ResolvedMode {
  /** With `source: 'settings'`: the VS Code setting or the workspace's .bandit/settings.json. */
  settingsOrigin?: 'user' | 'workspace';
  /** The managed ceiling, when there is one. */
  maxMode?: PermissionMode;
  organization?: string;
  /** Set when the policy file exists but could not be used (ceiling `ask`). */
  policyError?: string;
}

/** Pure: resolve from already-gathered inputs. */
export function resolveEffectivePermissionMode(src: PermissionModeSources): EffectivePermissionMode {
  const settingsMode = src.userSetting ?? src.workspaceSettingsMode;
  const resolved = resolvePermissionMode({
    settingsMode,
    env: src.env ?? process.env,
    policy: { defaultMode: src.policy.defaultMode, maxMode: src.policy.maxMode }
  });
  const out: EffectivePermissionMode = { ...resolved };
  if (resolved.source === 'settings') {
    out.settingsOrigin = src.userSetting !== undefined ? 'user' : 'workspace';
  }
  if (src.policy.maxMode) {out.maxMode = src.policy.maxMode;}
  if (src.policy.organization) {out.organization = src.policy.organization;}
  if (src.policy.error) {out.policyError = src.policy.error;}
  return out;
}

/** The organization's name for messages. */
export function policyOwner(eff: Pick<EffectivePermissionMode, 'organization'>): string {
  return eff.organization ? `${eff.organization}'s` : "your organization's";
}

/** Where the mode came from, for the chip tooltip ("from your setting"). */
export function describePermissionModeSource(eff: EffectivePermissionMode): string {
  switch (eff.source) {
    case 'override':
      return 'this session';
    case 'env':
      return 'an environment variable (BANDIT_PERMISSION_MODE)';
    case 'settings':
      return eff.settingsOrigin === 'workspace' ? "this workspace's .bandit/settings.json" : 'your setting';
    case 'policy':
      return `${policyOwner(eff)} policy`;
    case 'default':
    default:
      return 'the default';
  }
}

/** "Acme's policy allows at most ask", or null when nothing was lowered. */
export function clampMessage(eff: EffectivePermissionMode): string | null {
  if (!eff.clamped) {return null;}
  const why = eff.policyError ? ` (${eff.policyError})` : '';
  return `${policyOwner(eff)} policy allows at most ${eff.clamped.max}${why}`;
}

/** The cycle (shift+tab / chip click) under the policy ceiling. */
export function nextAllowedMode(eff: Pick<EffectivePermissionMode, 'mode' | 'maxMode'>): PermissionMode {
  return nextCycleMode(eff.mode, eff.maxMode);
}

/** The cycle modes the composer pill may offer. */
export function allowedCycleModes(maxMode: PermissionMode | undefined): PermissionMode[] {
  return CYCLE_MODES.filter((m) => !maxMode || !widerPermissionMode(m, maxMode));
}

/** True when the policy ceiling refuses `mode`. */
export function aboveCeiling(mode: PermissionMode, maxMode: PermissionMode | undefined): boolean {
  return maxMode !== undefined && widerPermissionMode(mode, maxMode);
}

// ── VS Code side ──────────────────────────────────────────────────────────────

/**
 * The value the user set, or undefined when the setting is at its default.
 * Machine-scoped, so only the user (global) value counts; VS Code never
 * applies a workspace value for it, and neither do we.
 */
export function userChosenPermissionMode(configuration: vscode.WorkspaceConfiguration): string | undefined {
  // `inspect` is absent on hand-rolled configuration fakes; treat that as unset.
  const inspected = typeof configuration.inspect === 'function'
    ? configuration.inspect<string>(PERMISSION_MODE_SETTING)
    : undefined;
  const value = inspected?.globalValue;
  return typeof value === 'string' && value.trim() ? value : undefined;
}

let workspaceSettingsMode: string | undefined;

/**
 * Remember the workspace's `permissions.mode` (from host-kit loadHookSettings)
 * for the synchronous readers — chip, pill, cycle. Refreshed whenever the
 * settings are loaded (activation, every turn).
 */
export function rememberWorkspaceSettingsMode(mode: string | undefined): void {
  workspaceSettingsMode = typeof mode === 'string' && mode.trim() ? mode : undefined;
}

const POLICY_TTL_MS = 5_000;
let policyCache: { at: number; view: PermissionModePolicyView } | undefined;
let policyReader: () => PermissionModePolicyView = () => readPermissionModePolicy();

/** The managed policy view, re-read at most every few seconds (the chip asks often). */
export function currentPermissionModePolicy(now: number = Date.now()): PermissionModePolicyView {
  if (!policyCache || now - policyCache.at > POLICY_TTL_MS) {
    policyCache = { at: now, view: policyReader() };
  }
  return policyCache.view;
}

/** Tests: replace the policy reader (and drop the cache). Pass undefined to restore. */
export function setPermissionModePolicyReaderForTests(reader: (() => PermissionModePolicyView) | undefined): void {
  policyReader = reader ?? (() => readPermissionModePolicy());
  policyCache = undefined;
}

/**
 * The effective mode right now, from `banditStealth` configuration
 * (`vscode.workspace.getConfiguration('banditStealth')`). A
 * `workspaceSettingsMode` key (even undefined) replaces the remembered
 * .bandit/settings.json value — the gate passes the one it loaded for this turn.
 */
export function effectivePermissionMode(
  configuration: vscode.WorkspaceConfiguration,
  opts: { workspaceSettingsMode?: string } = {}
): EffectivePermissionMode {
  if ('workspaceSettingsMode' in opts) {rememberWorkspaceSettingsMode(opts.workspaceSettingsMode);}
  return resolveEffectivePermissionMode({
    userSetting: userChosenPermissionMode(configuration),
    workspaceSettingsMode,
    policy: currentPermissionModePolicy(),
    env: process.env
  });
}

let clampNoticeShown = false;

/** The clamp message the first time a clamp is seen this session, else null. */
export function clampNoticeOnce(eff: EffectivePermissionMode): string | null {
  const message = clampMessage(eff);
  if (!message || clampNoticeShown) {return null;}
  clampNoticeShown = true;
  return message;
}
