/**
 * HTTP implementation of the RunnerGateway seam.
 *
 * Inbox: a long-lived SSE stream (`GET {base}/api/stealth/runner/inbox`) — the
 * device reaches OUT to the gateway (so no inbound port / NAT hole is needed),
 * and tasks assigned to it arrive as `data:` lines. Reconnects with backoff on
 * a dropped stream; the async iterator only returns when `signal` aborts.
 *
 * Publish: `POST {base}/api/stealth/tasks/{taskId}/events` — one event per call,
 * through a MirrorOutbox (ordered, bounded, retried, tagged with a
 * `clientEventId` the gateway deduplicates on).
 *
 * Both carry the Bandit cloud JWT as a bearer token and a stable device id, so
 * the gateway can authorize the device and scope tasks to its owner. This file
 * is the WIRE CONTRACT the gateway side must implement. The SSE reader and the
 * stall watchdog are covered in test/httpGateway.test.ts with a fake fetch.
 *
 * Proxies: the gateway sits behind ingress-nginx and Cloudflare, which drops a
 * connection after 100 s with no bytes. The gateway writes `: ping` comments
 * every few seconds, so the reader ignores comments and non-`data` fields
 * (`event: ping` included) and treats ANY bytes as proof of life. A stream
 * that goes silent for `stallTimeoutMs` is a half-open connection (a dropped
 * tunnel, a sleeping laptop) — it is torn down and reconnected rather than
 * waited on forever.
 *
 * Acknowledged deliveries (2026-12-18): the gateway cannot tell a half-open
 * stream from a live one, so a task it wrote into a dead stream was lost. The
 * inbox request carries `x-bandit-runner-ack: 1`; a gateway that understands
 * it tags each envelope with a `deliveryId`, which is acknowledged
 * (`POST runner/tasks/{taskId}/ack`) as soon as the envelope is READ — before
 * the consumer gets to it, so a long task does not hold up the next one's
 * acknowledgement. A delivery the gateway has since handed elsewhere (409) is
 * not run here; a task delivered twice runs once. An older gateway sends no
 * `deliveryId` and nothing changes for it.
 */
import type { RemoteTask, RunnerEvent, RunnerGateway } from './contract';
import { MirrorOutbox } from './outbox';

export interface HttpGatewayOptions {
  /** Gateway base URL, e.g. https://gateway.burtson.ai (no trailing slash). */
  baseUrl: string;
  /** Bandit cloud JWT / API key for the signed-in account. */
  token: string;
  /** Stable id for this device (so the gateway can target it + show presence). */
  deviceId: string;
  /** Human label shown in the web device picker (hostname by default). */
  deviceLabel?: string;
  /** Injectable for tests / non-global-fetch runtimes. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Reconnect backoff ceiling (ms). */
  maxBackoffMs?: number;
  /**
   * Reconnect when the inbox stream delivers no bytes at all for this long
   * (ms). The gateway pings every few seconds, so silence means the
   * connection is dead even if the socket has not noticed. Default 60 s.
   */
  stallTimeoutMs?: number;
  /**
   * Declare and perform delivery acknowledgements (default true). Off, the
   * inbox behaves as before 2026-12-18: no header, envelopes run as they
   * arrive, nothing is acknowledged.
   */
  ackDeliveries?: boolean;
  /** Attempts for one acknowledgement before the task is left to the gateway to redeliver. Default 3. */
  ackAttempts?: number;
  /** Most published events kept waiting (MirrorOutbox). Default 500. */
  maxQueued?: number;
  /** Wait between retries (acknowledgements, publishes); injectable for tests. */
  delay?: (ms: number) => Promise<void>;
  /** Runner plumbing notes (not task events). */
  onStatus?: (message: string) => void;
}

const DEFAULT_INBOX_STALL_MS = 60_000;
/** Task ids remembered to run a redelivered task once. */
const RECENT_TASKS = 256;

export const RUNNER_ACK_HEADER = 'x-bandit-runner-ack';

