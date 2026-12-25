import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  Uri: { joinPath: (base: { fsPath: string }, ...parts: string[]) => ({ fsPath: [base.fsPath, ...parts].join('/') }) }
}));

import { seasonalEffectsEnabled } from '../../src/helpers/seasonalEffects';
import { buildWebviewHtml } from '../../src/helpers/webviewHtml';

const setting = (value?: boolean) => ({ get: (_key: string, fallback?: unknown) => value ?? fallback }) as never;

describe('seasonalEffectsEnabled', () => {
  it('is on until either switch is off', () => {
    expect(seasonalEffectsEnabled(setting(), {})).toBe(true);
    expect(seasonalEffectsEnabled(setting(false), {})).toBe(false);
    expect(seasonalEffectsEnabled(setting(), { seasonalEffects: false })).toBe(false);
    expect(seasonalEffectsEnabled(setting(true), { seasonalEffects: false })).toBe(false);
    expect(seasonalEffectsEnabled(setting(true), { seasonalEffects: true })).toBe(true);
  });
});

it('the panel is told, and is told no when the caller says nothing', () => {
  const webview = { cspSource: 'vscode-resource:', asWebviewUri: (u: { fsPath: string }) => ({ with: () => u.fsPath, toString: () => u.fsPath }) };
  const config = (seasonalEffects?: boolean) => {
    const html = buildWebviewHtml({ webview: webview as never, extensionUri: { fsPath: '/ext' } as never, packageVersion: '1', seasonalEffects });
    return JSON.parse(/type="application\/json">([^<]+)</.exec(html)?.[1] ?? '{}') as { seasonalEffects?: boolean };
  };
  expect(config(true).seasonalEffects).toBe(true);
  expect(config(false).seasonalEffects).toBe(false);
  expect(config().seasonalEffects).toBe(false);
});
