/**
 * `buildTurnRunContext` — pure factory that constructs everything
 * `performToolUseCompletion` needs to spin up a tool-use loop. The
 * surface is intentionally I/O-heavy (turn log, checkpoint store,
 * memory bundle, hooks, MCP servers) because the loop expects all
 * of these to exist before the first iteration; pulling the setup
 * into one place means the loop's body doesn't have to reason about
 * partially-constructed state.
 *
 * NOT in this factory:
 * - `providerSettings`, `model`, `temperature` — provider-specific
 *   resolution lives on `BanditStealthViewProvider` (it knows about
 *   Ollama auto-routing, vision-capable fallback, etc.). The
 *   provider hands them in pre-computed.
 * - Mutable per-iteration state (`pendingTimelineIds`,
 *   `pendingWriteBefore`, etc.) — that's closure state of the loop,
 *   not factory output.
 *
 * Pre-extraction (≤ v1.7.349) this was inline at the top of
 * `performToolUseCompletion`. Pulling it into a factory shaves ~85
 * lines off the god method without changing the call graph; the
 * `TurnRunContext` return type is the load-bearing scaffolding the
 * later `turnFinalize.ts` and `eventBridge.ts` extractions
 * consume.
 */
import * as path from 'node:path';
import type * as vscode from 'vscode';
import {
  createDefaultLanguageAdapters,
  createDefaultSkillRegistry,
  getAllMcpAgentTools,
  interactionSkill,
  registerWorkspaceSkills
} from '@burtson-labs/agent-core';
import {
  CheckpointStore,
  TodoStore,
  buildPublishArtifactTool,
  buildShareArtifactTool,
  buildListArtifactsTool,
  buildDeleteArtifactTool,
  buildRestoreArtifactTool,
  buildGetArtifactTool,
  buildUpdateArtifactTool,
  buildEmailArtifactTool,
  buildSearchConversationsTool,
  buildReadConversationTool,
  buildFetchImageTool,
  buildGenerateImageTool,
  buildReadMemoryTool,
  buildRememberTool,
  buildTestRunTool,
  buildTodoWriteTool,
  buildWebFetchTool,
  buildWebSearchTool,
  loadCombinedMemory,
  loadHookSettings,
  openTurnLog,
  previewText,
  type HookSettings
} from '@burtson-labs/host-kit';
import { resolveTavilyKey } from '../helpers/banditConfigFile';
import type { ProviderContext } from '../provider/context';
import type { ConversationEntry } from '../services/conversationTypes';
import { NodeToolExecutionContext } from './nodeToolContext';
import { extensionOfflineMode } from '../helpers/offlineMode';
import { resolveGatewayOrigin } from '../helpers/endpoints';
import { activationText } from './promptPrefix';

type SkillRegistry = ReturnType<typeof createDefaultSkillRegistry>;
type ToolRegistry = ReturnType<SkillRegistry['buildToolRegistryWithMap']>['registry'];
type ToolToSkillMap = ReturnType<SkillRegistry['buildToolRegistryWithMap']>['toolToSkill'];
type ActiveSkills = ReturnType<SkillRegistry['resolveActiveSkills']>;
type TurnLog = Awaited<ReturnType<typeof openTurnLog>> | null;

/**
 * Everything `performToolUseCompletion` needs to start the loop. The
 * factory returns this in one call so the caller doesn't see any
 * partially-constructed intermediate state.
 */
export interface TurnRunContext {
  workspaceRoot: string;
  toolCtx: NodeToolExecutionContext;
  skillRegistry: SkillRegistry;
  activeSkills: ActiveSkills;
  registry: ToolRegistry;
  toolToSkill: ToolToSkillMap;
  skillNameById: Map<string, string>;
  turnLog: TurnLog;
  turnId: string;
  checkpointStore: CheckpointStore;
  memoryBundle: { content: string; sources: string[] };
  hookSettings: HookSettings;
  todoStore: TodoStore;
}

export interface BuildTurnRunContextOptions {
  workspaceRoot: string;
  configuration: vscode.WorkspaceConfiguration;
  userGoal: string;
  /** Current conversation messages — used to extract the last user
   *  message so on-mention MCP servers only register when their
   *  triggers appear. */
  conversation: ConversationEntry[];
  /** Bandit cloud key (present only when provider = bandit + signed in).
   *  Gates the cloud-only `publish_artifact` tool, matching the CLI. */
  banditApiKey?: string;
  /** Active chat provider. Bandit Stash and image tools register only for
   *  'bandit' (a saved key alone is not enough). */
  providerKind?: string;
  /** Offline mode (helpers/offlineMode). Resolved here when omitted. */
  offline?: boolean;
}

