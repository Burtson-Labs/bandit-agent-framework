/**
 * The events a runner posts back to the gateway (task events, live-session
 * mirrors) go through this queue: ordered, bounded, retried, deduplicated.
 *
 * Before (2026-12-17 remote-sessions pass): every mirror post was one fetch,
 * fire-and-forget; during a network cut (a laptop asleep, a tunnel reset) the
 * posts of that window were simply lost, and the ones that did go out could
 * overtake each other.
 *
 * - Ordered: one event in flight at a time, the next leaves after it.
 * - Bounded: at most `maxQueued` events wait (default 500); beyond that the
 *   oldest waiting event is dropped and reported through `onStatus`. One
 *   event is retried at most `maxAttempts` times (default 6, about a minute
 *   at the backoff cap) and then dropped, so an outage never stalls a turn
 *   for good.
 * - Retried: a network error, 408, 425, 429 or 5xx waits (1 s doubling to
 *   30 s) and sends the same event again; any other 4xx drops it (the
 *   session watcher handles an expired sign-in).
 * - Deduplicated: every event carries a `clientEventId`, kept across retries,
 *   so a post the gateway accepted but whose response was lost is stored
 *   once (GatewayApi ignores an id it already has for the task).
 */

export type OutboxOutcome = 'sent' | 'dropped';

export interface MirrorOutboxOptions {
  /** Post one event. Resolves with the HTTP status; rejects on a network error. */
  send: (event: Record<string, unknown>) => Promise<{ status: number }>;
  /** Most events kept waiting; the oldest waiting one is dropped beyond it. Default 500. */
  maxQueued?: number;
  /** Attempts for one event before it is dropped. Default 6. */
  maxAttempts?: number;
  /** First retry wait (ms). Default 1000. */
  initialBackoffMs?: number;
  /** Retry wait ceiling (ms). Default 30000. */
  maxBackoffMs?: number;
  /** Wait between attempts; injectable for tests. */
  delay?: (ms: number) => Promise<void>;
  /** The `clientEventId` for an event that has none; injectable for tests. */
  newId?: () => string;
  /** Runner plumbing notes (drops, retries). */
  onStatus?: (message: string) => void;
}

interface Entry {
  event: Record<string, unknown>;
  attempts: number;
  resolve: (outcome: OutboxOutcome) => void;
}

const RETRIABLE = new Set([408, 425, 429]);

function defaultId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MirrorOutbox {
  private readonly queue: Entry[] = [];
  private running: Promise<void> | null = null;
  private sending = false;
  private disposed = false;
  private idle: Array<() => void> = [];

  constructor(private readonly opts: MirrorOutboxOptions) {}

  /** Events waiting or in flight. */
  get size(): number {
    return this.queue.length;
  }

  /**
   * Queue an event. Resolves `sent` once the gateway accepted it, `dropped`
   * when it was given up (queue full, too many failures, a non-retriable
   * status, or the outbox disposed). Never rejects.
   */
  enqueue(event: Record<string, unknown>): Promise<OutboxOutcome> {
    if (this.disposed) {return Promise.resolve('dropped');}
    const tagged =
      typeof event.clientEventId === 'string' && event.clientEventId
        ? event
        : { ...event, clientEventId: (this.opts.newId ?? defaultId)() };
    return new Promise<OutboxOutcome>((resolve) => {
      this.queue.push({ event: tagged, attempts: 0, resolve });
      const max = Math.max(1, this.opts.maxQueued ?? 500);
      while (this.queue.length > max) {
        // The head may be in flight; the oldest WAITING event goes.
        const at = this.sending && this.queue.length > 1 ? 1 : 0;
        const [dropped] = this.queue.splice(at, 1);
        dropped?.resolve('dropped');
        this.opts.onStatus?.(`mirror queue full (${max}): dropped ${String(dropped?.event.type ?? 'an event')}`);
      }
      this.kick();
    });
  }

  /** Resolves when nothing is waiting or in flight (or the outbox is disposed). */
  flush(): Promise<void> {
    if (!this.running && this.queue.length === 0) {return Promise.resolve();}
    return new Promise((resolve) => this.idle.push(resolve));
  }

  /** Drop everything still waiting (the event in flight settles on its own); later enqueues are dropped too. */
  dispose(): void {
    this.disposed = true;
    for (const entry of this.queue.splice(this.sending && this.queue.length > 0 ? 1 : 0)) {entry.resolve('dropped');}
    if (!this.running) {this.wake();}
  }

  private kick(): void {
    if (this.running) {return;}
    this.running = this.run().finally(() => {
      this.running = null;
      // An event queued while the loop was winding down (its last entry
      // resolved before this callback ran) restarts it; otherwise idle.
      if (this.queue.length && !this.disposed) {this.kick();}
      else {this.wake();}
    });
  }

  private wake(): void {
    const waiting = this.idle;
    this.idle = [];
    for (const resolve of waiting) {resolve();}
  }

  private async run(): Promise<void> {
    const initial = this.opts.initialBackoffMs ?? 1_000;
    const cap = this.opts.maxBackoffMs ?? 30_000;
    const maxAttempts = Math.max(1, this.opts.maxAttempts ?? 6);
    let backoff = initial;
    while (this.queue.length && !this.disposed) {
      const head = this.queue[0];
      const type = String(head.event.type ?? 'event');
      let outcome: 'sent' | 'retry' | 'drop';
      let detail = '';
      this.sending = true;
      try {
        const res = await this.opts.send(head.event);
        if (res.status >= 200 && res.status < 300) {outcome = 'sent';}
        else if (res.status >= 500 || RETRIABLE.has(res.status)) {
          outcome = 'retry';
          detail = `HTTP ${res.status}`;
        } else {
          outcome = 'drop';
          detail = `HTTP ${res.status}`;
        }
      } catch (err) {
        outcome = 'retry';
        detail = err instanceof Error ? err.message : String(err);
      } finally {
        this.sending = false;
      }
      head.attempts++;
      if (outcome === 'retry' && head.attempts >= maxAttempts) {
        outcome = 'drop';
        detail = `${detail} after ${head.attempts} attempts`;
      }
      if (outcome === 'sent' || outcome === 'drop') {
        if (this.queue[0] === head) {this.queue.shift();}
        head.resolve(outcome === 'sent' ? 'sent' : 'dropped');
        if (outcome === 'sent') {backoff = initial;}
        else {this.opts.onStatus?.(`mirror ${type} dropped: ${detail}`);}
        continue;
      }
      this.opts.onStatus?.(`mirror ${type} failed (${detail}); retrying in ${Math.round(backoff / 1000)} s`);
      await (this.opts.delay ?? defaultDelay)(backoff);
      backoff = Math.min(cap, backoff * 2);
    }
  }
}
