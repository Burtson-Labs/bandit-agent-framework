/**
 * `features.remoteControl` in the machine policy file: `false` means the
 * organization turned live remote sessions off, so `/remote on` is refused.
 * The same key the Stealth IDE and the Bandit CLI honour (bandit-stealth
 * docs/enterprise/managed-policy.md).
 *
 * Missing file: allowed. A file that exists but cannot be read or parsed, or
 * whose `features` / `features.remoteControl` has the wrong type: refused
 * (fail closed, as host-kit readPolicyOffline does for `network.offline`).
 * Only the machine file is read here; the extension does not verify signed
 * policies.
 */
import * as fs from 'fs';
import { machinePolicyPath } from '@burtson-labs/host-kit';

/** The refusal for `/remote on`, or null when a session may start.
 *  `policyFile` overrides the machine policy path (tests). */
export function remoteControlRefusal(policyFile: string = machinePolicyPath()): string | null {
  const unusable = (reason: string) =>
    `Remote sessions are off: the managed policy at ${policyFile} could not be used (${reason}).`;
  let raw: string;
  try {
    raw = fs.readFileSync(policyFile, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {return null;}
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
  const policy = parsed as { organization?: unknown; features?: unknown };
  if (policy.features === undefined) {return null;}
  if (!policy.features || typeof policy.features !== 'object' || Array.isArray(policy.features)) {
    return unusable('features must be an object');
  }
  const value = (policy.features as { remoteControl?: unknown }).remoteControl;
  if (value === undefined || value === true) {return null;}
  if (typeof value !== 'boolean') {return unusable('features.remoteControl must be true or false');}
  const org =
    typeof policy.organization === 'string' && policy.organization.trim()
      ? policy.organization.trim()
      : 'your organization';
  return `Remote sessions are turned off by ${org}'s policy (features.remoteControl).`;
}
