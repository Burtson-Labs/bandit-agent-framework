/**
 * The runner inbox SSE reader against what the gateway (behind ingress-nginx
 * and Cloudflare) actually sends: `: ping` comments, `event: ping` heartbeats,
 * CRLF line endings, events split across chunks, and — when a proxy leaves a
 * connection half-open — silence, which must trigger a reconnect.
 */
import { describe, it, expect } from 'vitest';
import { HttpRunnerGateway, RUNNER_ACK_HEADER, readSseData } from '../src/runner/httpGateway';
import type { RemoteTask } from '../src/runner/contract';

const enc = new TextEncoder();

/** A body that emits `chunks` in order and then either closes or hangs open. */
function body(chunks: string[], hang = false): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(enc.encode(chunks[i++]));
        return;
      }
      if (!hang) {controller.close();}
      // hang: never enqueue again, never close — a half-open connection.
      return new Promise<void>(() => {});
    }
  });
}

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const s of stream) {out.push(s);}
  return out;
}

const task = (id: string) => JSON.stringify({ taskId: id, prompt: 'p', protocol: 1 });

describe('readSseData', () => {
  it('ignores keepalive comments and event: ping heartbeats', async () => {
    const data = await collect(
      readSseData(
        body([
          ': connected\n\n',
          ': ping\n\n',
          'event: ping\ndata: {"message":"heartbeat"}\n\n',
          `data: ${task('t1')}\n\n`
        ]),
        new AbortController().signal
      )
    );
    // The heartbeat's data is yielded as data (the reader is generic) but it
    // is not a task — parseTask drops it; see the inbox test below.
    expect(data).toEqual(['{"message":"heartbeat"}', task('t1')]);
  });

  it('handles CRLF line endings and events split across chunks', async () => {
    const t = task('t2');
    const data = await collect(
      readSseData(
        body([': ping\r\n\r\n', `data: ${t.slice(0, 10)}`, `${t.slice(10)}\r`, '\n\r\n']),
        new AbortController().signal
      )
    );
    expect(data).toEqual([t]);
  });

  it('gives up on a stream that goes completely silent', async () => {
    await expect(
      collect(readSseData(body([': connected\n\n'], true), new AbortController().signal, 50))
    ).rejects.toThrow(/stalled/);
  });

  it('keepalive bytes count as life: a pinging stream does not stall', async () => {
    let n = 0;
    const pinging = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((r) => setTimeout(r, 20));
        if (n++ < 6) {controller.enqueue(enc.encode(': ping\n\n'));}
        else {controller.close();}
      }
    });
    // 6 x 20 ms = 120 ms total, well past the 50 ms stall budget.
    await expect(collect(readSseData(pinging, new AbortController().signal, 50))).resolves.toEqual([]);
  });
});

describe('HttpRunnerGateway.inbox', () => {
  it('yields only real tasks and reconnects after a stalled stream', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      const chunks =
        calls === 1
          ? [': connected\n\n', 'event: ping\ndata: {"message":"heartbeat"}\n\n', `data: ${task('a')}\n\n`]
          : [': connected\n\n', `data: ${task('b')}\n\n`];
      // First connection goes half-open after its task; the second is healthy.
      return new Response(body(chunks, calls === 1), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      });
    }) as typeof fetch;

    const gw = new HttpRunnerGateway({
      baseUrl: 'https://gw.test',
      token: 't',
      deviceId: 'd',
      fetchImpl,
      stallTimeoutMs: 50,
      maxBackoffMs: 10
    });
    const controller = new AbortController();
    const seen: RemoteTask[] = [];
    for await (const t of gw.inbox(controller.signal)) {
      seen.push(t);
      if (seen.length === 2) {controller.abort();}
    }
    expect(seen.map((t) => t.taskId)).toEqual(['a', 'b']);
    expect(calls).toBe(2);
  }, 10_000);
});

// ─── Acknowledged deliveries (2026-12-18) ───────────────────────────────────

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

/**
 * A gateway: the inbox streams `envelopes` (one chunk each) and then hangs
 * open; acks answer per `ack`; event posts answer per `events`.
 */
