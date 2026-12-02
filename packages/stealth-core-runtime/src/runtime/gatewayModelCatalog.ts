/**
 * Fetches the Bandit gateway's model catalog and registers it as authoritative
 * capability data.
 *
 * Hosted model ids (`bandit-core-1`, `bandit-core-2`, `bandit-logic`, …) are
 * aliases. The gateway decides what backend each one resolves to and can
 * repoint it at any time; the client's hardcoded capability table can only be
 * corrected by shipping a release. When those two disagree, the client wins by
 * default — and silently, because nothing surfaces the mismatch.
 *
 * That is not hypothetical. `bandit-core-2` was repointed to a different
 * backend, the gateway correctly advertised `Tools: true`, and a stale
 * hardcoded `supportsToolCalling: false` sent every turn down the text-tools
 * path: the whole tool registry got inlined into the system prompt (~18K →
 * ~142K chars on an MCP-connected workspace) and the model, handed no native
 * schemas, answered in prose while insisting the tools were "not exposed". A
 * user-visible "the model can't use tools anymore" bug caused entirely by
 * client-side metadata drift.
 *
 * Registering the catalog as authoritative closes that class of bug: the party
 * that routes the request is the party that describes it.
 *
 * Best-effort by design — a failed fetch leaves the built-in profiles in place,
 * which is the current behavior. Never throws, never blocks a turn.
 */
import { registerModelCapabilities, type ModelCapabilities, type ModelTier } from './modelCapabilities';
import { MODEL_ROUTING_CAPABILITIES } from '../gatewayRoute';

/** Shape returned by GET /api/stealth/models. Extra fields are ignored. */
interface GatewayModelInfo {
  id?: string;
  displayName?: string;
  description?: string;
  routingPool?: string;
  primaryModel?: { id?: unknown; displayName?: unknown; hosting?: unknown; vision?: unknown };
  reasoningEffort?: string;
  contextWindow?: number;
  contextLength?: number;
  tier?: string;
  vision?: boolean;
  tools?: boolean;
  thinking?: boolean;
  cloud?: boolean;
  available?: boolean;
  recommendedMaxIterations?: number;
  servedBy?: { backend?: unknown; model?: unknown; label?: unknown } | null;
  routedLocally?: boolean;
  unavailableReason?: string;
}

/** What the gateway would serve this caller for an alias right now. */
export interface GatewayServedBy {
  backend?: string;
  model?: string;
  label?: string;
}

export interface GatewayCatalogEntry {
  id: string;
  caps: ModelCapabilities;
  available: boolean;
  description?: string;
  routingPool?: string;
  primaryModel?: { id: string; displayName: string; hosting: 'local' | 'cloud'; vision: boolean };
  reasoningEffort?: string;
  recommendedMaxIterations?: number;
  /** What this caller would be served right now (routing disclosure). */
  servedBy?: GatewayServedBy;
  /** True when the alias normally runs on Bandit Cloud for this caller's
   *  route but would be answered by the local model now. */
  routedLocally?: boolean;
  /** One line explaining `available: false`. Advisory: the gateway still
   *  serves the alias if asked, so pickers show it without blocking. */
  unavailableReason?: string;
}

