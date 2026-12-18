/**
 * MirrorOutbox: the queue every runner-to-gateway post goes through. Ordered,
 * bounded, retried with the same clientEventId, dropped on a non-retriable
 * status or after the attempt budget; flush and dispose settle everything.
 */
import { describe, it, expect } from 'vitest';
import { MirrorOutbox } from '../src/runner/outbox';

type Sent = Record<string, unknown>;

/** A send that answers from a script of statuses (or throws on 'net'); records every attempt in order. */
function script(statuses: Array<number | 'net'>) {
  const sent: Sent[] = [];
  const waits: number[] = [];
  let i = 0;
  const send = async (event: Sent) => {
    sent.push(event);
    const s = statuses[Math.min(i++, statuses.length - 1)];
    if (s === 'net') {throw new Error('ECONNRESET');}
    return { status: s };
  };
  const delay = async (ms: number) => {
    waits.push(ms);
  };
  let n = 0;
  const newId = () => `id-${++n}`;
  return { send, delay, waits, sent, newId };
}

describe('MirrorOutbox', () => {
  it('sends in order and tags each event with a clientEventId once', async () => {
    const s = script([202]);
    const box = new MirrorOutbox({ send: s.send, delay: s.delay, newId: s.newId });
    const outcomes = await Promise.all([
      box.enqueue({ type: 'user.message', text: 'a' }),
      box.enqueue({ type: 'tool.call', tool: 'x' }),
      box.enqueue({ type: 'assistant.delta', text: 'b', clientEventId: 'mine' })
    ]);
    expect(outcomes).toEqual(['sent', 'sent', 'sent']);
    expect(s.sent.map((e) => e.type)).toEqual(['user.message', 'tool.call', 'assistant.delta']);
    expect(s.sent.map((e) => e.clientEventId)).toEqual(['id-1', 'id-2', 'mine']);
    expect(box.size).toBe(0);
  });

  it('retries a network error and a 5xx with backoff, keeping the id, then carries on in order', async () => {
    const s = script(['net', 503, 202, 202]);
    const box = new MirrorOutbox({ send: s.send, delay: s.delay, newId: s.newId, initialBackoffMs: 1000, maxBackoffMs: 30_000 });
    const first = box.enqueue({ type: 'a' });
    const second = box.enqueue({ type: 'b' });
    expect(await first).toBe('sent');
    expect(await second).toBe('sent');
    expect(s.sent.map((e) => `${e.type}:${e.clientEventId}`)).toEqual(['a:id-1', 'a:id-1', 'a:id-1', 'b:id-2']);
    expect(s.waits).toEqual([1000, 2000]);
  });

  it('a 4xx other than 408/429 drops the event and the next one goes out', async () => {
    const s = script([400, 202]);
    const notes: string[] = [];
    const box = new MirrorOutbox({ send: s.send, delay: s.delay, newId: s.newId, onStatus: (m) => notes.push(m) });
    expect(await box.enqueue({ type: 'bad' })).toBe('dropped');
    expect(await box.enqueue({ type: 'good' })).toBe('sent');
    expect(notes.some((m) => m.includes('bad') && m.includes('HTTP 400'))).toBe(true);
  });

  it('429 and 408 are retried', async () => {
    const s = script([429, 408, 202]);
    const box = new MirrorOutbox({ send: s.send, delay: s.delay, newId: s.newId });
    expect(await box.enqueue({ type: 'a' })).toBe('sent');
    expect(s.sent).toHaveLength(3);
  });

  it('gives up on one event after the attempt budget', async () => {
    const s = script(['net']);
    const notes: string[] = [];
    const box = new MirrorOutbox({ send: s.send, delay: s.delay, newId: s.newId, maxAttempts: 4, onStatus: (m) => notes.push(m) });
    expect(await box.enqueue({ type: 'a' })).toBe('dropped');
    expect(s.sent).toHaveLength(4);
    expect(notes.at(-1)).toMatch(/dropped: ECONNRESET after 4 attempts/);
  });

  it('is bounded: beyond maxQueued the oldest WAITING event is dropped, never the one in flight', async () => {
    let release: (() => void) | null = null;
    const sent: Sent[] = [];
    const send = (event: Sent) =>
      new Promise<{ status: number }>((resolve) => {
        sent.push(event);
        if (sent.length === 1) {release = () => resolve({ status: 202 });}
        else {resolve({ status: 202 });}
      });
    const notes: string[] = [];
    const box = new MirrorOutbox({ send, maxQueued: 2, onStatus: (m) => notes.push(m) });
    const p1 = box.enqueue({ type: 'one' }); // in flight
    const p2 = box.enqueue({ type: 'two' }); // waiting
    const p3 = box.enqueue({ type: 'three' }); // waiting → queue is 3, drop 'two'
    expect(await p2).toBe('dropped');
    expect(notes[0]).toMatch(/queue full \(2\): dropped two/);
    release?.();
    expect(await p1).toBe('sent');
    expect(await p3).toBe('sent');
    expect(sent.map((e) => e.type)).toEqual(['one', 'three']);
  });

  it('flush resolves once everything settled; dispose drops what is waiting and refuses new events', async () => {
    const s = script([202]);
    const box = new MirrorOutbox({ send: s.send, delay: s.delay, newId: s.newId });
    await box.flush(); // nothing queued: immediate
    const a = box.enqueue({ type: 'a' });
    await box.flush();
    expect(await a).toBe('sent');

    let release: (() => void) | null = null;
    const slow = new MirrorOutbox({
      send: () => new Promise((resolve) => (release = () => resolve({ status: 202 })))
    });
    const inFlight = slow.enqueue({ type: 'x' });
    const waiting = slow.enqueue({ type: 'y' });
    slow.dispose();
    expect(await waiting).toBe('dropped');
    expect(await slow.enqueue({ type: 'z' })).toBe('dropped');
    release?.();
    expect(await inFlight).toBe('sent');
    await slow.flush();
  });
});