function fakeGateway(opts: {
  envelopes: object[][];
  ack?: (taskId: string, n: number) => number | 'net';
  events?: (n: number) => number | 'net';
}) {
  const calls: Call[] = [];
  let inboxOpens = 0;
  let acks = 0;
  let posts = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url, method, headers: (init?.headers ?? {}) as Record<string, string>, body });
    if (url.endsWith('/runner/inbox')) {
      const set = opts.envelopes[Math.min(inboxOpens++, opts.envelopes.length - 1)] ?? [];
      const chunks = [': connected\n\n', ...set.map((e) => `data: ${JSON.stringify(e)}\n\n`)];
      return new Response(body_(chunks, true), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    const ackMatch = /\/runner\/tasks\/([^/]+)\/ack$/.exec(url);
    if (ackMatch) {
      const status = opts.ack?.(decodeURIComponent(ackMatch[1]), ++acks) ?? 200;
      if (status === 'net') {throw new Error('ECONNRESET');}
      return new Response(JSON.stringify({ ok: status < 300 }), { status });
    }
    if (url.includes('/events')) {
      const status = opts.events?.(++posts) ?? 202;
      if (status === 'net') {throw new Error('ECONNRESET');}
      return new Response(JSON.stringify({ ok: true }), { status });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, ackCalls: () => calls.filter((c) => c.url.endsWith('/ack')), postCalls: () => calls.filter((c) => c.url.includes('/events') && c.method === 'POST') };
}
const body_ = body;

async function take(gw: HttpRunnerGateway, n: number, ms = 400): Promise<RemoteTask[]> {
  const controller = new AbortController();
  const seen: RemoteTask[] = [];
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    for await (const t of gw.inbox(controller.signal)) {
      seen.push(t);
      if (seen.length >= n) {break;}
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return seen;
}

const tagged = (id: string, deliveryId: string) => ({ protocol: 1, taskId: id, prompt: 'p', deliveryId });
const noDelay = async () => {};

describe('HttpRunnerGateway acknowledges deliveries', () => {
  it('declares ack support on the inbox and acknowledges a tagged envelope before yielding it', async () => {
    const g = fakeGateway({ envelopes: [[tagged('t1', 'd1')]] });
    const notes: string[] = [];
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay, onStatus: (m) => notes.push(m) });
    const seen = await take(gw, 1);
    expect(seen.map((t) => t.taskId)).toEqual(['t1']);
    const inbox = g.calls.find((c) => c.url.endsWith('/runner/inbox'));
    expect(inbox?.headers[RUNNER_ACK_HEADER]).toBe('1');
    const [ack] = g.ackCalls();
    expect(ack.url).toBe('https://gw.test/api/stealth/runner/tasks/t1/ack');
    expect(ack.body).toEqual({ deliveryId: 'd1' });
    expect(ack.headers['x-bandit-device-id']).toBe('dev');
    expect(ack.headers.authorization).toBe('Bearer t');
  });

  it('an envelope without a deliveryId (older gateway) is run as before, with no acknowledgement', async () => {
    const g = fakeGateway({ envelopes: [[{ protocol: 1, taskId: 'legacy', prompt: 'p' }]] });
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay });
    expect((await take(gw, 1)).map((t) => t.taskId)).toEqual(['legacy']);
    expect(g.ackCalls()).toHaveLength(0);
  });

  it('ackDeliveries: false sends no header and never acknowledges', async () => {
    const g = fakeGateway({ envelopes: [[tagged('t1', 'd1')]] });
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, ackDeliveries: false });
    expect((await take(gw, 1)).map((t) => t.taskId)).toEqual(['t1']);
    expect(g.calls.find((c) => c.url.endsWith('/runner/inbox'))?.headers[RUNNER_ACK_HEADER]).toBeUndefined();
    expect(g.ackCalls()).toHaveLength(0);
  });

  it('a 409 (the delivery was handed to another connection) is not run; later tasks still are', async () => {
    const g = fakeGateway({ envelopes: [[tagged('stale', 'd0'), tagged('fresh', 'd1')]], ack: (id) => (id === 'stale' ? 409 : 200) });
    const notes: string[] = [];
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay, onStatus: (m) => notes.push(m) });
    expect((await take(gw, 1)).map((t) => t.taskId)).toEqual(['fresh']);
    expect(notes.some((m) => m.includes('stale') && m.includes('no longer current'))).toBe(true);
  });

  it('an acknowledgement that cannot reach the gateway is retried, then the task is left for redelivery', async () => {
    const g = fakeGateway({ envelopes: [[tagged('t1', 'd1'), { protocol: 1, taskId: 'after', prompt: 'p' }]], ack: () => 'net' });
    const notes: string[] = [];
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay, ackAttempts: 3, onStatus: (m) => notes.push(m) });
    expect((await take(gw, 1)).map((t) => t.taskId)).toEqual(['after']);
    expect(g.ackCalls()).toHaveLength(3);
    expect(notes.some((m) => m.includes('could not acknowledge'))).toBe(true);
  });

  it('a 5xx on the acknowledgement is retried and then succeeds', async () => {
    const g = fakeGateway({ envelopes: [[tagged('t1', 'd1')]], ack: (_id, n) => (n === 1 ? 503 : 200) });
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay });
    expect((await take(gw, 1)).map((t) => t.taskId)).toEqual(['t1']);
    expect(g.ackCalls()).toHaveLength(2);
  });

  it('a task delivered again (our ack was lost) is acknowledged again but runs once', async () => {
    const g = fakeGateway({ envelopes: [[tagged('t1', 'd1'), tagged('t1', 'd2'), tagged('t2', 'd3')]] });
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay });
    expect((await take(gw, 2)).map((t) => `${t.taskId}:${t.deliveryId}`)).toEqual(['t1:d1', 't2:d3']);
    expect(g.ackCalls().map((c) => c.body?.deliveryId)).toEqual(['d1', 'd2', 'd3']);
  });

  it('acknowledges as envelopes arrive, not when the consumer gets to them', async () => {
    const g = fakeGateway({ envelopes: [[tagged('t1', 'd1'), tagged('t2', 'd2'), tagged('t3', 'd3')]] });
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay });
    const controller = new AbortController();
    const seen: string[] = [];
    for await (const t of gw.inbox(controller.signal)) {
      seen.push(t.taskId);
      // A slow consumer: by the time it looks up, every delivery is acknowledged.
      await new Promise((r) => setTimeout(r, 30));
      expect(g.ackCalls().map((c) => c.body?.deliveryId)).toEqual(['d1', 'd2', 'd3']);
      if (seen.length === 3) {controller.abort();}
    }
    expect(seen).toEqual(['t1', 't2', 't3']);
  });
});

