import { afterEach, describe, expect, it } from 'vitest';
import {
  catalogEntryToCapabilities,
  createProvider,
  onGatewayRoutingNotice,
  readGatewayRoutingHeaders,
  routingNoticeFromBody,
  type GatewayRoutingNotice
} from '../src';

/**
 * Gateway routing disclosure (GatewayApi contract, 2026-11-28): the gateway
 * tells the client when the model that answered differs from the caller's
 * normal route for the alias. The `bandit` provider reads it from headers,
 * SSE chunks and JSON bodies and hands it to the host's listeners.
 */

const EM = '—';
const STREAM_MESSAGE = `Bandit Core 2 unavailable (Bandit Cloud is unavailable right now) ${EM} answered by Bandit Core (local)`;
const HEADER_MESSAGE = 'Bandit Core 2 unavailable (Bandit Cloud is unavailable right now) - answered by Bandit Core (local)';

const routingHeaders = (withNotice: boolean): Record<string, string> => ({
  'x-bandit-backend': 'local',
  'x-bandit-model': 'bandit-core:31b',
  'x-bandit-requested': 'bandit-core-2',
  ...(withNotice
    ? { 'x-bandit-notice': HEADER_MESSAGE, 'x-bandit-notice-reason': 'cloud-unavailable' }
    : {})
});

const noticeChunk = (message = STREAM_MESSAGE, reason = 'cloud-unavailable') => ({
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
  bandit_notice: {
    message,
    detail: 'Bandit Cloud did not answer; your request went to Bandit Core on Burtson hardware.',
    reason,
    backend: 'local',
    model: 'bandit-core:31b',
    requested: 'bandit-core-2'
  }
});

const sse = (...frames: Array<object | string>): string =>
  frames.map((f) => `data: ${typeof f === 'string' ? f : JSON.stringify(f)}\n\n`).join('');

function gateway(body: string, headers: Record<string, string>, contentType: string) {
  return (async () =>
    new Response(body, { status: 200, headers: { 'content-type': contentType, ...headers } })) as typeof fetch;
}

async function run(
  fetchImpl: typeof fetch,
  stream: boolean
): Promise<{ text: string; notices: GatewayRoutingNotice[]; order: string[] }> {
  const notices: GatewayRoutingNotice[] = [];
  const order: string[] = [];
  const off = onGatewayRoutingNotice((n) => {
    notices.push(n);
    order.push(`notice:${n.source}`);
  });
  try {
    const provider = await createProvider({ kind: 'bandit', apiUrl: 'https://gw.example/completions', apiKey: 'k', fetchImpl });
    let text = '';
    for await (const chunk of provider.chat({ model: 'bandit-core-2', messages: [{ role: 'user', content: 'say pong' }], stream })) {
      if (chunk.message?.content) {
        order.push('content');
        text += chunk.message.content;
      }
    }
    return { text, notices, order };
  } finally {
    off();
  }
}

const listenersToClean: Array<() => void> = [];
afterEach(() => {
  while (listenersToClean.length) {listenersToClean.pop()?.();}
});

