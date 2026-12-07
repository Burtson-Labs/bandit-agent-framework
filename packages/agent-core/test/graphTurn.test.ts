/**
 * Graph turn + policy + run view — the apps half of the graph runtime.
 * Properties: policy means the same thing everywhere (watch reports, enforce
 * blocks/caps and can only tighten); runGraphTurn plans, governs, announces
 * the plan and per-node results, and resumes a record; the reducer folds the
 * exact event stream a host receives into what a UI draws.
 */
import { describe, it, expect } from 'vitest';
import {
  normalizeGraphPolicy,
  resolveGraphLimits,
  graphPolicyViolations,
  runGraphTurn,
  parseGraphRunRecord,
  reduceGraphEvent,
  emptyGraphRunView,
  graphRunViewFromEvents,
  markGraphRunInterrupted,
  canResumeGraphRun,
  graphNodeDepths,
  graphRunCounts,
  type GraphTurnHost,
} from '../src/graph';
import { ToolRegistry } from '../src/tools/tool-registry';
import type { ChatFn, ToolExecutionContext } from '../src/tools/tool-types';

const PLAN = {
  kind: 'graph',
  reason: 'two scans then a synthesis',
  nodes: [
    { id: 'scan-a', prompt: 'Survey area A of the codebase.', readOnly: true },
    { id: 'scan-b', prompt: 'Survey area B of the codebase.', readOnly: true },
    { id: 'synth', prompt: 'Combine the surveys into a report.', dependsOn: ['scan-a', 'scan-b'] },
  ],
};

/** Planner call returns `plannerText`; node calls answer with their prompt's first line. */
function fakeHost(plannerText: string, opts: { failNode?: string; publish?: boolean } = {}): GraphTurnHost & { calls: string[] } {
  const calls: string[] = [];
  const chat: ChatFn = async function* (messages) {
    const last = messages[messages.length - 1];
    const content = typeof last.content === 'string' ? last.content : '';
    calls.push(content.split('\n')[0]);
    if (content.startsWith('You are a planning classifier')) {
      yield plannerText;
      return;
    }
    if (opts.failNode && content.includes(opts.failNode)) {
      throw new Error('provider unavailable');
    }
    yield `done: ${content.split('\n')[0]}`;
  };
  return {
    calls,
    registry: new ToolRegistry(),
    ctx: { cwd: '/tmp' } as unknown as ToolExecutionContext,
    chatFactory: () => chat,
    readOnlyTools: ['read_file', 'search_code'],
    publishTools: opts.publish ? ['publish_artifact'] : [],
    sinkPublishInstruction: '\nPUBLISH IT',
    loopOptions: { maxIterations: 2 },
  };
}

describe('graph policy', () => {
  it('normalizes untrusted input: drops junk, clamps numbers', () => {
    expect(normalizeGraphPolicy(null)).toBeUndefined();
    expect(normalizeGraphPolicy({ foo: 1 })).toBeUndefined();
    expect(normalizeGraphPolicy({ enabled: false, maxNodes: 99, maxConcurrency: 0, mode: 'enforce', readOnlyOnly: 'yes' })).toEqual({
      enabled: false,
      maxNodes: 12,
      maxConcurrency: 1,
      mode: 'enforce',
    });
  });

  it('watch mode keeps host defaults; enforce tightens but never loosens', () => {
    expect(resolveGraphLimits({ enabled: false, maxNodes: 3, mode: 'watch' })).toMatchObject({ allowed: true, maxNodes: 6, mode: 'watch', governed: true });
    expect(resolveGraphLimits({ enabled: false, mode: 'enforce' }).allowed).toBe(false);
    expect(resolveGraphLimits({ maxNodes: 3, maxConcurrency: 1, readOnlyOnly: true, mode: 'enforce' })).toMatchObject({
      allowed: true,
      maxNodes: 3,
      maxConcurrency: 1,
      readOnlyOnly: true,
    });
    expect(resolveGraphLimits({ maxNodes: 12, maxConcurrency: 8, mode: 'enforce' })).toMatchObject({ maxNodes: 6, maxConcurrency: 2 });
    expect(resolveGraphLimits(undefined)).toMatchObject({ allowed: true, governed: false });
    // Absent mode = enforce, matching the desktop section.
    expect(resolveGraphLimits({ enabled: false }).allowed).toBe(false);
  });

  it('names every rule a run breaks', () => {
    const v = graphPolicyViolations(
      { enabled: false, maxNodes: 2, maxConcurrency: 1, readOnlyOnly: true },
      { nodes: 3, maxConcurrency: 2, writeNodes: ['synth'] }
    );
    expect(v.map((x) => x.rule)).toEqual(['disabled', 'max-nodes', 'max-concurrency', 'read-only']);
    expect(graphPolicyViolations(undefined, { nodes: 99, maxConcurrency: 9 })).toEqual([]);
  });
});

