import { describe, expect, it } from 'vitest';
import { createProvider, gatewayRouteFromBody, gatewayRouteText, onGatewayRoute, syncGatewayModelCapabilities, MODEL_ROUTING_CAPABILITIES, type GatewayRoute } from '../src';

const route = {
  requested: 'bandit-ergo-preview', effectiveAlias: 'bandit-logic', backend: 'openrouter',
  model: 'moonshotai/kimi-k2.6', displayName: 'Kimi K2.6', hosting: 'cloud',
  provider: 'Example host', reason: 'vision-route', reasoningEffort: 'low'
};

describe('actual response route', () => {
  it('keeps concurrent provider route callbacks scoped to their own answers', async () => {
    const run = async (model: string) => {
      const seen: string[] = [];
      const provider = await createProvider({
        kind: 'bandit', apiUrl: 'https://gateway.example',
        onRoute: (actual) => seen.push(actual.model),
        fetchImpl: async () => Response.json({ bandit_route: { ...route, model }, choices: [{ message: { content: model } }] })
      });
      for await (const _chunk of provider.chat({ model: 'bandit-logic', messages: [{ role: 'user', content: 'hi' }], stream: false })) { /* consume */ }
      return seen;
    };
    expect(await Promise.all([run('model-a'), run('model-b')])).toEqual([['model-a'], ['model-b']]);
  });
  for (const modelRouting of [undefined, true]) {
    it(`negotiates preview catalogue and chat only for opted-in hosts (${modelRouting ?? 'legacy'})`, async () => {
      const headers: Headers[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        headers.push(new Headers(init?.headers));
        return Response.json({ models: [], choices: [{ message: { content: 'ok' } }] });
      };
      await syncGatewayModelCapabilities({ gatewayUrl: 'https://gateway.example', fetchImpl, modelRouting });
      const provider = await createProvider({ kind: 'bandit', apiUrl: 'https://gateway.example', fetchImpl, modelRouting });
      for await (const _chunk of provider.chat({ model: 'bandit-logic', messages: [{ role: 'user', content: 'hi' }], stream: false })) { /* consume */ }
      expect(headers).toHaveLength(2);
      for (const header of headers) {
        expect(header.get('X-Bandit-Capabilities')).toBe(modelRouting ? MODEL_ROUTING_CAPABILITIES : null);
      }
    });
  }
  it('rejects incomplete identities and keeps unknown provider absent', () => {
    expect(gatewayRouteFromBody({ bandit_route: { requested: 'bandit-logic' } }, 'body')).toBeNull();
    const parsed = gatewayRouteFromBody({ bandit_route: { ...route, provider: null } }, 'body');
    expect(parsed?.provider).toBeUndefined();
    expect(gatewayRouteText(parsed!)).toContain('Kimi K2.6 (moonshotai/kimi-k2.6)');
  });

  for (const stream of [true, false]) {
    it(`delivers actual identity from ${stream ? 'SSE' : 'JSON'} without needing a fallback notice`, async () => {
      const frame = { bandit_route: route, choices: [{ delta: { content: 'hello' }, message: { content: 'hello' } }] };
      const seen: GatewayRoute[] = [];
      const off = onGatewayRoute((value) => seen.push(value));
      const provider = await createProvider({
        kind: 'bandit', apiUrl: 'https://gateway.example', apiKey: 'test',
        fetchImpl: async () => new Response(stream
          ? `data: ${JSON.stringify(frame)}\n\ndata: ${JSON.stringify({ bandit_route: route })}\n\ndata: [DONE]\n\n`
          : JSON.stringify(frame), { headers: { 'content-type': stream ? 'text/event-stream' : 'application/json' } })
      });
      try {
        let text = '';
        for await (const chunk of provider.chat({ model: 'bandit-ergo-preview', messages: [{ role: 'user', content: 'look' }], stream })) {
          text += chunk.message?.content ?? '';
        }
        expect(text).toBe('hello');
        expect(seen).toEqual([{ ...route, source: stream ? 'stream' : 'body' }]);
      } finally { off(); }
    });
  }
});