function readServedBy(raw: GatewayModelInfo['servedBy']): GatewayServedBy | undefined {
  if (!raw || typeof raw !== 'object') {return undefined;}
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const out: GatewayServedBy = {};
  const backend = pick(raw.backend);
  const model = pick(raw.model);
  const label = pick(raw.label);
  if (backend) {out.backend = backend;}
  if (model) {out.model = model;}
  if (label) {out.label = label;}
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeTier(raw: unknown, contextWindow: number): ModelTier {
  const t = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (t === 'small' || t === 'medium' || t === 'large') {return t;}
  // Fall back to the same shape the gateway uses when it derives tier itself.
  if (contextWindow >= 131072) {return 'large';}
  if (contextWindow >= 32768) {return 'medium';}
  return 'small';
}

/**
 * Convert one catalog row into a capability profile.
 *
 * `tools` and `vision` are read strictly: only an explicit `true` enables them.
 * A catalog that omits the field must not be read as "supported" — the failure
 * mode of a false positive here is sending native schemas to a model that
 * can't parse them, which breaks the turn outright.
 */
export function catalogEntryToCapabilities(model: GatewayModelInfo): GatewayCatalogEntry | null {
  const id = typeof model.id === 'string' ? model.id.trim() : '';
  if (!id) {return null;}
  const contextWindow = typeof model.contextWindow === 'number' && model.contextWindow > 0
    ? model.contextWindow
    : typeof model.contextLength === 'number' && model.contextLength > 0
      ? model.contextLength
      : 8192;
  const servedBy = readServedBy(model.servedBy);
  const clean = (value: unknown) => typeof value === 'string' && value.trim()
    ? value.replace(/[\r\n]+/g, ' ').trim() : undefined;
  const primary = model.primaryModel;
  const primaryModel: GatewayCatalogEntry['primaryModel'] = primary && clean(primary.id) &&
    (primary.hosting === 'local' || primary.hosting === 'cloud')
    ? { id: clean(primary.id)!, displayName: clean(primary.displayName) ?? clean(primary.id)!, hosting: primary.hosting, vision: primary.vision === true }
    : undefined;
  const unavailableReason = typeof model.unavailableReason === 'string' && model.unavailableReason.trim()
    ? model.unavailableReason.replace(/[\r\n]+/g, ' ').trim()
    : undefined;
  return {
    id,
    available: model.available !== false,
    ...(clean(model.description) ? { description: clean(model.description) } : {}),
    ...(clean(model.routingPool) ? { routingPool: clean(model.routingPool) } : {}),
    ...(clean(model.reasoningEffort) ? { reasoningEffort: clean(model.reasoningEffort) } : {}),
    ...(primaryModel ? { primaryModel } : {}),
    recommendedMaxIterations: typeof model.recommendedMaxIterations === 'number'
      ? model.recommendedMaxIterations
      : undefined,
    ...(servedBy ? { servedBy } : {}),
    ...(typeof model.routedLocally === 'boolean' ? { routedLocally: model.routedLocally } : {}),
    ...(unavailableReason ? { unavailableReason } : {}),
    caps: {
      contextWindow,
      // The catalog has no json-mode field; every hosted model that supports
      // tools supports structured output, and the flag is only a formatting
      // hint, so deriving it from `tools` is safe here.
      supportsJsonMode: model.tools === true,
      supportsToolCalling: model.tools === true,
      supportsVision: model.vision === true,
      tier: normalizeTier(model.tier, contextWindow),
      label: typeof model.displayName === 'string' && model.displayName.trim()
        ? model.displayName.trim()
        : id
    }
  };
}

export interface FetchGatewayCatalogOptions {
  gatewayUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Host opt-in; older hosts must not discover image-handoff preview routes. */
  modelRouting?: boolean;
}

/**
 * Fetch the catalog and register every entry as authoritative.
 *
 * Returns the parsed entries so callers can also drive a model picker from the
 * same round-trip. Returns an empty array on any failure.
 */
export async function syncGatewayModelCapabilities(
  options: FetchGatewayCatalogOptions
): Promise<GatewayCatalogEntry[]> {
  const { gatewayUrl, apiKey, timeoutMs = 8000 } = options;
  if (!gatewayUrl) {return [];}
  const doFetch = options.fetchImpl ?? fetch;
  const url = `${gatewayUrl.replace(/\/+$/, '')}/api/stealth/models`;
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.modelRouting) {headers['X-Bandit-Capabilities'] = MODEL_ROUTING_CAPABILITIES;}
    if (apiKey) {headers.Authorization = `Bearer ${apiKey}`;}
    const res = await doFetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {return [];}
    const body = await res.json() as unknown;
    const rows: GatewayModelInfo[] = Array.isArray(body)
      ? body as GatewayModelInfo[]
      : Array.isArray((body as { models?: unknown }).models)
        ? (body as { models: GatewayModelInfo[] }).models
        : [];
    const entries: GatewayCatalogEntry[] = [];
    for (const row of rows) {
      const entry = catalogEntryToCapabilities(row);
      if (!entry) {continue;}
      registerModelCapabilities(entry.id, entry.caps, { authoritative: true });
      entries.push(entry);
    }
    return entries;
  } catch {
    // Offline, unauthenticated, timed out, or malformed — keep the built-ins.
    return [];
  }
}
