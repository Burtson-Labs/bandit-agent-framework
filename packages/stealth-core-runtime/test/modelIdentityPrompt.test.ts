import { describe, expect, it } from 'vitest';
import { buildExtensionSystemPrompt } from '../src/extensionSystemPrompt';

describe('truthful model identity', () => {
  it.each(['bandit', 'ollama'] as const)('allows verified upstream disclosure for %s without guessing billing', (providerKind) => {
    const prompt = buildExtensionSystemPrompt({ providerKind, modelId: 'bandit-logic' });
    expect(prompt).toContain('Bandit Stealth is the product identity');
    expect(prompt).toContain('trusted runtime configuration or actual route metadata');
    expect(prompt).toContain('A routing alias is not proof');
    expect(prompt).toContain('If that information is unavailable, say so');
    expect(prompt).toContain('Do not infer billing, credits, or cost');
    expect(prompt).not.toMatch(/Never mention (?:any underlying|the underlying)/);
  });
});
