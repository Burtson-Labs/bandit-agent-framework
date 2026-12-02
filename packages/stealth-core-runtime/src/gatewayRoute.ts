/** Opt in only after the host retains image history and displays actual routes. */
export const MODEL_ROUTING_CAPABILITIES = 'image-history-v1,model-route-v1';

/** The model that actually answered, separate from a routing alias's planned pool. */
export interface GatewayRoute {
  requested: string;
  effectiveAlias?: string;
  backend: string;
  model: string;
  provider?: string;
  displayName?: string;
  hosting?: 'local' | 'cloud';
  reasoningEffort?: string;
  reason?: string;
  source: 'stream' | 'body';
}

const clean = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.replace(/[\r\n]+/g, ' ').trim() : undefined;

/** Only the response's explicit route is evidence of the model that answered. */
export function gatewayRouteFromBody(body: unknown, source: GatewayRoute['source']): GatewayRoute | null {
  if (!body || typeof body !== 'object') {return null;}
  const raw = (body as { bandit_route?: unknown }).bandit_route;
  if (!raw || typeof raw !== 'object') {return null;}
  const r = raw as Record<string, unknown>;
  const requested = clean(r.requested);
  const backend = clean(r.backend);
  const model = clean(r.model);
  if (!requested || !backend || !model) {return null;}
  return {
    requested, backend, model, source,
    ...(clean(r.effectiveAlias) ? { effectiveAlias: clean(r.effectiveAlias) } : {}),
    ...(clean(r.provider) ? { provider: clean(r.provider) } : {}),
    ...(clean(r.displayName) ? { displayName: clean(r.displayName) } : {}),
    ...(r.hosting === 'local' || r.hosting === 'cloud' ? { hosting: r.hosting } : {}),
    ...(clean(r.reasoningEffort) ? { reasoningEffort: clean(r.reasoningEffort) } : {}),
    ...(clean(r.reason) ? { reason: clean(r.reason) } : {})
  };
}

export type GatewayRouteListener = (route: GatewayRoute) => void;
const listeners = new Set<GatewayRouteListener>();

export function onGatewayRoute(listener: GatewayRouteListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export class GatewayRouteTracker {
  private last: string | undefined;
  constructor(private readonly listener?: GatewayRouteListener) {}

  observe(body: unknown, source: GatewayRoute['source']): void {
    const route = gatewayRouteFromBody(body, source);
    if (!route) {return;}
    const key = JSON.stringify({ ...route, source: undefined });
    if (key === this.last) {return;}
    this.last = key;
    for (const listener of new Set([...listeners, ...(this.listener ? [this.listener] : [])])) {
      try { listener(route); } catch { /* Display errors cannot break inference. */ }
    }
  }
}

/** Compact response detail; primary controls continue to use the selected alias. */
export function gatewayRouteText(route: GatewayRoute): string {
  const model = route.displayName && route.displayName !== route.model
    ? `${route.displayName} (${route.model})` : route.model;
  const hosting = route.hosting === 'local' ? 'Hosted by Burtson Labs' : route.hosting === 'cloud' ? 'External provider' : undefined;
  const details = [hosting, route.provider, route.reasoningEffort ? `${route.reasoningEffort} reasoning` : undefined].filter(Boolean);
  return `Answered by ${model}${details.length ? ` · ${details.join(' · ')}` : ''}`;
}
