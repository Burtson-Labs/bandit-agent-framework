/**
 * `composeAgentSystemPrompt` — build the system prompt that the
 * tool-use loop hands to the model (and that subagents inherit
 * verbatim via `parentPromptHolder`).
 *
 * Three layers concatenated in order:
 *
 *  1. **`baseSystemPrompt`** — the model/provider-aware identity,
 *     tool-format, and Working Style block. Resolved via the layered
 *     `buildSystemPrompt` helper which factors in the model id,
 *     provider kind and the conversation's activation text. The
 *     gathered workspace context (open editor, git-modified files) is
 *     NOT in it: it changes every turn, so it is returned separately as
 *     `turnContext` and rides just before the new prompt (promptPrefix.ts),
 *     keeping the system prompt byte-stable across turns.
 *  2. **`memoryBlock`** — the project memory bundle wrapped in a
 *     `## Project Memory` heading when non-empty. Omitted entirely
 *     when memory is empty so we don't emit a bare header.
 *  3. **`skillInstructions`** — active skill descriptions formatted
 *     as `### {skill.name}\n{skill.instructions}`, joined with blank
 *     lines, wrapped in `## Active Skills`. Skills and the skill-authoring
 *     guide trigger on every user prompt of the conversation
 *     (`activationText`), so they only ever join the prompt, never leave.
 *
 * Why this lives in its own helper: the assembly used to inline ~24
 * lines of string-template + filter+map into performToolUseCompletion.
 * Two readers consume it (the parent loop's `systemPrompt` arg to
 * `loop.runWithMessages`, and the subagent spawn through
 * `parentPromptHolder.current`). Extracting puts the layering rules
 * in one place so a future change (e.g. moving operational hints
 * back inline) lands in one file instead of three.
 *
 * The `buildContextBlock` callback flows in instead of being imported
 * because the provider's implementation needs access to the workspace's
 * ContextBuilder + recent-edits state — neither lives on
 * ProviderContext yet. The catch-and-return-undefined behavior matches
 * the original inline call: a context-build failure (transient disk
 * IO, malformed file) should not abort the turn, just degrade the
 * prompt by omitting the workspace context block.
 */
import type * as vscode from 'vscode';
import type { ProviderKind } from '@burtson-labs/stealth-core-runtime';
import type { ToolLoopMessage } from '@burtson-labs/agent-core';
import { buildSystemPrompt } from '../helpers/systemPrompt';
import { turnContextMessage } from './promptPrefix';

interface SkillLike {
  name: string;
  instructions?: string;
}

interface MemoryBundleLike {
  content: string;
}

export interface AgentSystemPromptDeps {
  /** This turn's prompt: drives the per-turn workspace context. */
  userGoal: string;
  /** Every user prompt so far plus this one (promptPrefix.activationText):
   *  gates the skill-authoring guide. Defaults to `userGoal`. */
  activationText?: string;
  configuration: vscode.WorkspaceConfiguration;
  providerKind: ProviderKind;
  model: string;
  activeSkills: readonly SkillLike[];
  memoryBundle: MemoryBundleLike;
  buildContextBlock: (
    prompt: string,
    configuration: vscode.WorkspaceConfiguration
  ) => Promise<{ formatted?: string } | undefined>;
}

export interface AgentPrompt {
  /** Byte-stable across turns of a conversation (given the same settings). */
  systemPrompt: string;
  /** Per-turn context message to seed just before the prompt, if any. */
  turnContext: ToolLoopMessage | undefined;
}

export async function composeAgentSystemPrompt(deps: AgentSystemPromptDeps): Promise<AgentPrompt> {
  const { userGoal, configuration, providerKind, model, activeSkills, memoryBundle, buildContextBlock } = deps;

  const contextResult = await buildContextBlock(userGoal, configuration).catch(() => undefined);
  const baseSystemPrompt = buildSystemPrompt({
    providerKind,
    configuration,
    modelIdOverride: model,
    userGoal: deps.activationText ?? userGoal
  });

  const skillInstructions = activeSkills
    .filter((s) => s.instructions)
    .map((s) => `### ${s.name}\n${s.instructions}`)
    .join('\n\n');
  const memoryBlock = memoryBundle.content
    ? `\n\n## Project Memory\n\n${memoryBundle.content}`
    : '';

  const systemPrompt = skillInstructions
    ? `${baseSystemPrompt}${memoryBlock}\n\n## Active Skills\n\n${skillInstructions}`
    : `${baseSystemPrompt}${memoryBlock}`;
  return { systemPrompt, turnContext: turnContextMessage([contextResult?.formatted]) };
}
