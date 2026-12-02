/**
 * Routing disclosure from the Bandit gateway.
 *
 * Hosted model ids are aliases, and the gateway sometimes answers one with
 * something other than the caller's normal route: the cloud backend is down,
 * the plan does not include it, the request carried images the alias cannot
 * read. When that happens it says so, in three places:
 *
 * - headers on every response: `X-Bandit-Backend`, `X-Bandit-Model` (what
 *   served), `X-Bandit-Requested` (the alias asked for), and only on a
 *   different route `X-Bandit-Notice` (one ASCII line) plus
 *   `X-Bandit-Notice-Reason` (a machine code);
 * - a `bandit_notice` object on an SSE chunk, normally before the first
 *   content chunk, occasionally just before [DONE] (`fallback-model`);
 * - a top-level `bandit_notice` on a non-streaming JSON body.
 *
 * The chunk's `message` is preferred (it may carry an em dash); the header is
 * the fallback. No notice field means nothing to show: the served model
 * differing from the alias name is normal.
 *
 * Hosts subscribe with {@link onGatewayRoutingNotice} and decide how to show
 * it (once per distinct message per session is the contract's rule).
 */

import { GatewayRouteTracker, type GatewayRouteListener } from './gatewayRoute';

/** Machine codes the gateway sends in `X-Bandit-Notice-Reason` / `bandit_notice.reason`. */
export type GatewayRoutingReason =
  | 'unpaid'
  | 'local-only'
  | 'allowance'
  | 'plan-gate'
  | 'no-images'
  | 'cloud-unavailable'
  | 'failover'
  | 'fallback-model'
  | (string & {});

export interface GatewayRoutingNotice {
  /** One line for the user. */
  message: string;
  /** Longer prose, when the body carried one. */
  detail?: string;
  reason?: GatewayRoutingReason;
  /** `local` | `openrouter` | `ollama-cloud`. */
  backend?: string;
  /** The model that actually served. */
  model?: string;
  /** The alias the client asked for. */
  requested?: string;
  /** Where the notice came from. */
  source: 'stream' | 'body' | 'header';
}

/** The routing headers every successful gateway response carries. */
export interface GatewayRoutingHeaders {
  backend?: string;
  model?: string;
  requested?: string;
  notice?: string;
  reason?: string;
}

interface HeaderSource {
  get(name: string): string | null;
}

function clean(value: unknown): string | undefined {
  if (typeof value !== 'string') {return undefined;}
  const v = value.replace(/[\r\n]+/g, ' ').trim();
  return v ? v : undefined;
}

/** Read the routing headers. Missing headers come back undefined. */
export function readGatewayRoutingHeaders(headers: HeaderSource | null | undefined): GatewayRoutingHeaders {
  if (!headers || typeof headers.get !== 'function') {return {};}
  const get = (name: string): string | undefined => {
    try {
      return clean(headers.get(name));
    } catch {
      return undefined;
    }
  };
  return {
    backend: get('x-bandit-backend'),
    model: get('x-bandit-model'),
    requested: get('x-bandit-requested'),
    notice: get('x-bandit-notice'),
    reason: get('x-bandit-notice-reason')
  };
}

/** The header notice as a {@link GatewayRoutingNotice}, or null when there is none. */
export function routingNoticeFromHeaders(headers: HeaderSource | null | undefined): GatewayRoutingNotice | null {
  const h = readGatewayRoutingHeaders(headers);
  if (!h.notice) {return null;}
  return {
    message: h.notice,
    reason: h.reason,
    backend: h.backend,
    model: h.model,
    requested: h.requested,
    source: 'header'
  };
}

/**
 * The `bandit_notice` on a parsed SSE chunk or JSON body, or null. Fields the
 * object leaves out are filled from `fallback` (normally the headers).
 */
