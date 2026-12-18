/**
 * The managed policy's view of the agent permission mode, read from the
 * machine policy file (the same file and keys the Stealth IDE and the Bandit
 * CLI honour — bandit-stealth docs/enterprise/managed-policy.md):
 *
 *   agent.permissionMode      the mode a device starts in when the user has
 *                             not chosen one (`defaultMode`)
 *   agent.maxPermissionMode   the widest mode the device may run in (`maxMode`)
 *   agent.requireApproval     `true` caps the mode at `ask` — the smaller of
 *                             that and an explicit maxPermissionMode wins
 *
 * Missing file: no policy ({}). A file that exists but cannot be read or
 * parsed, or whose `agent` keys have the wrong type: fail closed — `maxMode:
 * 'ask'` with the reason, as remoteControlPolicy.ts does for
 * `features.remoteControl`. An unknown `agent.permissionMode` value is ignored
 * (a newer policy may name a mode this build does not know); an unknown
 * `agent.maxPermissionMode` caps at `ask`, because ignoring a ceiling would
 * widen the device. Only the machine file is read; the extension does not
 * verify signed policies. The ceiling applies directly here — the extension has
 * no watch mode.
 */
import * as fs from 'fs';
import { isPermissionMode, machinePolicyPath, widerPermissionMode, type PermissionMode } from '@burtson-labs/host-kit';

export interface PermissionModePolicyView {
  /** `agent.permissionMode`: fills the gap when nobody chose a mode. */
  defaultMode?: string;
  /** The ceiling: `agent.maxPermissionMode`, lowered to `ask` by `agent.requireApproval`. */
  maxMode?: PermissionMode;
  /** `organization` from the policy file, for messages. */
  organization?: string;
  /** Set when the file exists but could not be used (the ceiling is then `ask`). */
  error?: string;
}

/** `policyFile` overrides the machine policy path (tests). */
export function readPermissionModePolicy(policyFile: string = machinePolicyPath()): PermissionModePolicyView {
  const unusable = (reason: string, organization?: string): PermissionModePolicyView => ({
    maxMode: 'ask',
    ...(organization ? { organization } : {}),
    error: `the managed policy at ${policyFile} could not be used (${reason})`
  });
  let raw: string;
  try {
    raw = fs.readFileSync(policyFile, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {return {};}
    return unusable(`could not read it: ${code ?? String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return unusable('not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return unusable('not a JSON object');
  }
  const policy = parsed as { organization?: unknown; agent?: unknown };
  const organization =
    typeof policy.organization === 'string' && policy.organization.trim() ? policy.organization.trim() : undefined;
  const withOrg = (view: PermissionModePolicyView): PermissionModePolicyView =>
    organization ? { ...view, organization } : view;
  if (policy.agent === undefined) {return withOrg({});}
  if (!policy.agent || typeof policy.agent !== 'object' || Array.isArray(policy.agent)) {
    return unusable('agent must be an object', organization);
  }
  const agent = policy.agent as { permissionMode?: unknown; maxPermissionMode?: unknown; requireApproval?: unknown };
  if (agent.permissionMode !== undefined && typeof agent.permissionMode !== 'string') {
    return unusable('agent.permissionMode must be a string', organization);
  }
  if (agent.maxPermissionMode !== undefined && typeof agent.maxPermissionMode !== 'string') {
    return unusable('agent.maxPermissionMode must be a string', organization);
  }
  if (agent.requireApproval !== undefined && typeof agent.requireApproval !== 'boolean') {
    return unusable('agent.requireApproval must be true or false', organization);
  }

  const view: PermissionModePolicyView = {};
  const defaultMode = agent.permissionMode?.trim().toLowerCase();
  if (defaultMode && isPermissionMode(defaultMode)) {view.defaultMode = defaultMode;}

  let maxMode: PermissionMode | undefined;
  const explicitMax = agent.maxPermissionMode?.trim().toLowerCase();
  if (explicitMax) {
    if (!isPermissionMode(explicitMax)) {
      return unusable(`agent.maxPermissionMode "${agent.maxPermissionMode}" is not a mode`, organization);
    }
    maxMode = explicitMax;
  }
  if (agent.requireApproval === true && (!maxMode || widerPermissionMode(maxMode, 'ask'))) {
    maxMode = 'ask';
  }
  if (maxMode) {view.maxMode = maxMode;}
  return withOrg(view);
}
