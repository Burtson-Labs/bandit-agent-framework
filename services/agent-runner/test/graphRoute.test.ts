/**
 * The graph route on the runner: one shared agent-core sequence
 * (runGraphTurn), full-fidelity graph.event lines for the web, legacy
 * graph.plan / graph.node lines for older readers, and the org graph policy
 * (request field, else RUNNER_GRAPH_POLICY) applied in watch and enforce mode.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChatFn } from '@burtson-labs/agent-core';
import { reduceGraphEvent, emptyGraphRunView, type GraphRunView } from '@burtson-labs/agent-core';
import { runTurn } from '../src/turn';
import type { RunnerEvent, TurnRequest } from '../src/contract';

const PROMPT = 'Compare the auth module and the billing module, then summarize the differences';
const PLAN = JSON.stringify({
  kind: 'graph',
  reason: 'two surveys then a comparison',
  nodes: [
    { id: 'auth', label: 'Survey auth', prompt: 'Survey the auth module.', readOnly: true },
    { id: 'billing', label: 'Survey billing', prompt: 'Survey the billing module.', readOnly: true },
    { id: 'compare', label: 'Compare', prompt: 'Compare both surveys.', dependsOn: ['auth', 'billing'], readOnly: true },
  ],
});

const env: Record<string, string | undefined> = {};
const dirs: string[] = [];
beforeEach(() => {
  env.RUNNER_GRAPH = process.env.RUNNER_GRAPH;
  env.RUNNER_GRAPH_POLICY = process.env.RUNNER_GRAPH_POLICY;
  // Graph routing is off by default in the runner; these tests turn it on.
  process.env.RUNNER_GRAPH = '1';
  delete process.env.RUNNER_GRAPH_POLICY;
});
afterEach(() => {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function request(graph?: unknown): TurnRequest {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runner-graph-')));
  dirs.push(ws);
  return { protocol: 1, taskId: 't-g', workspacePath: ws, prompt: PROMPT, provider: { kind: 'deterministic' }, maxIterations: 8, ...(graph ? { graph } : {}) };
}

const chat: ChatFn = async function* (messages) {
  const last = messages[messages.length - 1];
  const text = typeof last.content === 'string' ? last.content : '';
  if (text.startsWith('You are a planning classifier')) {
    yield PLAN;
    return;
  }
  yield text.startsWith('Compare both') ? 'Auth uses JWT; billing uses Stripe.' : `Findings for: ${text.split('\n')[0]}`;
};

async function collect(req: TurnRequest): Promise<RunnerEvent[]> {
  const events: RunnerEvent[] = [];
  await runTurn(req, (e) => events.push(e), { permissionMode: 'standard', chat });
  return events;
}

const viewOf = (events: RunnerEvent[]): GraphRunView =>
  events.reduce(
    (v, e) => (e.type === 'graph.event' ? reduceGraphEvent(v, e.event, e.data) : v),
    emptyGraphRunView(),
  );

describe('runner graph route', () => {
  it('streams graph.event lines a web client folds into the full run, plus legacy lines', async () => {
    const events = await collect(request());
    const view = viewOf(events);
    expect(view.status).toBe('completed');
    expect(view.reason).toBe('two surveys then a comparison');
    expect(view.nodes.map((n) => [n.id, n.state])).toEqual([
      ['auth', 'done'],
      ['billing', 'done'],
      ['compare', 'done'],
    ]);
    expect(view.nodes[2].dependsOn).toEqual(['auth', 'billing']);
    expect(view.nodes[0].output).toContain('Survey the auth module');
    const plan = events.find((e) => e.type === 'graph.plan');
    expect(plan && 'nodes' in plan ? plan.nodes.map((n) => n.id) : []).toEqual(['auth', 'billing', 'compare']);
    expect(events.some((e) => e.type === 'graph.node' && e.status === 'done' && e.label === 'Compare')).toBe(true);
    // The answer is the sink's synthesis, then the terminal line.
    const delta = events.filter((e) => e.type === 'assistant.delta').map((e) => ('text' in e ? e.text : '')).join('');
    expect(delta).toBe('Auth uses JWT; billing uses Stripe.');
    expect(events[events.length - 1].type).toBe('turn.completed');
  });

  it('enforce-mode policy from the request disables the graph route (plain loop runs)', async () => {
    const events = await collect(request({ enabled: false, mode: 'enforce' }));
    expect(events.some((e) => e.type === 'graph.plan')).toBe(false);
    const policy = events.find((e) => e.type === 'graph.event' && e.event === 'graph:policy');
    expect(policy && 'data' in policy ? policy.data.enforced : undefined).toBe(true);
  });

  it('watch-mode policy from the environment reports and still runs', async () => {
    process.env.RUNNER_GRAPH_POLICY = JSON.stringify({ maxNodes: 2, mode: 'watch' });
    const events = await collect(request());
    const view = viewOf(events);
    expect(view.status).toBe('completed');
    expect(view.policy).toMatchObject({ mode: 'watch', enforced: false });
    expect(view.policy?.violations.map((v) => v.rule)).toEqual(['max-nodes']);
  });
});

describe('runner graph routing default', () => {
  it('is off unless RUNNER_GRAPH=1', async () => {
    const { runnerGraphEnabled } = await import('../src/turn');
    expect(runnerGraphEnabled({})).toBe(false);
    expect(runnerGraphEnabled({ RUNNER_GRAPH: '0' })).toBe(false);
    expect(runnerGraphEnabled({ RUNNER_GRAPH: '1' })).toBe(true);
    expect(runnerGraphEnabled({ RUNNER_GRAPH: 'true' })).toBe(true);
  });
});
