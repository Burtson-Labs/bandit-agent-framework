import { getModelBehaviorProfile } from './modelBehavior';
import { candidateModelIds } from './modelId';

/**
 * Model capability profiles.
 * Used to tune prompt complexity, context window budgets, and feature availability
 * per model. Profiles are looked up by model ID prefix so that tagged variants
 * (e.g. bandit-core:12b-it-qat) match their base entry.
 */

export type ModelTier = 'small' | 'medium' | 'large';

export interface ModelCapabilities {
  /** Approximate usable context window in tokens. */
  contextWindow: number;
  /** Whether the model/endpoint supports Ollama format:"json" structured output. */
  supportsJsonMode: boolean;
  /** Whether the model supports native function/tool calling. */
  supportsToolCalling: boolean;
  /**
   * Whether the model accepts image input (vision).
   * When true, Ollama /api/chat accepts an `images: string[]` field (base64).
   * Used to auto-route image attachments in the VS Code chat panel.
   */
  supportsVision: boolean;
  /** Tier used to scale prompt complexity and context budget. */
  tier: ModelTier;
  /** Human-readable label for UI display. */
  label?: string;
}

/**
 * Confirmed model inventory as of April 2026.
 *
 * Mac local (localhost:11434):
 * bandit-core:4b/12b-it-qat, gemma3:4b/12b-it-qat, llama3.1, nomic-embed-text
 *
 * RTX 5090 node (ollamaNodeUrl):
 * gemma4:31b, bandit-core:27b-it-qat, gemma3:27b-it-qat, qwen2.5:7b,
 * deepseek-coder:6.7b, llama3 (NOT 3.1 — 8k ctx), nomic-embed-text
 */