export async function buildTurnRunContext(
  ctx: ProviderContext,
  options: BuildTurnRunContextOptions
): Promise<TurnRunContext> {
  const { workspaceRoot, configuration, userGoal, conversation, banditApiKey, providerKind } = options;
  const offline = options.offline ?? extensionOfflineMode({ workspaceRoot }).offline;

  const toolCtx = new NodeToolExecutionContext(workspaceRoot, createDefaultLanguageAdapters(), {
    // ask_user → the webview question card, via the provider's gate service.
    requestUserInput: (req) => ctx.multiQuestionGate.request(req.questions)
  });

  // Resolve active skills (built-in + workspace custom) and build the tool registry.
  const skillRegistry = createDefaultSkillRegistry();
  // The ask_user tool ships in a host-opt-in skill (not in the default
  // registry) — the extension has an interactive webview surface, so register
  // it here alongside the built-ins.
  skillRegistry.register(interactionSkill);
  await registerWorkspaceSkills(
    skillRegistry,
    (pattern, cwd) => toolCtx.listFiles(pattern, cwd),
    (absPath) => toolCtx.readFile(absPath),
    workspaceRoot
  ).catch(() => 0);

  // Open a per-turn transcript log so we always have forensics when the
  // agent claims something it didn't actually do. Writes to
  // .bandit/turns/turn-<timestamp>.jsonl in the workspace.
  const turnLog = await openTurnLog(workspaceRoot).catch(() => null);
  // The conversation id lets a delete find this turn's log again (and the
  // Stealth IDE group turns of one conversation into one history row).
  await turnLog?.append({
    type: 'user-prompt',
    prompt: previewText(userGoal),
    conversationId: ctx.conversations?.currentId
  });

  // Derive a short turn id from the log filename so checkpoints
  // and turn logs line up on disk for forensic replay.
  const turnId = turnLog
    ? path.basename(turnLog.filePath).replace(/\.jsonl$/, '')
    : `turn-${Date.now()}`;
  const checkpointStore = new CheckpointStore({ workspaceRoot });

  // Skills trigger on every user prompt of the conversation, not just this
  // one, so their tools and instructions stay put once active and the prompt
  // prefix (tool schemas + system prompt) is the same from turn to turn
  // (promptPrefix.ts).
  const triggerText = activationText(conversation, userGoal);
  const activeSkills = skillRegistry.resolveActiveSkills(triggerText);
  const { registry, toolToSkill } = skillRegistry.buildToolRegistryWithMap(activeSkills);
  const skillNameById = new Map(activeSkills.map((s) => [s.id, s.name]));

  // Host-kit additions: project memory (BANDIT.md / CLAUDE.md), hooks, extra tools.
  const memoryBundle = await loadCombinedMemory(workspaceRoot).catch(() => ({ content: '', sources: [] as string[] }));
  const hookSettings: HookSettings = await loadHookSettings(workspaceRoot).catch(() => ({ hooks: {} }));
  const todoStore = new TodoStore();
  registry.register(buildTodoWriteTool(todoStore));
  registry.register(buildRememberTool());
  registry.register(buildReadMemoryTool());
  // test_run — auto-detect framework, parse output, hand the agent
  // a tight pass/fail summary so fix-test-rerun loops close cleanly
  // without flooding context with raw test stdout.
  registry.register(buildTestRunTool());
  // Offline mode (helpers/offlineMode): the tools that contact other hosts
  // are not offered at all; the permission gate refuses any that remain.
  if (!offline) {
    registry.register(buildWebFetchTool());
    // Web search — uses Tavily API. The tool returns a clear "not
    // configured" error if no key is set, so the model knows to fall
    // back to web_fetch with a known URL. Key resolution order:
    // env TAVILY_API_KEY → ~/.bandit/config.json → SecretStorage →
    // legacy VS Code setting.
    registry.register(buildWebSearchTool({
      apiKey: await resolveTavilyKey(configuration, ctx.extensionContext?.secrets)
    }));
    // fetch_image — verify an image URL is usable before embedding it in a page
    // (server-side fetch bypasses browser hotlink protection). No cloud auth needed.
    registry.register(buildFetchImageTool());
    // publish_artifact — cloud-only, so "write a README and save it to my Bandit
    // Stash" works in-editor the same as in the CLI. Registered only when a
    // Bandit cloud key is present, so local-only turns stay fully offline.
    // publishArtifact exchanges the bai_ key for a gateway JWT before S3Api.
    // Bandit Cloud only: the chat provider must be Bandit Cloud AND a key
    // must be present, so an Ollama session with a saved key never offers
    // a tool that uploads workspace files.
    if (banditApiKey && providerKind === 'bandit') {
      const artifactToolOpts = {
        token: banditApiKey,
        s3ApiBaseUrl: process.env.BANDIT_S3_URL ?? 'https://s3.burtson.ai',
        authBaseUrl: process.env.BANDIT_AUTH_URL ?? 'https://auth.burtson.ai',
        webBaseUrl: process.env.BANDIT_WEB_URL ?? 'https://stealth.banditailabs.com'
      };
      registry.register(buildPublishArtifactTool(artifactToolOpts));
      // share_artifact — mint an external, revocable link for an item already in the
      // user's Stash, so "save this and give me a link to send out" works in-editor.
      registry.register(buildShareArtifactTool(artifactToolOpts));
      // list_artifacts / delete_artifact — round out the agent's Stash management
      // (see what's in it, clean one up) without leaving the editor.
      registry.register(buildListArtifactsTool(artifactToolOpts));
      registry.register(buildDeleteArtifactTool(artifactToolOpts));
      registry.register(buildRestoreArtifactTool(artifactToolOpts));
      // get_artifact / update_artifact — fetch a Stash item back + revise it in place (same URL).
      registry.register(buildGetArtifactTool(artifactToolOpts));
      registry.register(buildUpdateArtifactTool(artifactToolOpts));
      registry.register(buildEmailArtifactTool(artifactToolOpts));
      // search_conversations / read_conversation — read what the user actually
      // said in an earlier synced Bandit chat instead of guessing from a title.
      // Same gate as the Stash tools: Bandit Cloud provider, signed in, not
      // offline. Own synced chats only; the gateway scopes it to the account.
      const recallOpts = {
        token: banditApiKey,
        gatewayBaseUrl: resolveGatewayOrigin(configuration),
        authBaseUrl: artifactToolOpts.authBaseUrl,
        origin: 'vscode'
      };
      registry.register(buildSearchConversationsTool(recallOpts));
      registry.register(buildReadConversationTool(recallOpts));
      // generate_image — coordinated local GPU image generation/editing. The
      // tool completes the full Anton claim → render → release cycle and waits
      // for Ollama to recover before the agent loop asks the local model for its
      // next turn, so local inference is never stranded mid-tool-call.
      registry.register(buildGenerateImageTool({
        token: banditApiKey,
        antonBaseUrl: process.env.BANDIT_ANTON_URL ?? 'https://anton.burtson.ai',
        authBaseUrl: process.env.BANDIT_AUTH_URL ?? 'https://auth.burtson.ai'
      }));
    }
  }

  // MCP tools — surface every connected server's tools as
  // `<server>.<tool>` entries in the per-turn registry. The pool is
  // session-scoped so a server spawned for prompt N is still
  // connected for prompt N+1; `getAllMcpAgentTools` is cheap on
  // subsequent turns because tool lists are cached until disconnect.
  // Off by default — empty pool = zero behavior change. Failures are
  // isolated per-server inside the pool.
  try {
    await ctx.mcp.ensureHydrated(workspaceRoot);
    if (ctx.mcpPool.list().length > 0) {
      // On-mention servers register when their triggers appear in any user
      // prompt of the conversation (keeps the prompt budget small for users
      // with many servers, and the tool list stable once a server joined).
      const mcpTools = await getAllMcpAgentTools(ctx.mcpPool, triggerText);
      for (const t of mcpTools) {registry.register(t);}
    }
  } catch (err) {
    // Defensive: pool methods are designed to swallow per-server
    // errors, but a config-loading blowup shouldn't kill the turn.
    console.warn('[mcp] tool registration failed', err);
  }

  return {
    workspaceRoot,
    toolCtx,
    skillRegistry,
    activeSkills,
    registry,
    toolToSkill,
    skillNameById,
    turnLog,
    turnId,
    checkpointStore,
    memoryBundle,
    hookSettings,
    todoStore
  };
}