describe('runGraphTurn', () => {
  it('plans, announces the plan, runs, reports node results, and answers from the sink', async () => {
    const host = fakeHost(JSON.stringify(PLAN));
    const events: Array<[string, any]> = [];
    const records: unknown[] = [];
    const r = await runGraphTurn({ task: 'survey A and B', host, emitEvent: (t, p) => events.push([t, p]), onRecord: (rec) => records.push(rec) });
    expect(r.outcome).toBe('ran');
    expect(r.result?.status).toBe('completed');
    expect(r.answer).toContain('Combine the surveys');
    const types = events.map(([t]) => t);
    expect(types[0]).toBe('graph:planning');
    expect(types).toContain('graph:plan');
    expect(types.filter((t) => t === 'graph:node_result')).toHaveLength(3);
    expect(types[types.length - 1]).toBe('graph:done');
    expect(new Set(events.map(([, p]) => p.runId)).size).toBe(1);
    const plan = events.find(([t]) => t === 'graph:plan')![1];
    expect(plan.nodes.map((n: any) => n.id)).toEqual(['scan-a', 'scan-b', 'synth']);
    expect(plan.nodes.every((n: any) => n.readOnly)).toBe(true);
    expect(plan.nodes[2].dependsOn).toEqual(['scan-a', 'scan-b']);
    expect(records.length).toBeGreaterThan(0);
    expect(parseGraphRunRecord(JSON.stringify(r.record)).ok).toBe(true);
  });

  it('not-graph and rejected proposals fall back without running anything', async () => {
    const loop = await runGraphTurn({ task: 'x', host: fakeHost('{"kind":"loop","reason":"one task"}') });
    expect(loop.outcome).toBe('not-graph');
    const bad = await runGraphTurn({ task: 'x', host: fakeHost('nonsense') });
    expect(bad.outcome).toBe('rejected');
  });

  it('enforce: disabled never plans; watch: disabled is reported and the run goes ahead', async () => {
    const host = fakeHost(JSON.stringify(PLAN));
    const events: string[] = [];
    const off = await runGraphTurn({ task: 'x', host, policy: { enabled: false, mode: 'enforce' }, emitEvent: (t) => events.push(t) });
    expect(off.outcome).toBe('disabled');
    expect(host.calls).toHaveLength(0);
    expect(events).toEqual(['graph:policy']);

    const watched = await runGraphTurn({ task: 'x', host: fakeHost(JSON.stringify(PLAN)), policy: { enabled: false, maxNodes: 2, mode: 'watch' } });
    expect(watched.outcome).toBe('ran');
    expect(watched.violations.map((v) => v.rule)).toEqual(['disabled', 'max-nodes']);
  });

  it('enforce: node cap rejects a bigger plan; concurrency is clamped', async () => {
    const capped = await runGraphTurn({ task: 'x', host: fakeHost(JSON.stringify(PLAN)), policy: { maxNodes: 2, mode: 'enforce' } });
    expect(capped.outcome).toBe('rejected');
    expect(capped.reason).toContain('too many nodes');
    const events: Array<[string, any]> = [];
    const serial = await runGraphTurn({
      task: 'x',
      host: fakeHost(JSON.stringify(PLAN)),
      policy: { maxConcurrency: 1, mode: 'enforce' },
      emitEvent: (t, p) => events.push([t, p]),
    });
    expect(serial.outcome).toBe('ran');
    expect(events.find(([t]) => t === 'graph:start')![1].maxConcurrency).toBe(1);
  });

  it('the sink answers the user request itself, not only the planner paraphrase', async () => {
    const task = 'compare A and B, then end with RESULT: a=<n> b=<n>';
    const r = await runGraphTurn({ task, host: fakeHost(JSON.stringify(PLAN)) });
    expect(r.record?.nodePrompts.synth).toContain("## The user's request");
    expect(r.record?.nodePrompts.synth).toContain('RESULT: a=<n> b=<n>');
    for (const [id, prompt] of Object.entries(r.record?.nodePrompts ?? {})) {
      if (id !== 'synth') expect(prompt).not.toContain("## The user's request");
    }
  });

  it('read-only-only: the sink loses publish (enforce) or the run is flagged (watch)', async () => {
    const task = 'research X and publish a report page';
    const enforced = await runGraphTurn({ task, host: fakeHost(JSON.stringify(PLAN), { publish: true }), policy: { readOnlyOnly: true, mode: 'enforce' } });
    expect(enforced.record?.spec.nodes.find((n) => n.id === 'synth')?.envelope?.allowTools).not.toContain('publish_artifact');
    expect(enforced.record?.nodePrompts.synth).not.toContain('PUBLISH IT');
    expect(enforced.violations.map((v) => v.rule)).toContain('read-only');

    const watched = await runGraphTurn({ task, host: fakeHost(JSON.stringify(PLAN), { publish: true }), policy: { readOnlyOnly: true, mode: 'watch' } });
    expect(watched.record?.spec.nodes.find((n) => n.id === 'synth')?.envelope?.allowTools).toContain('publish_artifact');
    expect(watched.record?.nodePrompts.synth).toContain('PUBLISH IT');
    expect(watched.violations.map((v) => v.rule)).toEqual(['read-only']);
  });

  it('host envelopeFor can leave a node write-capable; read-only-only (enforce) narrows it back', async () => {
    const writeHost = { ...fakeHost(JSON.stringify(PLAN)), envelopeFor: (n: { readOnly?: boolean }) => (n.readOnly ? { allowTools: ['read_file'] } : undefined) };
    const events: Array<[string, any]> = [];
    const open = await runGraphTurn({ task: 'x', host: writeHost, emitEvent: (t, p) => events.push([t, p]) });
    expect(open.record?.spec.nodes.find((n) => n.id === 'synth')?.envelope).toBeUndefined();
    expect(events.find(([t]) => t === 'graph:plan')![1].nodes[2].readOnly).toBe(false);
    const narrowed = await runGraphTurn({ task: 'x', host: { ...writeHost }, policy: { readOnlyOnly: true, mode: 'enforce' } });
    expect(narrowed.record?.spec.nodes.find((n) => n.id === 'synth')?.envelope?.allowTools).toEqual(['read_file', 'search_code']);
    expect(narrowed.violations).toMatchObject([{ rule: 'read-only', nodes: ['synth'] }]);
  });

  it('a failed node skips its dependents; resuming the record re-runs only the unfinished slice', async () => {
    const first = await runGraphTurn({ task: 'x', host: fakeHost(JSON.stringify(PLAN), { failNode: 'Survey area B' }) });
    expect(first.result?.status).toBe('failed');
    expect(first.result?.nodes['scan-b'].state).toBe('failed');
    expect(first.result?.nodes.synth.state).toBe('skipped');

    const host = fakeHost('unused');
    const events: string[] = [];
    const resumed = await runGraphTurn({ task: 'x', host, resume: first.record, emitEvent: (t) => events.push(t) });
    expect(resumed.outcome).toBe('ran');
    expect(resumed.runId).toBe(first.runId);
    expect(resumed.result?.status).toBe('completed');
    expect(events).toContain('graph:node_restored');
    expect(events).not.toContain('graph:planning');
    expect(host.calls.some((c) => c.includes('Survey area A'))).toBe(false);
    expect(host.calls.some((c) => c.includes('Survey area B'))).toBe(true);
  });

  it('a stop mid-run ends cancelled, never failed', async () => {
    const controller = new AbortController();
    const r = await runGraphTurn({
      task: 'x',
      host: fakeHost(JSON.stringify(PLAN)),
      signal: controller.signal,
      emitEvent: (t) => {
        if (t === 'graph:node_start') controller.abort();
      },
    });
    expect(r.result?.status).toBe('cancelled');
  });
});