/** A push queue the inbox generator reads from while the pump fills it. */
class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: Array<(r: IteratorResult<T>) => void> = [];
  private closed = false;
  push(item: T): void {
    const waiter = this.waiters.shift();
    if (waiter) {waiter({ value: item, done: false });}
    else {this.items.push(item);}
  }
  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {waiter({ value: undefined as never, done: true });}
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.items.length) {return Promise.resolve({ value: this.items.shift() as T, done: false });}
        if (this.closed) {return Promise.resolve({ value: undefined as never, done: true });}
        return new Promise((resolve) => this.waiters.push(resolve));
      }
    };
  }
}

export class HttpRunnerGateway implements RunnerGateway {
  private readonly fetchImpl: typeof fetch;
  private readonly outbox: MirrorOutbox;
  private readonly recent: string[] = [];

  constructor(private readonly opts: HttpGatewayOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.outbox = new MirrorOutbox({
      send: async (event) => {
        const url = `${this.opts.baseUrl}/api/stealth/tasks/${encodeURIComponent(String(event.taskId ?? ''))}/events`;
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: this.headers({ 'content-type': 'application/json' }),
          body: JSON.stringify(event)
        });
        return { status: res.status };
      },
      maxQueued: opts.maxQueued,
      delay: opts.delay,
      onStatus: opts.onStatus
    });
  }

  private get acks(): boolean {
    return this.opts.ackDeliveries !== false;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      authorization: `Bearer ${this.opts.token}`,
      'x-bandit-device-id': this.opts.deviceId,
      'x-bandit-device-label': this.opts.deviceLabel ?? this.opts.deviceId,
      ...extra
    };
  }

  async *inbox(signal: AbortSignal): AsyncIterable<RemoteTask> {
    // The pump reads and acknowledges envelopes as they arrive, whatever the
    // consumer is doing; the generator hands them over in order.
    const own = new AbortController();
    const abort = () => own.abort();
    if (signal.aborted) {abort();}
    else {signal.addEventListener('abort', abort, { once: true });}
    const queue = new AsyncQueue<RemoteTask>();
    const pump = this.pump(own.signal, queue)
      .catch(() => undefined)
      .finally(() => queue.close());
    try {
      for await (const task of queue) {
        if (own.signal.aborted) {break;}
        yield task;
      }
    } finally {
      // A consumer that stops reading stops the stream too.
      abort();
      signal.removeEventListener('abort', abort);
      await pump;
    }
  }

  private async pump(signal: AbortSignal, queue: AsyncQueue<RemoteTask>): Promise<void> {
    const url = `${this.opts.baseUrl}/api/stealth/runner/inbox`;
    const ceil = this.opts.maxBackoffMs ?? 30_000;
    let backoff = 1_000;
    while (!signal.aborted) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: this.headers({ accept: 'text/event-stream', ...(this.acks ? { [RUNNER_ACK_HEADER]: '1' } : {}) }),
          signal
        });
        if (!res.ok || !res.body) {
          throw new Error(`inbox ${res.status} ${res.statusText}`);
        }
        backoff = 1_000; // healthy connection resets the backoff
        const stallMs = this.opts.stallTimeoutMs ?? DEFAULT_INBOX_STALL_MS;
        for await (const data of readSseData(res.body, signal, stallMs)) {
          const task = parseTask(data);
          if (task && (await this.accept(task))) {queue.push(task);}
        }
        // Stream ended cleanly (server closed) — reconnect after a short pause.
      } catch (err) {
        if (signal.aborted) {return;}
        // Surface nothing to the model — this is runner plumbing. Backoff+retry.
        void err;
      }
      if (signal.aborted) {return;}
      await delay(backoff, signal);
      backoff = Math.min(ceil, backoff * 2);
    }
  }

  /** Acknowledge a tagged delivery and run a task once: true when it is ours to run. */
  private async accept(task: RemoteTask): Promise<boolean> {
    const again = this.recent.includes(task.taskId);
    if (task.deliveryId && this.acks) {
      // Acknowledged even when already received: the gateway redelivered
      // because our earlier acknowledgement did not reach it.
      if (!(await this.acknowledge(task.taskId, task.deliveryId))) {return false;}
    }
    if (again) {
      this.opts.onStatus?.(`task ${task.taskId} was delivered again; it is already here and runs once`);
      return false;
    }
    this.recent.push(task.taskId);
    if (this.recent.length > RECENT_TASKS) {this.recent.shift();}
    return true;
  }

  private async acknowledge(taskId: string, deliveryId: string): Promise<boolean> {
    const url = `${this.opts.baseUrl}/api/stealth/runner/tasks/${encodeURIComponent(taskId)}/ack`;
    const attempts = Math.max(1, this.opts.ackAttempts ?? 3);
    let wait = 500;
    let detail = '';
    for (let i = 1; i <= attempts; i++) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: this.headers({ 'content-type': 'application/json' }),
          body: JSON.stringify({ deliveryId })
        });
        if (res.ok) {return true;}
        if (res.status === 409) {
          this.opts.onStatus?.(`task ${taskId}: this delivery is no longer current (handed to another connection); not running it here`);
          return false;
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          this.opts.onStatus?.(`task ${taskId}: acknowledgement refused (HTTP ${res.status}); not running it`);
          return false;
        }
        detail = `HTTP ${res.status}`;
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      if (i < attempts) {
        await (this.opts.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(wait);
        wait *= 2;
      }
    }
    this.opts.onStatus?.(`task ${taskId}: could not acknowledge the delivery (${detail}); leaving it for the gateway to send again`);
    return false;
  }

  /** Resolves once the event was accepted; rejects when it was dropped (queue full, non-retriable status, too many failures). */
  async publish(taskId: string, event: RunnerEvent): Promise<void> {
    const outcome = await this.outbox.enqueue({ ...(event as unknown as Record<string, unknown>), taskId });
    if (outcome === 'dropped') {
      throw new Error(`publish ${event.type} dropped`);
    }
  }

  /** Resolves when every queued event has been posted or dropped. */
  flush(): Promise<void> {
    return this.outbox.flush();
  }

  /** Drop whatever is still queued. */
  dispose(): void {
    this.outbox.dispose();
  }
}

