import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';
import type { ToolLoopMessage } from '@burtson-labs/agent-core';
import { composeAgentSystemPrompt } from '../../src/agent/agentSystemPrompt';
import {
  CONTEXT_CLOSE,
  CONTEXT_OPEN,
  activationText,
  seedWithTurnContext,
  turnContextMessage
} from '../../src/agent/promptPrefix';

function config(values: Record<string, unknown> = {}): vscode.WorkspaceConfiguration {
  return {
    get: <T>(key: string, fallback?: T) => (key in values ? (values[key] as T) : fallback)
  } as unknown as vscode.WorkspaceConfiguration;
}

const skill = { name: 'Testing', instructions: 'Run the tests after a change.' };

async function turn(goal: string, history: ToolLoopMessage[], editorContext: string) {
  const conversation = [...history, { role: 'user', content: goal }];
  const prompt = await composeAgentSystemPrompt({
    userGoal: goal,
    activationText: activationText(conversation, goal),
    configuration: config(),
    providerKind: 'ollama',
    model: 'bandit-core:31b',
    activeSkills: [skill],
    memoryBundle: { content: '# Project\nUse pnpm.' },
    buildContextBlock: async () => ({ formatted: editorContext })
  });
  return { prompt, seed: seedWithTurnContext(history, goal, prompt.turnContext) };
}

describe('extension prompt prefix stability', () => {
  it('keeps the system prompt byte-identical across turns while the per-turn context changes', async () => {
    const t1 = await turn('write a skill for our deploy steps', [], 'Open editor: src/a.ts\nModified: src/a.ts');
    const history: ToolLoopMessage[] = [
      { role: 'user', content: 'write a skill for our deploy steps' },
      { role: 'assistant', content: 'Done: .bandit/skills/deploy.md' }
    ];
    const t2 = await turn('now fix the failing test', history, 'Open editor: test/b.test.ts\nModified: src/a.ts, test/b.test.ts');

    expect(t2.prompt.systemPrompt).toBe(t1.prompt.systemPrompt);
    // The skill guide joined on turn 1 ("skill") and stays on turn 2.
    expect(t2.prompt.systemPrompt).toContain('## Authoring Skills');
    // Workspace context is not in the system prompt at all.
    expect(t1.prompt.systemPrompt).not.toContain('Open editor');

    // Turn 2's messages start with turn 1's messages up to its last user message.
    const t1History = t1.seed.slice(0, -1).filter((m) => !m.content.startsWith(CONTEXT_OPEN));
    expect(t2.seed.slice(0, t1History.length)).toEqual(t1History);
    expect(t2.seed[t2.seed.length - 1]).toEqual({ role: 'user', content: 'now fix the failing test' });
    expect(t2.seed[t2.seed.length - 2].content).toBe(
      `${CONTEXT_OPEN}\nOpen editor: test/b.test.ts\nModified: src/a.ts, test/b.test.ts\n${CONTEXT_CLOSE}`
    );
  });

  it('activation text accumulates every user prompt and skips context messages', () => {
    const conv = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'a' },
      { role: 'user', content: `${CONTEXT_OPEN}\nx\n${CONTEXT_CLOSE}` },
      { role: 'user', content: 'two' }
    ];
    expect(activationText(conv, 'two')).toBe('one\n\ntwo');
    expect(activationText(conv, 'three')).toBe('one\n\ntwo\n\nthree');
  });

  it('adds no context message when there is no per-turn context', () => {
    expect(turnContextMessage([undefined, '  '])).toBeUndefined();
    expect(seedWithTurnContext([{ role: 'user', content: 'hi' }], 'hi', undefined)).toEqual([{ role: 'user', content: 'hi' }]);
  });
});