describe('graph run view', () => {
  it('folds the event stream a host receives into what a UI draws', async () => {
    const events: Array<{ type: string; payload?: unknown }> = [];
    await runGraphTurn({ task: 'x', host: fakeHost(JSON.stringify(PLAN), { failNode: 'Survey area B' }), emitEvent: (type, payload) => events.push({ type, payload }) });
    const view = graphRunViewFromEvents(events)!;
    expect(view.status).toBe('failed');
    expect(view.task).toBe('x');
    expect(view.reason).toBe('two scans then a synthesis');
    expect(view.nodes.map((n) => [n.id, n.state])).toEqual([
      ['scan-a', 'done'],
      ['scan-b', 'failed'],
      ['synth', 'skipped'],
    ]);
    expect(view.nodes[1].error).toBeTruthy();
    expect(view.nodes[0].output).toContain('Survey area A');
    expect(canResumeGraphRun(view)).toBe(true);
    expect(graphRunCounts(view)).toMatchObject({ done: 1, failed: 1, skipped: 1, total: 3 });
  });

  it('tolerates hosts that never announce a plan, and marks lost runs interrupted', () => {
    let v = reduceGraphEvent(emptyGraphRunView(), 'graph:node_start', { id: 'a', label: 'A' });
    expect(v.nodes).toMatchObject([{ id: 'a', label: 'A', state: 'running' }]);
    v = markGraphRunInterrupted(v);
    expect(v.status).toBe('interrupted');
    expect(v.nodes[0].state).toBe('cancelled');
    expect(canResumeGraphRun(v)).toBe(true);
    expect(reduceGraphEvent(v, 'tool_loop:llm_start')).toBe(v);
  });

  it('computes column depths for a DAG layout', () => {
    expect(graphNodeDepths(PLAN.nodes)).toEqual({ 'scan-a': 0, 'scan-b': 0, synth: 1 });
  });
});