export function routingNoticeFromBody(
  body: unknown,
  source: 'stream' | 'body',
  fallback?: GatewayRoutingHeaders
): GatewayRoutingNotice | null {
  if (!body || typeof body !== 'object') {return null;}
  const raw = (body as { bandit_notice?: unknown }).bandit_notice;
  if (!raw) {return null;}
  // An older gateway sent the notice as a bare string.
  if (typeof raw === 'string') {
    const message = clean(raw);
    return message
      ? {
        message,
        reason: fallback?.reason,
        backend: fallback?.backend,
        model: fallback?.model,
        requested: fallback?.requested,
        source
      }
      : null;
  }
  if (typeof raw !== 'object') {return null;}
  const n = raw as Record<string, unknown>;
  const message = clean(n.message) ?? fallback?.notice;
  if (!message) {return null;}
  const detail = clean(n.detail);
  return {
    message,
    ...(detail ? { detail } : {}),
    reason: clean(n.reason) ?? fallback?.reason,
    backend: clean(n.backend) ?? fallback?.backend,
    model: clean(n.model) ?? fallback?.model,
    requested: clean(n.requested) ?? fallback?.requested,
    source
  };
}

/* ── Subscription ─────────────────────────────────────────────────── */

export type GatewayRoutingNoticeListener = (notice: GatewayRoutingNotice) => void;

const listeners = new Set<GatewayRoutingNoticeListener>();

/**
 * Called with every routing notice the `bandit` provider sees. Returns the
 * unsubscribe function. Listeners run synchronously, before the response
 * chunk that carried the notice is yielded; a throwing listener is ignored.
 * Deduplication is the host's job (it knows what a session is).
 */
export function onGatewayRoutingNotice(listener: GatewayRoutingNoticeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Deliver a notice to every listener. Exported for hosts with their own transport. */
export function emitGatewayRoutingNotice(notice: GatewayRoutingNotice): void {
  for (const listener of [...listeners]) {
    try {
      listener(notice);
    } catch {
      // A host's display bug must not break the turn.
    }
  }
}

/**
 * Per-response bookkeeping: the header notice is announced only when the body
 * did not carry one (the body's message is preferred, and the two describe
 * the same event), and each distinct message once per response.
 */
export class RoutingNoticeTracker {
  private readonly routes: GatewayRouteTracker;
  private readonly headers: GatewayRoutingHeaders;
  private readonly announced = new Set<string>();
  private headerPending: boolean;

  constructor(headers: HeaderSource | null | undefined, onRoute?: GatewayRouteListener) {
    this.routes = new GatewayRouteTracker(onRoute);
    this.headers = readGatewayRoutingHeaders(headers);
    this.headerPending = Boolean(this.headers.notice);
  }

  get routing(): GatewayRoutingHeaders {
    return this.headers;
  }

  /** Inspect a parsed chunk / body; returns the notice when it carried a new one. */
  observe(body: unknown, source: 'stream' | 'body'): GatewayRoutingNotice | null {
    this.routes.observe(body, source);
    const notice = routingNoticeFromBody(body, source, this.headers);
    if (!notice) {return null;}
    // The header and the first body notice describe the same event.
    this.headerPending = false;
    return this.announce(notice);
  }

  /**
   * The header notice, if no body notice has replaced it. Call before the
   * first content is yielded (streaming) or after parsing the body.
   */
  flushHeader(): GatewayRoutingNotice | null {
    if (!this.headerPending) {return null;}
    this.headerPending = false;
    const h = this.headers;
    if (!h.notice) {return null;}
    return this.announce({
      message: h.notice,
      reason: h.reason,
      backend: h.backend,
      model: h.model,
      requested: h.requested,
      source: 'header'
    });
  }

  private announce(notice: GatewayRoutingNotice): GatewayRoutingNotice | null {
    if (this.announced.has(notice.message)) {return null;}
    this.announced.add(notice.message);
    emitGatewayRoutingNotice(notice);
    return notice;
  }
}