const BUILT_IN_PROFILES: Array<{ prefix: string; caps: ModelCapabilities }> = [
  // ── bandit-core fine-tuned variants (text + code only, no vision) ─────────
  {
    prefix: 'bandit-core:4b',
    caps: { contextWindow: 8192, supportsJsonMode: true, supportsToolCalling: false, supportsVision: false, tier: 'small', label: 'Bandit Core 4B' }
  },
  // flipped supportsToolCalling on the Gemma-3-derived
  // bandit-core variants ≥12B. Without it, the loop's `nativeTools`
  // gate at extension.ts:3445 short-circuits and the model gets only
  // the system prompt's XML tool-call instructions, which Gemma 3 does
  // not reliably emit (the `<tool_call>{...}</tool_call>` envelope is
  // a Qwen-flavored convention not in Gemma's training distribution).
  // Result bandit-core-1 produced prose only on a
  // self-eval, zero tool calls. Modern Ollama serves Gemma 3 ≥12B with
  // a tool-calling chat template; the cloud path's serializeBanditPayload
  // already forwards tools through to upstream Ollama. 4B stays off
  // because tool calling is unreliable on small Gemmas.
  {
    prefix: 'bandit-core:12b',
    caps: { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium', label: 'Bandit Core 12B' }
  },
  {
    prefix: 'bandit-core:27b',
    caps: { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium', label: 'Bandit Core 27B' }
  },
  {
    prefix: 'bandit-core:31b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Bandit Core 31B' }
  },
  // Hosted bandit models (via GatewayApi / api.burtson.ai)
  {
    prefix: 'bandit-core-1',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Bandit Core (hosted, 31B)' }
  },
  // bandit-core-2 — frontier general-purpose model on Bandit's hosted cloud
  // backend. This entry used to describe an earlier self-hosted 70B deployment;
  // the gateway has since repointed the alias, and the capabilities here never
  // followed.
  //
  // The stale `supportsToolCalling: false` was not a cosmetic label problem —
  // it silently disabled the entire tool channel. `resolvePreferredToolProtocol`
  // returned 'text-tools', the loop appended the whole registry to the system
  // prompt instead of sending native schemas, and on a workspace with MCP
  // servers connected that inflated the prompt from ~18K to ~142K chars. The
  // model could read tool NAMES in the wall of text but had no channel to call
  // them, so it answered in prose — "I searched for available file-system
  // tools … none are exposed" — and the turn made zero tool calls.
  //
  // The gateway advertises Tools=true, Vision=true, ContextWindow=262144 for
  // this id. Keep this entry in sync with the gateway catalog, or better, let
  // the catalog win — see `registerModelCapabilities({ authoritative: true })`.
  {
    prefix: 'bandit-core-2',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Bandit Core 2' }
  },
  // bandit-logic-2 — frontier coding model on the same hosted backend. It
  // previously had no entry of its own and prefix-matched `bandit-logic`,
  // inheriting that model's profile and label. Tool calling happened to be
  // correct that way, so nothing broke — but the label was wrong in the picker,
  // and any future divergence between the two would have been silently wrong.
  // Declared explicitly, ahead of the shorter `bandit-logic` prefix (the
  // matcher returns the FIRST array match, not the longest).
  {
    prefix: 'bandit-logic-2',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Bandit Logic 2' }
  },
  {
    // Hosted agent-tuned coding model. Repointed 2026-04-23 from an earlier
    // code-completion tune to an agent-trained base with 256K context and
    // native multimodal. Native tool calling is the whole reason we expose it —
    // the capability profile here must match what the gateway actually serves,
    // not bandit-core-1's text-path profile.
    prefix: 'bandit-logic',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Bandit Logic' }
  },

  // ── gemma3 — vision capable (all sizes) ──────────────────────────────────
  // gemma3 supports image input via Ollama's `images: string[]` field.
  // Mac local: gemma3:4b, gemma3:12b-it-qat. RTX 5090 node: gemma3:27b-it-qat.
  // These are the primary vision models — no additional pull needed.
  {
    prefix: 'gemma3:4b',
    caps: { contextWindow: 8192, supportsJsonMode: true, supportsToolCalling: false, supportsVision: true, tier: 'small', label: 'Gemma 3 4B' }
  },
  {
    prefix: 'gemma3:12b',
    caps: { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: false, supportsVision: true, tier: 'medium', label: 'Gemma 3 12B' }
  },
  {
    prefix: 'gemma3:27b',
    caps: { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'medium', label: 'Gemma 3 27B' }
  },

  // ── gemma4 — enhanced vision + 128k context (all sizes) ──────────────────
  // Most-specific prefixes win (longer prefix matched first). The
  // `e2b` / `e4b` variants are "effective" parameter-count tunes that
  // sit at the small-tier boundary — that bare
  // `gemma4:e4b` was being mis-routed to `large` by the catchall
  // below, getting num_ctx=32768 and outputBudgetTokens=8192 on a 4B
  // model. The agent then wandered on open-ended creative asks
  // ("add visual flare") and never committed to a tool call. These
  // explicit small-tier profiles fix that without affecting the 26B+
  // sizes.
  {
    prefix: 'gemma4:e2b',
    caps: { contextWindow: 16384, supportsJsonMode: true, supportsToolCalling: false, supportsVision: true, tier: 'small', label: 'Gemma 4 e2B' }
  },
  // Ollama serves gemma4:e4b and gemma4:12b with a tool template
  // (`/api/show` → capabilities: tools, checked 2026-09-25), so the
  // "small Gemmas get no tools" premise no longer holds. Same README-edit
  // task through the IDE's loop: e4b 7/7 native vs 5/6 text, 12b 5/5
  // native vs 2/5 text (text failures: malformed `<tool_call name=…>`
  // XML). e2b is unmeasured and stays on text.
  {
    prefix: 'gemma4:e4b',
    caps: { contextWindow: 16384, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'small', label: 'Gemma 4 e4B' }
  },
  {
    prefix: 'gemma4:31b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Gemma 4 31B' }
  },
  {
    prefix: 'gemma4:26b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'medium', label: 'Gemma 4 26B' }
  },
  {
    // Catchall for unknown gemma4 sizes. Defaults to `medium` rather
    // than `large` — the previous `large` default flagged any
    // unrecognised size (including the 4B effective tune above
    // before its explicit profile was added) into the heaviest
    // budget. Medium is a safer guess; explicit large variants
    // (31b+) match their own prefix above first.
    prefix: 'gemma4',
    caps: { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'medium', label: 'Gemma 4' }
  },

  // ── Llama 3.x (text only) ─────────────────────────────────────────────────
  // Longer version prefixes first: the plain `llama3` entry below is the
  // original 8k-context Llama 3 and must not swallow 3.1, 3.2 and 3.3, which
  // all have 128k windows and native tool calling. Before 2026-11-28 it caught
  // `llama3.3:70b` (the 70B research clusters host) and gave it an 8k window,
  // the small tier and the text-tools path.
  {
    prefix: 'llama3.3',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Llama 3.3' }
  },
  {
    prefix: 'llama3.2-vision',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: false, supportsVision: true, tier: 'medium', label: 'Llama 3.2 Vision' }
  },
  {
    prefix: 'llama3.2',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'small', label: 'Llama 3.2' }
  },
  {
    prefix: 'llama3.1',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium', label: 'Llama 3.1' }
  },
  {
    prefix: 'llama3',
    caps: { contextWindow: 8192, supportsJsonMode: true, supportsToolCalling: false, supportsVision: false, tier: 'small', label: 'Llama 3' }
  },

  // ── Qwen 3.6 — agent-trained, vision-capable, 256K context ───────────────
  // Released April 2026 with explicit focus on "agentic coding" and
  // "repository-level reasoning" — a genuine upgrade over Qwen 2.5 Coder
  // for tool-use workflows (2.5 Coder is a code-completion tune, not an
  // agent tune). 27B fits RTX 5090 at ~17GB + ample KV room; 35B is
  // tighter (~24GB + trim KV). Multimodal: image paste should go through
  // native vision rather than falling back to OCR.
  {
    prefix: 'qwen3.6:35b',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Qwen 3.6 35B' }
  },
  {
    prefix: 'qwen3.6:27b',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Qwen 3.6 27B' }
  },
  {
    prefix: 'qwen3.6',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Qwen 3.6' }
  },

  // ── Qwen 2.5 Coder (text + code, no vision) ───────────────────────────────
  // Most specific prefixes first (longer match wins before shorter prefix).
  {
    prefix: 'qwen2.5-coder:72b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Qwen 2.5 Coder 72B' }
  },
  {
    prefix: 'qwen2.5-coder:32b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Qwen 2.5 Coder 32B' }
  },
  {
    prefix: 'qwen2.5-coder:14b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium', label: 'Qwen 2.5 Coder 14B' }
  },
  {
    prefix: 'qwen2.5-coder',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium', label: 'Qwen 2.5 Coder' }
  },

  // ── Qwen 2.5 Vision (VL variants) — supportsVision ───────────────────────
  {
    prefix: 'qwen2.5vl',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'medium', label: 'Qwen 2.5 VL' }
  },
  {
    prefix: 'qwen2-vl',
    caps: { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'medium', label: 'Qwen 2 VL' }
  },

  // ── Qwen 2.5 base (non-coder, non-VL) — text only ────────────────────────
  // qwen2.5:7b confirmed on RTX 5090 node. Not a vision model.
  {
    prefix: 'qwen2.5:72b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Qwen 2.5 72B' }
  },
  {
    prefix: 'qwen2.5:32b',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Qwen 2.5 32B' }
  },
  {
    prefix: 'qwen2.5',
    caps: { contextWindow: 131072, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium', label: 'Qwen 2.5' }
  },

  // ── LLaVA — dedicated vision models (optional pull) ──────────────────────
  {
    prefix: 'llava',
    caps: { contextWindow: 4096, supportsJsonMode: false, supportsToolCalling: false, supportsVision: true, tier: 'small', label: 'LLaVA' }
  },

  // ── Kimi (Moonshot, agentic coding — served via Ollama Cloud) ─────────────
  // 1T-class MoE (32B active), 256K context, all tool-capable. The family
  // splits on vision: K2.5 / K2.6 / K2.7-code are native multimodal; base K2
  // and K2-Thinking are text-only. Built-in caps WIN over /api/show probing,
  // so the vision flag must be right per variant — the multimodal entries are
  // listed FIRST (first-prefix-match wins) so they aren't masked by the
  // text-only `kimi-k2`. Cloud tags (`:1t-cloud`, `:cloud`) are de-suffixed
  // by candidateModelIds, so these prefixes match either form.
  {
    prefix: 'kimi-k2.7',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Kimi K2.7 Code (multimodal)' }
  },
  {
    prefix: 'kimi-k2.6',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Kimi K2.6 (multimodal)' }
  },
  {
    prefix: 'kimi-k2.5',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: true, tier: 'large', label: 'Kimi K2.5 (multimodal)' }
  },
  {
    // Base K2 + K2-Thinking — both text-only (K2-Thinking starts with
    // `kimi-k2`, so it lands here correctly).
    prefix: 'kimi-k2',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Kimi K2 (1T MoE)' }
  },
  {
    // Family fallback for any other Kimi tag — conservative on vision; the
    // /api/show probe corrects it for local-daemon pulls.
    prefix: 'kimi',
    caps: { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large', label: 'Kimi' }
  },

  // ── Small / fast ─────────────────────────────────────────────────────────
  {
    prefix: 'deepseek-coder:6.7b',
    caps: { contextWindow: 16384, supportsJsonMode: true, supportsToolCalling: false, supportsVision: false, tier: 'small', label: 'DeepSeek Coder 6.7B' }
  },
];