function parseTask(data: string): RemoteTask | null {
  try {
    const obj = JSON.parse(data) as RemoteTask;
    if (obj && typeof obj.taskId === 'string' && typeof obj.prompt === 'string') {return obj;}
  } catch {
    /* keep-alive comment or malformed line — ignore */
  }
  return null;
}

/**
 * Minimal SSE reader over a fetch ReadableStream: yields the `data:` payload of
 * each event (concatenating multi-line data blocks), ignoring comments and
 * other fields. Enough for the inbox, which only sends `data:` task JSON +
 * keep-alive comments. CRLF line endings are normalised. When no bytes arrive
 * for `stallMs` the read is cancelled and an error thrown, so the caller
 * reconnects.
 */
export async function* readSseData(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  stallMs = DEFAULT_INBOX_STALL_MS
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await readWithStall(reader, stallMs, signal);
      if (done) {break;}
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let sep: number;
      // Events are separated by a blank line.
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const dataLines = rawEvent
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''));
        if (dataLines.length) {yield dataLines.join('\n');}
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
}

/** `reader.read()` that rejects when nothing — not even a keepalive — arrives in
 *  `stallMs`, or when `signal` aborts (a stopped runner must not wait out the stall). */
function readWithStall<T>(
  reader: ReadableStreamDefaultReader<T>,
  stallMs: number,
  signal?: AbortSignal
): Promise<ReadableStreamReadResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const races: Array<Promise<ReadableStreamReadResult<T>>> = [reader.read()];
  if (stallMs > 0 && Number.isFinite(stallMs)) {
    races.push(
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Reject BEFORE cancelling: cancel settles the pending read as
          // `done`, which would otherwise win the race and look like a clean end.
          reject(new Error(`inbox stream stalled: no bytes for ${stallMs}ms`));
          reader.cancel().catch(() => { /* already closed */ });
        }, stallMs);
      })
    );
  }
  if (signal) {
    races.push(
      new Promise<never>((_, reject) => {
        onAbort = () => {
          reject(new Error('inbox stream aborted'));
          reader.cancel().catch(() => { /* already closed */ });
        };
        if (signal.aborted) {onAbort();}
        else {signal.addEventListener('abort', onAbort, { once: true });}
      })
    );
  }
  return Promise.race(races).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) {signal.removeEventListener('abort', onAbort);}
  });
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}
