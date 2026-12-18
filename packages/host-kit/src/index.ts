export {
  loadMemory,
  loadCombinedMemory,
  appendMemory,
  consolidateMemory,
  type MemoryBundle,
  type ConsolidationStrategy,
  type ConsolidationResult
} from './memory';
export {
  loadMemoryIndex,
  renderMemoryIndexBlock,
  writeMemoryTopic,
  migrateMemoryToBanditDir,
  MAX_INDEX_BYTES,
  MAX_MEMORY_FILE_BYTES,
  MEMORY_DIR,
  MEMORY_INDEX_FILE,
  BANDIT_DIR,
  BANDIT_MEMORY_DIR,
  BANDIT_MEMORY_INDEX_FILE,
  type MemoryIndex,
  type MemoryIndexEntry,
  type MemoryWarnFn
} from './memoryIndex';
export { buildReadMemoryTool } from './tools/readMemoryTool';
// Learning memory — the .bandit/lessons.md store (distiller is in agent-core).
export { lessonsPath, loadLessons, addLesson, clearLessons, isGlobalLessonsRoot, type AddLessonResult } from './lessons';
// Bandit Artifacts (cloud) — publish a shareable artifact to S3Api, get a URL.
export {
  publishArtifact,
  resolveGatewayToken,
  guessContentType,
  listArtifacts,
  deleteArtifact,
  clearArtifacts,
  createShareLink,
  emailShareLink,
  revokeShareLink,
  listShareLinks,
  setArtifactScope,
  restoreArtifact,
  archiveArtifact,
  getArtifact,
  updateArtifact,
  setArtifactMeta,
  artifactKeyFromUrl,
  normalizeArtifactMetaField,
  ARTIFACT_TITLE_MAX,
  ARTIFACT_DESCRIPTION_MAX,
  stashViewUrl,
  STASH_DASHBOARD_PATH,
  DEFAULT_AUTH_BASE_URL,
  type ArtifactMeta,
  type PublishArtifactOptions,
  type PublishedArtifact,
  type ArtifactManageOptions,
  type ArtifactListItem,
  type ArtifactShareLink,
  type EmailedShareLink,
  type RescopedArtifact,
  type FetchedArtifact,
  type ArtifactShareInfo
} from './artifacts';
export { derivePreviewMeta, decodeHtmlEntities, type PreviewMeta } from './previewMeta';
export { buildPublishArtifactTool } from './tools/publishArtifactTool';
export { buildShareArtifactTool } from './tools/shareArtifactTool';
export { buildListArtifactsTool } from './tools/listArtifactsTool';
export { buildDeleteArtifactTool } from './tools/deleteArtifactTool';
export { buildRestoreArtifactTool } from './tools/restoreArtifactTool';
export { buildGetArtifactTool } from './tools/getArtifactTool';
export { buildUpdateArtifactTool } from './tools/updateArtifactTool';
export { buildEmailArtifactTool } from './tools/emailArtifactTool';
export {
  buildSearchConversationsTool,
  buildReadConversationTool,
  formatSearchResults,
  formatConversation,
  describeRecallFailure,
  SEARCH_CONVERSATIONS_TOOL_NAME,
  READ_CONVERSATION_TOOL_NAME,
  CONVERSATION_RECALL_TOOL_NAMES,
  RECALL_SCOPE_LINE,
  type ConversationRecallToolOptions,
  type ConversationSearchResponse,
  type ConversationRecallResponse
} from './tools/conversationRecallTools';
export { buildFetchImageTool, type FetchImageToolOptions } from './tools/fetchImageTool';
export { buildGenerateImageTool, type GenerateImageToolOptions } from './tools/generateImageTool';
export { inlineHtmlImages, type InlineImagesOptions, type InlineImagesResult } from './imageInline';
// Sandbox execution seam — swappable boundary for running commands (local host
// today; Firecracker microVM via anton once its exec endpoint lands).
export {
  LocalSandboxExecutor,
  AntonSandboxExecutor,
  createSandboxExecutor,
  ANTON_EXEC_CONTRACT,
  type SandboxExecutor,
  type SandboxExecOptions,
  type SandboxExecResult,
  type SandboxConfig,
} from './sandbox';
// Shell-free spawning: argv spawns resolve Windows .cmd/.bat shims through
// PATH + PATHEXT with cmd.exe escaping; intentional shell lines name the shell.
export {
  resolveSpawn,
  shellInvocation,
  resolveWindowsExecutable,
  escapeCmdArgument,
  escapeCmdCommand,
  type SpawnPlan,
  type SpawnResolveOptions,
} from './spawnCommand';
// Remote control: the local-runner ↔ gateway transport + live-session driver.
// Host-agnostic (only fetch + ReadableStream), so BOTH the CLI and the VS Code
// extension import the SAME RemoteSession — one proven mechanism, not two copies.
export {
  RUNNER_PROTOCOL_VERSION,
  type RemoteRunMode,
  type RemoteTask,
  type RunnerEvent,
  type RunnerGateway
} from './runner/contract';
export { HttpRunnerGateway, RUNNER_ACK_HEADER, type HttpGatewayOptions } from './runner/httpGateway';
export { MirrorOutbox, type MirrorOutboxOptions, type OutboxOutcome } from './runner/outbox';
export { RemoteSession, type RemoteSessionOptions } from './runner/remoteSession';
export {
  loadMcpServersConfig,
  registerMcpServersFromDisk,
  globalMcpServersPath,
  persistMcpActivation,
  addMcpServerToConfig,
  mcpServerWantsBanditKey,
  mcpServerDeclaredLocal
} from './mcp';
export {
  buildGitHubServerConfig,
  looksLikeGitHubToken,
  buildSlackServerConfig,
  looksLikeSlackToken,
  looksLikeSlackTeamId,
  buildGitLabServerConfig,
  looksLikeGitLabToken,
  buildGmailServerConfig,
  looksLikeGmailCredentialsPath,
  buildCustomServerConfig
} from './mcpConnectors';
export {
  loadApprovedMcpFingerprints,
  approveMcpFingerprint,
  revokeMcpFingerprint,
  mcpTrustPath
} from './mcpTrust';
export {
  loadMcpToolCache,
  loadMcpToolCacheAges,
  isMcpToolCacheStale,
  MCP_TOOL_CACHE_MAX_AGE_MS,
  saveMcpToolEntry,
  pruneMcpToolCache,
  mcpToolCachePath
} from './mcpToolCache';
export {
  loadHookSettings,
  persistAllowEntry,
  runHooks,
  type HookEvent,
  type HookRule,
  type HookSettings,
  type HookContext,
  type HookResult,
  type PermissionsBlock,
  type LoadHookSettingsOptions,
  type IgnoredUntrustedSetting
} from './hooks';
export {
  isWorkspaceTrusted,
  trustWorkspace,
  untrustWorkspace,
  loadTrustedWorkspaces,
  loadUserGrants,
  rememberUserGrant,
  envTrustsProjectSettings,
  normalizeWorkspaceRoot,
  trustedWorkspacesPath,
  TRUST_PROJECT_SETTINGS_ENV,
  type WorkspaceTrustOptions
} from './workspaceTrust';
export {
  isHomeFolder,
  isSameFolder,
  isFilesystemRoot,
  isTooBroadToTrust,
  type FolderPathOptions
} from './homeFolder';
export { patchTargets } from './patchTargets';
export {
  evaluateSecurityGuard,
  type SecurityGuardSettings,
  type SecurityGuardContext,
  type SecurityGuardDecision
} from './securityGuard';
export {
  classifyRisk,
  criticalFindings,
  commandOperandWords,
  type RiskTier,
  type RiskAssessment,
  type RiskContext
} from './riskTiers';
export {
  grantRuleFor,
  commandSignature,
  policyIncludes,
  type GrantScope,
  type GrantRule,
  type GrantScopeInput
} from './grantScope';
export {
  resolvePermissionMode,
  clampPermissionMode,
  widerPermissionMode,
  shouldAutoApprove,
  decidePermission,
  isPermissionMode,
  nextCycleMode,
  AutoApprovalLedger,
  PERMISSION_MODES,
  CYCLE_MODES,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_RANK,
  type PermissionMode,
  type PermissionModePolicy,
  type ResolvedMode,
  type ResolveModeInput,
  type AutoDecision,
  type AutoApprovalRecord,
  type PermissionDecisionInput,
  type PermissionOutcome
} from './permissionMode';
export { expandMentions, type ExpandedPrompt } from './mentions';
export {
  TodoStore,
  buildTodoWriteTool,
  buildWebFetchTool,
  buildWebSearchTool,
  type WebFetchToolOptions,
  type WebSearchToolOptions,
  buildRememberTool
} from './tools/extraTools';
export {
  isPrivateHost,
  vetHost,
  parseHostAllowlist,
  hostMatchesAllowlist,
  isNeverAllowedAddress,
  runGuardedWebFetch,
  guardedGet,
  type GuardedGetResult,
  type LookupAllFn,
  type PinnedTransport,
  type PinnedAddress,
  type TransportResponse,
  type VetOutcome,
  type GuardedFetchOptions
} from './tools/ssrfGuard';
export { buildTaskTool, buildCheckTaskTool, buildListTasksTool, type TaskToolOptions } from './tools/taskTool';
export {
  buildTestRunTool,
  detectTestFramework,
  detectTestTarget,
  buildTestCommand,
  parseTestOutput,
  type TestFramework,
  type TestTarget,
  type RTestEntry,
  type ParsedTestSummary
} from './tools/testRunTool';
export {
  computeInsights,
  renderInsightsHtml,
  writeInsightsReport,
  buildAiInput,
  buildInsightsAiCallback,
  type InsightsData,
  type WorkHighlight,
  type WorkTheme,
  type AiSummary,
  type AiSummaryInput,
  type AiSummaryFn,
  type OneShotChatFn
} from './insights';
export {
  InMemoryBackgroundTaskStore,
  type BackgroundTaskStore,
  type BackgroundTaskRecord,
  type BackgroundTaskStatus,
  type BackgroundTaskProgress
} from './backgroundTasks';
export { nodePathFs, nodePathCanonOptions, permissionPathContext } from './pathFs';
export {
  canonicalizePath,
  denyCandidates,
  allowCandidates,
  normalizePathPattern,
  resolveSymlinks,
  foldPathKey,
  defaultCaseInsensitive,
  toolPathTargets,
  PATH_PARAM_KEYS,
  type CanonicalPath,
  type PathCanonOptions,
  type PathFsOps
} from '@burtson-labs/agent-core';
export {
  evaluatePermission,
  permissionRuleMatches,
  commandTouchesPathRule,
  PATH_PERMISSION_TOOLS,
  type PermissionPathContext,
  emptyPolicy,
  mergePolicies,
  SessionPermissionStore,
  NETWORK_TOOLS,
  isNetworkTool,
  isKnownLocalMcpTool,
  mcpServerOf,
  setMcpServerLocal,
  type PermissionPolicy,
  type PermissionDecision
} from './permissions';
export {
  OFFLINE_ENV,
  OfflineBlockedError,
  envTurnsOfflineOn,
  installOfflineFetchGuard,
  isLoopbackHost,
  isPrivateOrLocalHost,
  machinePolicyPath,
  offlineMessage,
  readPolicyOffline,
  resolveOfflineMode,
  type OfflineFetchGuardOptions,
  type OfflineMode,
  type OfflineSource,
  type ResolveOfflineInput
} from './offline';
export { PROJECT_GITIGNORE, ensureProjectGitignore, mkdirInProjectBandit, mkdirInProjectBanditSync } from './projectDir';
export {
  openTurnLog,
  previewText,
  listTurnTraceFiles,
  listTurnTraces,
  readTurnTrace,
  readTurnTraceById,
  parseTurnLog,
  redactLogValue,
  summarizeTurnTrace,
  formatTurnTraceMarkdown,
  deleteConversationTurnLogs,
  TURN_TOMBSTONE_FILE,
  createTurnLogAppender,
  type TurnLogAppenderOptions,
  type TurnLogger,
  type TurnLogEvent,
  type TurnTrace,
  type TurnTraceSummary,
  type TurnTraceListOptions,
  type TurnTraceScope
} from './turnLog';
export {
  listInstalledOllamaModels,
  suggestOllamaMatch,
  isChatCapable,
  type OllamaModelInfo
} from './ollamaModels';
export {
  CheckpointStore,
  type CheckpointEntry,
  type CheckpointIndexEntry,
  type CheckpointStoreOptions
} from './checkpoints';