const DEFAULT_CAPABILITIES: ModelCapabilities = {
  contextWindow: 8192,
  supportsJsonMode: false,
  supportsToolCalling: false,
  supportsVision: false,
  tier: 'small'
};

/**
 * Runtime cache for dynamically discovered model capabilities (e.g. Ollama /api/show).
 * Used ONLY when no built-in profile matches the model ID. Built-in profiles are
 * hand-tuned (correct `supportsToolCalling`, `tier`, etc.); the auto-detector
 * can only infer tier and context-window safely. Letting the cache override
 * built-ins silently downgraded every known model the moment auto-detection
 * ran at boot — bandit-logic lost its `supportsToolCalling: true`, nativeTools
 * gated off, tools were never sent to Ollama, the qwen3.5 parser EOF'd on
 * text-envelope output, and the fallback couldn't recover.
 */
const runtimeCapabilitiesCache = new Map<string, ModelCapabilities>();

/**
 * Capabilities published by a first-party source that KNOWS what it serves —
 * currently the Bandit gateway's model catalog. Unlike the inferred cache
 * above, these win over the built-in table.
 *
 * The distinction is about who is guessing. An `/api/show` probe infers
 * capabilities from a local model's metadata and gets them wrong often enough
 * that built-ins must beat it. The gateway is not inferring: it is reporting
 * the model it is about to route the request to, and it is the only party that
 * knows, because it can repoint an alias at a different backend at any time
 * without a client release.
 *
 * That repoint is exactly how this went wrong: `bandit-core-2` moved from a
 * self-hosted deployment to a cloud backend, the gateway correctly advertised
 * `Tools=true`, and a stale hardcoded `supportsToolCalling: false` overrode it
 * — pushing every turn onto the text-tools path, inflating the system prompt
 * from ~18K to ~142K chars on an MCP-connected workspace, and leaving the model
 * with no channel to call the tools it could see listed. Shipping a corrected
 * table fixes today's aliases; this map stops the next repoint from doing it
 * again.
 */