describe('bandit provider routing notices', () => {
  it('announces the stream chunk notice (em dash kept) before the first content, not the header copy', async () => {
    const body = sse(
      noticeChunk(),
      { choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      '[DONE]'
    );
    const { text, notices, order } = await run(gateway(body, routingHeaders(true), 'text/event-stream'), true);
    expect(text).toBe('pong');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      message: STREAM_MESSAGE,
      reason: 'cloud-unavailable',
      backend: 'local',
      model: 'bandit-core:31b',
      requested: 'bandit-core-2',
      source: 'stream'
    });
    expect(order).toEqual(['notice:stream', 'content']);
  });

  it('falls back to the ASCII header when the stream carries no notice', async () => {
    const body = sse({ choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: 'stop' }] }, '[DONE]');
    const { notices, order } = await run(gateway(body, routingHeaders(true), 'text/event-stream'), true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ message: HEADER_MESSAGE, reason: 'cloud-unavailable', source: 'header' });
    expect(order).toEqual(['notice:header', 'content']);
  });

  it('announces nothing when the gateway sent no notice (served model differing from the alias is normal)', async () => {
    const body = sse({ choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: 'stop' }] }, '[DONE]');
    const { notices, text } = await run(gateway(body, routingHeaders(false), 'text/event-stream'), true);
    expect(text).toBe('pong');
    expect(notices).toEqual([]);
  });

  it('announces a late fallback-model notice that arrives just before [DONE]', async () => {
    const late = 'Kimi K2.6 answered instead of the primary model (fallback-model)';
    const body = sse(
      { choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: null }] },
      noticeChunk(late, 'fallback-model'),
      '[DONE]'
    );
    const { notices, order } = await run(gateway(body, routingHeaders(false), 'text/event-stream'), true);
    expect(notices.map((n) => n.reason)).toEqual(['fallback-model']);
    expect(order).toEqual(['content', 'notice:stream']);
  });

  it('reads a late notice that follows the finish_reason chunk in the same read', async () => {
    const body = sse(
      { choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: 'stop' }] },
      noticeChunk('served by a fallback model', 'fallback-model'),
      '[DONE]'
    );
    const { notices } = await run(gateway(body, routingHeaders(false), 'text/event-stream'), true);
    expect(notices.map((n) => n.message)).toEqual(['served by a fallback model']);
  });

  it('reads a top-level bandit_notice on a non-streaming JSON body', async () => {
    const body = JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'pong' } }],
      bandit_notice: noticeChunk().bandit_notice
    });
    const { text, notices } = await run(gateway(body, routingHeaders(true), 'application/json'), false);
    expect(text).toBe('pong');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ message: STREAM_MESSAGE, source: 'body' });
  });

  it('uses the header on a non-streaming body without a notice', async () => {
    const body = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pong' } }] });
    const { notices } = await run(gateway(body, routingHeaders(true), 'application/json'), false);
    expect(notices.map((n) => n.source)).toEqual(['header']);
  });

  it('a throwing listener does not break the turn', async () => {
    listenersToClean.push(onGatewayRoutingNotice(() => { throw new Error('display bug'); }));
    const body = sse(noticeChunk(), { choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: 'stop' }] }, '[DONE]');
    const { text, notices } = await run(gateway(body, routingHeaders(true), 'text/event-stream'), true);
    expect(text).toBe('pong');
    expect(notices).toHaveLength(1);
  });

  it('unsubscribe stops delivery', async () => {
    const seen: string[] = [];
    const off = onGatewayRoutingNotice((n) => seen.push(n.message));
    off();
    const body = sse(noticeChunk(), '[DONE]');
    await run(gateway(body, routingHeaders(true), 'text/event-stream'), true);
    expect(seen).toEqual([]);
  });
});

describe('routing helpers', () => {
  it('reads the routing headers case-insensitively', () => {
    const h = readGatewayRoutingHeaders(new Headers({ 'X-Bandit-Model': 'bandit-core:31b', 'X-Bandit-Notice': ' answered locally ' }));
    expect(h).toEqual({ backend: undefined, model: 'bandit-core:31b', requested: undefined, notice: 'answered locally', reason: undefined });
  });

  it('folds stray newlines from a header source that allows them', () => {
    const h = readGatewayRoutingHeaders({ get: (n) => (n === 'x-bandit-notice' ? 'a\nb' : null) });
    expect(h.notice).toBe('a b');
  });

  it('accepts the older bare-string notice and fills fields from the headers', () => {
    const n = routingNoticeFromBody({ bandit_notice: 'Answered locally' }, 'stream', { reason: 'failover', backend: 'local' });
    expect(n).toMatchObject({ message: 'Answered locally', reason: 'failover', backend: 'local', source: 'stream' });
  });

  it('ignores an empty or malformed notice', () => {
    expect(routingNoticeFromBody({ bandit_notice: { message: '  ' } }, 'stream')).toBeNull();
    expect(routingNoticeFromBody({ bandit_notice: 42 }, 'stream')).toBeNull();
    expect(routingNoticeFromBody(null, 'body')).toBeNull();
  });
});

describe('catalog routing fields', () => {
  it('keeps servedBy, routedLocally and unavailableReason', () => {
    const entry = catalogEntryToCapabilities({
      id: 'bandit-core-2',
      available: false,
      routedLocally: true,
      unavailableReason: 'Bandit Cloud is included with paid plans - requests are answered by Bandit Core (local)',
      servedBy: { backend: 'local', model: 'bandit-core:31b', label: 'Bandit Core (local)' }
    } as Parameters<typeof catalogEntryToCapabilities>[0]);
    expect(entry).toMatchObject({
      id: 'bandit-core-2',
      available: false,
      routedLocally: true,
      unavailableReason: 'Bandit Cloud is included with paid plans - requests are answered by Bandit Core (local)',
      servedBy: { backend: 'local', model: 'bandit-core:31b', label: 'Bandit Core (local)' }
    });
  });

  it('leaves the fields off rows that do not carry them', () => {
    const entry = catalogEntryToCapabilities({ id: 'bandit-core-1', servedBy: { backend: 7 } } as Parameters<typeof catalogEntryToCapabilities>[0]);
    expect(entry).not.toHaveProperty('servedBy');
    expect(entry).not.toHaveProperty('routedLocally');
    expect(entry).not.toHaveProperty('unavailableReason');
    expect(entry?.available).toBe(true);
  });
});
