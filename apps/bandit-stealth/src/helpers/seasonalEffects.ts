import type * as vscode from 'vscode';
import { readBanditConfig, type BanditConfigFile } from './banditConfigFile';

/**
 * Whether the empty chat may show the seasonal effects: on, unless the VS Code
 * setting or the switch shared with the CLI (`"seasonalEffects": false` in
 * ~/.bandit/config.json, written by its `/effects off`) says no.
 */
export function seasonalEffectsEnabled(
  configuration: Pick<vscode.WorkspaceConfiguration, 'get'>,
  shared: BanditConfigFile = readBanditConfig()
): boolean {
  return configuration.get<boolean>('seasonalEffects', true) !== false && shared?.seasonalEffects !== false;
}