const authoritativeCapabilities = new Map<string, ModelCapabilities>();

export interface RegisterCapabilitiesOptions {
  /**
   * Set when the source is first-party and definitive about what it serves
   * (the gateway catalog). Overrides the built-in table. Leave unset for
   * probe-based discovery, which must not.
   */
  authoritative?: boolean;
}

/**
 * Register discovered capabilities for a model ID.
 *
 * By default these only take effect when `getModelCapabilities()` finds no
 * built-in match — explicit profiles win over inference. Pass
 * `{ authoritative: true }` for first-party catalog data, which wins over the
 * built-in table instead.
 */
export function registerModelCapabilities(
  modelId: string,
  caps: ModelCapabilities,
  options: RegisterCapabilitiesOptions = {}
): void {
  if (!modelId) {return;}
  const key = modelId.toLowerCase();
  if (options.authoritative) {
    authoritativeCapabilities.set(key, caps);
    return;
  }
  runtimeCapabilitiesCache.set(key, caps);
}

/** Test/reset hook — clears both discovery layers. */
export function clearDiscoveredCapabilities(): void {
  runtimeCapabilitiesCache.clear();
  authoritativeCapabilities.clear();
}

/**
 * Returns capability profile for a given model ID.
 * Check order: (1) built-in prefix profiles, (2) runtime cache, (3) default.
 */
/**
 * Which tool protocol should drive this model's turns.
 *
 * Hand-tuned behavior profiles always win — they encode bake-off results
 * (e.g. small Gemma sizes are MORE reliable on the XML envelope than the
 * native one even where the chat template technically supports tools).
 * For models with no profile (the catch-all 'default'), trust the
 * runtime-detected capability instead of assuming the worst: the Ollama
 * /api/show and /v1/models probes register supportsToolCalling, and the
 * tool-use loop's nativeToolFailureFallback degrades to text-tools
 * mid-turn if the native envelope fails. Native-with-fallback is a
 * strictly better default than text-only for a model that advertises
 * tools.
 */
export function resolvePreferredToolProtocol(modelId: string): 'native-tools' | 'text-tools' {
  const profile = getModelBehaviorProfile(modelId);
  if (profile.id !== 'default') {return profile.protocol.preferred;}
  return getModelCapabilities(modelId).supportsToolCalling ? 'native-tools' : 'text-tools';
}

/**
 * Most tool calls one model reply may run. Hand-tuned behavior profiles
 * keep their measured value. A model with no profile that runs on native
 * tools (resolvePreferredToolProtocol) gets the cap measured for qwen3
 * dense models, 4, instead of the catch-all profile's 1: that 1 assumes
 * the text-tool envelope, where a small model's second call is often
 * malformed, and on native tools it threw away calls the model had made
 * correctly. qwen3.8:27b (no profile) sent two to four reads or edits in
 * one reply in 33 of 326 requests on the 2026-10-19 benchmark's public
 * tasks; all but the first were dropped and re-requested one per reply,
 * 37 extra model calls. Writes in one reply still run one at a time in
 * hosts that serialise them, and same-file writes never race (agent-core
 * parallelExecute).
 */
