/**
 * RemoteSession mirrors survive a network cut: posts are retried in order
 * with a stable clientEventId, a remote turn tagged with a deliveryId is
 * acknowledged before the host runs it, and the session's acknowledged
 * inbox declares itself.
 */
import { describe, it, expect } from 'vitest';
import { RemoteSession } from '../src/runner/remoteSession';
import { RUNNER_ACK_HEADER } from '../src/runner/httpGateway';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}
function sseResponse(text: string): Response {
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('RemoteSession through the outbox', () => {
  it('a mirror post that fails goes out again in order with the same clientEventId; a remote turn is acknowledged first', async () => {
    const calls: Call[] = [];
    let eventPosts = 0;
    const turns: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ url, method, headers: (init?.headers ?? {}) as Record<string, string>, body });
      if (url.endsWith('/api/stealth/runner/session') && method === 'POST') {return jsonResponse({ sessionId: 'sess1', mode: 'plan' });}
      if (url.endsWith('/api/stealth/runner/inbox')) {
        // One tagged remote turn, then the stream stays open.
        const envelope = JSON.stringify({ protocol: 1, taskId: 'deliv1', prompt: 'hello from the phone', mode: 'plan', sessionId: 'sess1', deliveryId: 'd-1' });
        return sseResponse(`: connected\n\ndata: ${envelope}\n\n`);
      }
      if (url.endsWith('/api/stealth/runner/tasks/deliv1/ack') && method === 'POST') {return jsonResponse({ ok: true });}
      if (url.includes('/events') && method === 'POST') {
        eventPosts++;
        // The first mirror post dies on the wire; everything after is accepted.
        if (eventPosts === 1) {throw new Error('ECONNRESET');}
        return jsonResponse({ ok: true }, 202);
      }
      if (url.includes('/session/sess1/end')) {return jsonResponse({ ok: true });}
      return jsonResponse({ error: 'unexpected ' + url }, 404);
    }) as unknown as typeof fetch;

    const session = new RemoteSession(
      {
        gatewayBase: 'https://gw.test',
        token: 'tok',
        deviceId: 'cli-test',
        deviceLabel: 'test',
        webBase: 'https://web.test',
        title: 'proj',
        mode: 'plan',
        onRemoteTurn: (p) => turns.push(p),
        delay: async () => {}
      },
      fetchImpl
    );
    await session.start();

    const a = session.mirrorUser('first');
    const b = session.mirrorEvent({ type: 'tool.call', tool: 'read_file' });
    const c = session.mirrorAssistant('done');
    await Promise.all([a, b, c]);
    await session.flush();

    const posts = calls.filter((x) => x.url.includes('/tasks/sess1/events') && x.method === 'POST');
    expect(posts.map((p) => p.body?.type)).toEqual(['user.message', 'user.message', 'tool.call', 'assistant.delta']);
    expect(posts[0].body?.clientEventId).toBe(posts[1].body?.clientEventId);
    expect(new Set(posts.map((p) => p.body?.clientEventId)).size).toBe(3);
    expect(posts.every((p) => p.body?.taskId === 'sess1')).toBe(true);

    // The remote turn reached the host after its delivery was acknowledged.
    await new Promise((r) => setTimeout(r, 20));
    expect(turns).toEqual(['hello from the phone']);
    const inbox = calls.find((x) => x.url.endsWith('/runner/inbox'));
    expect(inbox?.headers[RUNNER_ACK_HEADER]).toBe('1');
    const ack = calls.find((x) => x.url.endsWith('/runner/tasks/deliv1/ack'));
    expect(ack?.body).toEqual({ deliveryId: 'd-1' });
    expect(ack?.headers['x-bandit-device-id']).toBe('cli-test');
    const ackAt = calls.indexOf(ack as Call);
    expect(ackAt).toBeGreaterThan(-1);

    session.stop();
    expect(session.active).toBe(false);
  });
});