describe('HttpRunnerGateway.publish goes through the outbox', () => {
  it('retries a 503 with the same clientEventId and keeps order; a 400 is dropped and rejects', async () => {
    const g = fakeGateway({ envelopes: [[]], events: (n) => (n === 1 ? 503 : n === 3 ? 400 : 202) });
    const gw = new HttpRunnerGateway({ baseUrl: 'https://gw.test', token: 't', deviceId: 'dev', fetchImpl: g.fetchImpl, delay: noDelay });
    await gw.publish('task-1', { type: 'turn.started', taskId: 'task-1', protocol: 1, runnerVersion: 'x', mode: 'plan' } as unknown as Parameters<typeof gw.publish>[1]);
    await expect(gw.publish('task-1', { type: 'tool.call', taskId: 'task-1', tool: 'x', params: {} } as unknown as Parameters<typeof gw.publish>[1])).rejects.toThrow(/dropped/);
    await gw.publish('task-1', { type: 'assistant.delta', taskId: 'task-1', text: 'hi' } as unknown as Parameters<typeof gw.publish>[1]);
    const posts = g.postCalls();
    expect(posts.map((p) => p.body?.type)).toEqual(['turn.started', 'turn.started', 'tool.call', 'assistant.delta']);
    expect(posts[0].body?.clientEventId).toBe(posts[1].body?.clientEventId);
    expect(posts.every((p) => p.url === 'https://gw.test/api/stealth/tasks/task-1/events')).toBe(true);
    await gw.flush();
  });
});