export const UNPROFILED_NATIVE_MAX_PARALLEL_TOOLS = 4;

export function resolveMaxParallelTools(modelId: string, toolProtocol?: 'native-tools' | 'text-tools'): number {
  const profile = getModelBehaviorProfile(modelId);
  if (profile.id !== 'default') {return profile.reliability.maxParallelTools;}
  const protocol = toolProtocol ?? resolvePreferredToolProtocol(modelId);
  return protocol === 'native-tools'
    ? Math.max(profile.reliability.maxParallelTools, UNPROFILED_NATIVE_MAX_PARALLEL_TOOLS)
    : profile.reliability.maxParallelTools;
}

export function getModelCapabilities(modelId: string): ModelCapabilities {
  if (!modelId) {return DEFAULT_CAPABILITIES;}
  // First-party catalog data outranks the built-in table — see
  // `authoritativeCapabilities`. Checked before the prefix scan so a gateway
  // repoint takes effect without shipping a client release.
  for (const candidate of candidateModelIds(modelId)) {
    const authoritative = authoritativeCapabilities.get(candidate);
    if (authoritative) {return authoritative;}
  }
  for (const candidate of candidateModelIds(modelId)) {
    for (const { prefix, caps } of BUILT_IN_PROFILES) {
      if (candidate.startsWith(prefix.toLowerCase())) {
        // Vision is the one probed fact that may correct a built-in profile:
        // Ollama reports `vision` in /api/show only when the model ships an
        // image projector, so it is not a guess. Family profiles stay
        // conservative (Kimi, Llama 3.2, a user-pulled VL tag under a text
        // family prefix) and the probe lifts them. Everything else in the
        // profile still beats the probe (see runtimeCapabilitiesCache).
        if (!caps.supportsVision && discoveredVision(modelId)) {
          return { ...caps, supportsVision: true };
        }
        return caps;
      }
    }
  }
  for (const candidate of candidateModelIds(modelId)) {
    const cached = runtimeCapabilitiesCache.get(candidate);
    if (cached) {return cached;}
  }
  return DEFAULT_CAPABILITIES;
}

function discoveredVision(modelId: string): boolean {
  for (const candidate of candidateModelIds(modelId)) {
    if (runtimeCapabilitiesCache.get(candidate)?.supportsVision) {return true;}
  }
  return false;
}

/**
 * True only when the model is known not to accept images: a built-in
 * profile, catalogue entry or probe says so. An unknown model (the
 * conservative default profile) may be a custom vision endpoint, so it is
 * not text-only. Direct providers refuse image requests for these models,
 * and hosts use the same answer to leave tool screenshots out instead of
 * failing the turn.
 */
export function isKnownTextOnlyModel(modelId: string): boolean {
  const capabilities = getModelCapabilities(modelId);
  return capabilities !== DEFAULT_CAPABILITIES && !capabilities.supportsVision;
}

/**
 * Derives a model tier from a parameter-size string returned by Ollama /api/show.
 * Examples: "4B" → small, "8B" / "12B" / "27B" → medium, "70B" / "72B" → large.
 */
function deriveTierFromParamSize(paramSize: string): ModelTier {
  const match = paramSize.match(/(\d+(?:\.\d+)?)\s*[Bb]/);
  if (!match) {return 'small';}
  const billions = parseFloat(match[1]);
  if (billions <= 5) {return 'small';}
  if (billions <= 35) {return 'medium';}
  return 'large';
}

/** The parts of Ollama's `/api/show` response the capability probe reads. */
export interface OllamaShowResponse {
  details?: { parameter_size?: string; family?: string };
  model_info?: Record<string, unknown>;
  capabilities?: string[];
}

/**
 * Largest window the probe will report as usable for a locally served model. The declared
 * context length is what the weights support (40,960 for qwen3, 131,072 for gpt-oss,
 * 262,144 for qwen3-coder and gemma4), not what one GPU can hold next to them, and
 * everything downstream sizes itself from this number (injected-context budget, the
 * num_ctx clamp). 32k is what a 32 GB card serves for models up to ~35B; small models keep
 * the 16k the built-in small profiles use (they run on laptops); the largest tier keeps the
 * 131k the probe has always assumed for it.
 */
const PROBED_CONTEXT_WINDOW_CAP: Record<ModelTier, number> = { small: 16384, medium: 32768, large: 131072 };

