import * as vscode from 'vscode';
import {
  PERMISSION_MODE_SETTING,
  effectivePermissionMode,
  nextAllowedMode,
  policyOwner
} from '../helpers/permissionModeResolver';

/**
 * Cycle the agent permission mode ask → auto → plan → ask — the extension's
 * equivalent of the CLI's shift+tab. Starts from the EFFECTIVE mode (so a
 * fresh install on the auto default moves to plan, not to auto again) and
 * skips modes above a managed policy's ceiling. Persists to the user's
 * settings so the choice sticks; the config listener refreshes the
 * status-bar chip. `dangerous` is deliberately not reachable from this cycle
 * — it stays a settings-only act. The setting is machine-scoped: it is never
 * written to, or read from, a repository's .vscode/settings.json.
 */
export async function cyclePermissionMode(updateStatusBarText: () => void): Promise<void> {
  const eff = effectivePermissionMode(vscode.workspace.getConfiguration('banditStealth'));
  const next = nextAllowedMode(eff);
  if (next === eff.mode && eff.maxMode) {
    void vscode.window.setStatusBarMessage(
      `Bandit · ${policyOwner(eff)} policy allows at most ${eff.maxMode}; there is no other mode to switch to.`,
      4000
    );
    return;
  }
  await vscode.workspace
    .getConfiguration('banditStealth')
    .update(PERMISSION_MODE_SETTING, next, vscode.ConfigurationTarget.Global);
  updateStatusBarText();
  const blurb = next === 'plan'
    ? 'Plan mode: read-only — Bandit presents a plan and makes no changes until you leave plan mode.'
    : next === 'auto'
      ? 'Auto mode: routine work runs without a card; anything risky still asks.'
      : 'Ask mode: every non-allowlisted call shows a permission card.';
  void vscode.window.setStatusBarMessage(`Bandit · ${blurb}`, 4000);
}
