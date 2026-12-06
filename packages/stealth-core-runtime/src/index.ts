export type { StealthHostBindings } from './hostTypes';
export type { StealthRuntime } from './runtime/stealthRuntimeTypes';
export * from './types';
export * from './statusTypes';
export * from './goalInference';
export type { EmbeddingRecord } from './embeddingCache';
export { EmbeddingCache } from './embeddingCache';
export type { EmbeddingDocument, EmbeddingSearchHit, StealthEmbeddingClientOptions } from './embeddingClient';
export { StealthEmbeddingClient } from './embeddingClient';
export {
  createProvider,
  buildOllamaErrorHint,
  buildOpenAICompatibleErrorHint,
  AGENT_NUM_PREDICT_BACKSTOP,
  OLLAMA_OUTPUT_TRUNCATED_SENTINEL,
  type ChatProvider,
  type ProviderKind,
  type ProviderSettings
} from './banditEngineProvider';
export {
  ModelOutputLoopError,
  ModelThinkingBudgetError,
  OutputLoopDetector,
  resolveThinkingBudgetChars,
  THINKING_ONLY_BUDGET_CHARS,
  THINKING_BUDGET_ENV,
  MODEL_THINKING_BUDGET_CODE,
  MODEL_THINKING_BUDGET_PREFIX,
  findPeriodicTail,
  isModelOutputLoopError,
  MODEL_OUTPUT_LOOP_CODE,
  MODEL_OUTPUT_LOOP_PREFIX,
  THINKING_LOOP_MIN_RUN,
  LOOP_MAX_UNIT,
  type OutputChannel,
  type PeriodicTailMatch,
  type OutputLoopDetectorOptions
} from './outputLoopDetector';
export * from './types/bandit';
export * from './runtime/types';
export * from './runtime';
export * from './executorAgent';
export { createPlanContext } from './runtime/planContext';
export type { PlanContext } from './runtime/planContext';
export { createNodeFsAdapter } from './runtime/adapters/fsAdapter';
export { createTelemetry, type TelemetryDeps } from './runtime/telemetry';
export { createEventBus } from './runtime/eventBus';
export { createTaskQueue, type TaskQueue, type TaskQueueTask, type TaskQueueOptions } from './runtime/taskQueue';
export { WorkspaceIndex } from './workspaceIndex';
export type { WorkspaceIndexSnapshot, WorkspaceFileRecord } from './workspaceIndex';

export { createStealthRuntime } from './runtime/createStealthRuntime';

// Context & embeddings
export { GatewaySearchAdapter, GatewaySearchError } from './gatewaySearchAdapter';
export type { GatewaySearchChunk, GatewayFileSummary, GatewaySearchResult, GatewaySearchOptions } from './gatewaySearchAdapter';
export { OllamaEmbeddingClient } from './ollamaEmbeddingClient';
export type { OllamaEmbeddingClientOptions, OllamaEmbeddingHit } from './ollamaEmbeddingClient';
export { getModelCapabilities, isKnownTextOnlyModel, getContextFileLimit, getContextTokenBudget, getOutputTokenBudget, registerModelCapabilities, clearDiscoveredCapabilities, queryOllamaModelCapabilities, capabilitiesFromOllamaShow, readOllamaContextLength, resolveOllamaRuntimeOptions, resolvePreferredToolProtocol, resolveMaxParallelTools, UNPROFILED_NATIVE_MAX_PARALLEL_TOOLS, checkOllamaLoadedContext, resolveDefaultMaxIterations } from './runtime/modelCapabilities';
export {
  onGatewayRoutingNotice,
  emitGatewayRoutingNotice,
  readGatewayRoutingHeaders,
  routingNoticeFromHeaders,
  routingNoticeFromBody,
  RoutingNoticeTracker,
  type GatewayRoutingNotice,
  type GatewayRoutingNoticeListener,
  type GatewayRoutingHeaders,
  type GatewayRoutingReason
} from './gatewayRoutingNotice';
export { syncGatewayModelCapabilities, catalogEntryToCapabilities, type GatewayCatalogEntry, type GatewayServedBy, type FetchGatewayCatalogOptions } from './runtime/gatewayModelCatalog';
export { gatewayRouteFromBody, gatewayRouteText, onGatewayRoute, GatewayRouteTracker, MODEL_ROUTING_CAPABILITIES, type GatewayRoute, type GatewayRouteListener } from './gatewayRoute';
export { attachTurnImages } from './turnImages';
export { MODEL_BEHAVIOR_CONFIG_SCHEMA_VERSION, getModelBehaviorProfile, getBuiltInModelBehaviorProfiles, registerModelBehaviorOverride, registerModelBehaviorConfig, parseModelBehaviorConfig, clearModelBehaviorOverrides } from './runtime/modelBehavior';
export { modelsDevAllowed, queryModelsDevCapabilities, queryOpenAICompatibleModelInfo } from './runtime/modelsDevCatalog';
export type { ModelCapabilities, ModelTier, OllamaRuntimeOptions, OllamaContextCheck, OllamaShowResponse, RegisterCapabilitiesOptions } from './runtime/modelCapabilities';
export type { ModelBehaviorProfile, ModelBehaviorOverride, ModelBehaviorConfigEntry, ModelBehaviorConfigParseResult, ToolProtocol, ToolEnvelope, PromptTemplateId, CompactionMode, ThinkingDefault } from './runtime/modelBehavior';
export { ContextBuilder, buildSlimContext } from './runtime/contextBuilder';
export {
  buildExtensionSystemPrompt,
  type BuildExtensionSystemPromptInput,
  SYSTEM_PROMPT_BUDGETS,
  getSystemPromptBudget
} from './extensionSystemPrompt';
export {
  SHARED_GIT_AUTHORSHIP_HEADING,
  SHARED_GIT_AUTHORSHIP_ENABLED_BODY,
  SHARED_GIT_AUTHORSHIP_DISABLED_BODY,
  SHARED_COMMAND_CAPABILITIES,
  buildGitAuthorshipBlock,
  buildGitAuthorshipBullet
} from './sharedPromptSections';
export type { BuildContextOptions, BuiltContext, ContextFile, SlimContextOptions } from './runtime/contextBuilder';