/** Assumed window when Ollama reports no context length at all (very old servers). */
const PROBED_CONTEXT_WINDOW_FALLBACK: Record<ModelTier, number> = { small: 16384, medium: 32768, large: 131072 };

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * The context length a model declares in its GGUF metadata, as `/api/show` returns it.
 *
 * The key is namespaced by architecture, `<general.architecture>.context_length`:
 * `qwen3.context_length`, `gemma4.context_length`, `gptoss.context_length`,
 * `qwen3moe.context_length`. There is no `llm.context_length` (the key this probe used to
 * read, so the declared value was never used). Deeper keys that merely end in
 * `context_length`, such as `gptoss.rope.scaling.original_context_length: 4096`, describe
 * something else and are ignored.
 */
export function readOllamaContextLength(modelInfo: Record<string, unknown> | undefined): number | undefined {
  if (!modelInfo) {return undefined;}
  const architecture = modelInfo['general.architecture'];
  if (typeof architecture === 'string' && architecture) {
    const declared = positiveInteger(modelInfo[`${architecture}.context_length`]);
    if (declared !== undefined) {return declared;}
  }
  for (const [key, value] of Object.entries(modelInfo)) {
    if (/^[^.]+\.context_length$/.test(key) && positiveInteger(value) !== undefined) {
      return value as number;
    }
  }
  return undefined;
}

/** Capabilities inferred from one `/api/show` response. Pure, so it can be tested on captured payloads. */
export function capabilitiesFromOllamaShow(modelId: string, data: OllamaShowResponse): ModelCapabilities {
  const paramSize = data.details?.parameter_size ?? '';
  const tier = deriveTierFromParamSize(paramSize);
  // The model's own declared context length, capped at what one GPU can serve.
  const declared = readOllamaContextLength(data.model_info);
  const contextWindow = declared !== undefined
    ? Math.min(declared, PROBED_CONTEXT_WINDOW_CAP[tier])
    : PROBED_CONTEXT_WINDOW_FALLBACK[tier];
  const family = (data.details?.family ?? '').toLowerCase();
  // Trust Ollama's advertised capabilities when present. Hard-coding false
  // here silently downgraded every tool-calling model that hit auto-detection
  // before the built-in profile precedence fix landed. Even with that fix,
  // models without a built-in profile (a new tag, a user-pulled variant)
  // should report tools accurately when the runtime says so.
  const caps = new Set((data.capabilities ?? []).map((c) => c.toLowerCase()));
  const supportsJsonMode = true; // All Ollama-served models support format:"json"
  const supportsToolCalling = caps.has('tools');
  const supportsVision =
    caps.has('vision') ||
    family.includes('llava') || family.includes('vision') || family.includes('vl');
  return {
    tier,
    contextWindow,
    supportsJsonMode,
    supportsToolCalling,
    supportsVision,
    label: modelId
  };
}

/**
 * Queries Ollama /api/show to auto-detect capabilities for a model not in BUILT_IN_PROFILES.
 * Returns a ModelCapabilities object on success, null on failure.
 * Silently returns null when Ollama is unreachable or the model is not installed.
 *
 * Call this once per model switch and persist via registerModelCapabilities().
 */
export async function queryOllamaModelCapabilities(
  modelId: string,
  baseUrl: string
): Promise<ModelCapabilities | null> {
  try {
    const url = `${baseUrl.replace(/\/$/, '')}/api/show`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelId }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {return null;}
    return capabilitiesFromOllamaShow(modelId, await response.json() as OllamaShowResponse);
  } catch {
    return null;
  }
}

/**
 * Result of an Ollama context-length health check. Hosts (CLI banner,
 * IDE notification) use this to decide whether to surface a one-time
 * tip about `OLLAMA_CONTEXT_LENGTH`.
 */
export interface OllamaContextCheck {
  /** Loaded num_ctx for the running model, in tokens. Null when the
   * model hasn't been loaded yet (no chat fired since `ollama serve`
   * started) — in that case the host should defer the check to after
   * the first successful chat. */
  loadedContext: number | null;
  /** What our framework asked for via per-request `options.num_ctx`. */
  requestedContext: number;
  /** True when the loaded context is materially smaller than what we
   * asked for AND below an absolute 8K floor. New users on a fresh
   * Ollama install with `OLLAMA_CONTEXT_LENGTH` unset land at 4K
   * (Ollama's default) and feel "super slow" because every prompt
   * thrashes the KV cache. We only flag when the gap is real — a 24K
   * model loaded at 16K is fine, a 24K request loaded at 4K isn't. */
  underweight: boolean;
  /** Shell command the user can run to fix it. Tailored to the gap so
   * a 4K → 16K user gets a different number than a 8K → 24K user. */
  suggestionCommand: string;
}

/**
 * Query Ollama's `/api/ps` for the currently-loaded context length of
 * `modelId` and compare against our requested num_ctx. Returns a check
 * the host can render as a one-time tip. Silently returns underweight=
 * false on any network/parse failure (this is a UX hint, never an error).
 *
 * Why /api/ps and not /api/show: /api/show returns the model's NATIVE
 * context window from the GGUF metadata — that's the maximum the model
 * could be loaded with, not what's actually loaded right now. /api/ps
 * lists currently-resident models and reports the loaded context_length
 * directly. That's the value that determines whether prompts overflow.
 */
export async function checkOllamaLoadedContext(
  baseUrl: string,
  modelId: string,
  requestedContext: number
): Promise<OllamaContextCheck> {
  // Suggest a target ~25% above the requested floor so the env var
  // covers our normal num_ctx + a small headroom for KV growth.
  const suggested = Math.max(16384, Math.ceil(requestedContext * 1.1 / 1024) * 1024);
  const fallback: OllamaContextCheck = {
    loadedContext: null,
    requestedContext,
    underweight: false,
    suggestionCommand: `OLLAMA_CONTEXT_LENGTH=${suggested} ollama serve`
  };
  try {
    const url = `${baseUrl.replace(/\/$/, '')}/api/ps`;
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) {return fallback;}
    const data = await response.json() as {
      models?: Array<{ model?: string; name?: string; context_length?: number }>;
    };
    const lowerId = modelId.toLowerCase();
    const match = (data.models ?? []).find(m =>
      (m.model ?? '').toLowerCase() === lowerId ||
      (m.name ?? '').toLowerCase() === lowerId
    );
    if (!match || typeof match.context_length !== 'number') {
      return fallback;
    }
    const loaded = match.context_length;
    // Underweight: loaded < 8K (absolute floor below which agent prompts
    // get truncated) AND loaded < 75% of requested (a 4K env-var clamp
    // when we asked for 12K — the canonical first-install gotcha).
    const underweight = loaded < 8192 && loaded < requestedContext * 0.75;
    return {
      loadedContext: loaded,
      requestedContext,
      underweight,
      suggestionCommand: `OLLAMA_CONTEXT_LENGTH=${suggested} ollama serve`
    };
  } catch {
    return fallback;
  }
}

/**
 * Returns the maximum number of context file chunks to include based on tier.
 */
export function getContextFileLimit(tier: ModelTier): number {
  switch (tier) {
    case 'large':  return 20;
    case 'medium': return 8;
    case 'small':  return 3;
  }
}

/**
 * Returns the approximate token budget reserved for context (not prompt/response).
 */
export function getContextTokenBudget(caps: ModelCapabilities): number {
  // Reserve ~40% of context window for injected file content.
  return Math.floor(caps.contextWindow * 0.4);
}

/**
 * Approximate per-turn output token budget.
 *
 * The tool-use loop uses this to decide whether a model's planned batch of
 * write/edit calls will exceed the assistant turn's safe output capacity.
 * When the planned content would push past this number, the loop serialises
 * execution so each call gets its own iteration — protecting smaller models
 * from generating malformed JSON in the tail of a multi-file emission, and
 * giving the user a chance to react between approvals.
 *
 * Tier defaults are conservative — they are NOT the model's hard ceiling,
 * they are the point past which output coherence starts to slip on local
 * models. A capable hosted model effectively has no binding budget here.
 *
 * Tier mapping:
 * small → 1024 tokens (4B params, ~4 KB of generated content)
 * medium → 2048 tokens (12B–27B params, ~8 KB)
 * large → 8192 tokens (31B+ params, hosted strong models)
 *
 * Override at runtime by passing `outputBudgetTokens` to the loop directly,
 * or by registering a tuned profile via `registerModelCapabilities`.
 */
export function getOutputTokenBudget(caps: ModelCapabilities): number {
  switch (caps.tier) {
    case 'small':  return 1024;
    case 'medium': return 2048;
    case 'large':  return 8192;
    default:       return 1024;
  }
}

/**
 * Ollama `/api/chat` runtime options per model tier. Ollama's server
 * default `num_ctx` is only 2048 — small enough that our system prompt
 * + tool definitions alone (~4k tokens) overflow and get truncated
 * from the front, which strips the "you are an agent with tools"
 * framing and leaves the model answering from its raw conversational
 * persona ("I can't edit your code"). Passing `num_ctx` per tier
 * fixes this; `keep_alive: -1` prevents the 5-minute idle unload that
 * otherwise forces a cold reload on every follow-up turn.
 *
 * Budgets are conservative — sized to fit common laptop VRAM (16 GB)
 * for small/medium and an RTX 5090 (32 GB) for large. Users can still
 * override via the `banditStealth.ollamaOptions` setting.
 */
export interface OllamaRuntimeOptions {
  num_ctx: number;
  keep_alive: number;
  /**
   * Disables chain-of-thought "thinking mode" for reasoning-capable models
   * (Qwen 3.x, DeepSeek R1, etc.) by passing top-level `think: false` to
   * Ollama's /api/chat. Not nested under `options` — Ollama treats `think`
   * as a first-class request field, not a model parameter. Undefined means
   * "don't send the field" so non-reasoning models aren't affected.
   */
  think?: boolean;
}

/** num_ctx requested for a model nothing is known about. See resolveOllamaRuntimeOptions. */
const UNKNOWN_MODEL_NUM_CTX = 16384;

export function resolveOllamaRuntimeOptions(modelId: string): OllamaRuntimeOptions {
  const caps = getModelCapabilities(modelId);
  // num_ctx is what we REQUEST from Ollama (not the model's native
  // maximum — those are routinely 128K+ and would blow RAM). Pick a
  // value that fits our framework prompt + several tool rounds + a
  // reasonable user turn on commodity hardware. Tiers measured on:
  // - small (4B): fits laptop iGPU / Apple M-series w/o swap.
  // - medium (12B/27B): 16 GB VRAM laptops (MBP Q4).
  // - large (31B+): RTX 5090 class or cluster; Modelfile can still
  // override via its own num_ctx parameter.
  // Anchoring here: the 8-iteration agent runs we saw in April 2026
  // hitting `hitLimit: true` from accumulated tool results on num_ctx
  // 16k. Tiers below give the loop ~24k-32k tokens of room before
  // compaction needs to kick in.
  let num_ctx: number;
  switch (caps.tier) {
    case 'small':
      num_ctx = 12288;   // 4B — bump from 8k; still fits ~8 GB VRAM
      break;
    case 'medium':
      num_ctx = 24576;   // 12B/27B — 24k room for normal agent turns
      break;
    case 'large':
      num_ctx = 32768;   // 31B+ — matches cluster bandit-core:31b Modelfile
      break;
    default:
      num_ctx = 12288;
  }
  if (caps === DEFAULT_CAPABILITIES) {
    // Nothing is known about this model: no built-in profile, and no /api/show probe has
    // registered it (not run yet, failed, or the server is not reachable for metadata).
    // The 8,192-token window DEFAULT_CAPABILITIES assumes is a guess, and clamping the
    // request to it loaded the model with a window smaller than the fixed prompt (about
    // 8,100 tokens of system prompt and tool schemas), so the user's request was the first
    // thing truncated. Ask for a window the agent can work in; Ollama lowers it by itself
    // if the model's real window is smaller.
    num_ctx = UNKNOWN_MODEL_NUM_CTX;
  } else if (caps.contextWindow > 0 && num_ctx > caps.contextWindow) {
    // Clamp to the model's declared native window so we never ask for
    // more than the model can actually honor.
    num_ctx = caps.contextWindow;
  }
  // Thinking-mode default now comes from behavior profiles rather than
  // scattered model-name checks. Users can still override via `/think`
  // (CLI) or banditStealth.thinkingMode (extension).
  const behavior = getModelBehaviorProfile(modelId);
  const thinkDefault = behavior.prompting.thinking === 'on'
    ? true
    : behavior.prompting.thinking === 'off'
      ? false
      : undefined;
  return {
    num_ctx,
    keep_alive: -1,
    ...(thinkDefault !== undefined ? { think: thinkDefault } : {})
  };
}

// Model-id patterns → default tool-use loop cap. Thorough models (Kimi /
// bandit-logic-2, bandit-logic) explore more before answering and
// stall short of a deep task at the generic default, so they get a higher cap.
// First match wins, so bandit-logic-2 is listed ahead of bandit-logic.
const MAX_ITERATION_PATTERNS: ReadonlyArray<readonly [RegExp, number]> = [
  [/(^|[/:])(bandit-logic-2|kimi)/i, 40],
  [/(^|[/:])(bandit-logic|qwen3\.6)/i, 30],
  [/(^|[/:])bandit-core(?!-2)/i, 20]
];

/**
 * Default tool-use loop cap for a model. Used when neither an explicit user
 * override (BANDIT_MAX_ITERATIONS / banditStealth.toolUse.maxIterations) nor a
 * gateway-advertised recommendedMaxIterations is present — callers apply that
 * precedence (explicit > catalog recommended > this). Falls back to a tier
 * default: small models get a tighter cap so they fail fast; everything else 20.
 */
export function resolveDefaultMaxIterations(modelId: string, tier?: ModelTier): number {
  const id = (modelId ?? '').trim();
  for (const [pattern, iterations] of MAX_ITERATION_PATTERNS) {
    if (pattern.test(id)) {
      return iterations;
    }
  }
  return tier === 'small' ? 12 : 20;
}
