/**
 * Per-node model tiers: roles come from DAG shape + naming, the host's tier
 * config names the models, and policy can only ever send a node back to the
 * session model — never somewhere else. Every assignment explains itself.
 */
import { describe, it, expect } from 'vitest';
import {
  assignNodeModels,
  buildPlannerPrompt,
  defaultNodePrompt,
  UPSTREAM_CHARS,
  defaultTierForRole,
  describeNodeModel,
  graphFingerprint,
  inferNodeRole,
  materializeProposal,
  modelAllowedByList,
  parseGraphProposal,
  resolveNodeModel,
  runGraph,
  wrapLoopAsNode,
} from '../src/graph';
import type { GraphProposal, NodeRunContext } from '../src/graph';
import type { ChatFn } from '../src/tools/tool-types';
import { ToolRegistry } from '../src/tools/tool-registry';

const CONFIG = { sessionModel: 'qwen3.6:27b', fast: 'gemma4:e4b' };

describe('inferNodeRole', () => {
  it('sink → synthesis, upstream → research, verify by name or prompt', () => {
    expect(inferNodeRole({ id: 'synth' }, true).role).toBe('synthesis');
    expect(inferNodeRole({ id: 'scan-a' }, false).role).toBe('research');
    expect(inferNodeRole({ id: 'verify-spec' }, true).role).toBe('verify');
    expect(inferNodeRole({ id: 'n3', label: 'Check results' }, false).role).toBe('verify');
    expect(inferNodeRole({ id: 'n4', prompt: 'Verify that every claim cites a file.' }, false).role).toBe('verify');
    // a fan-in node that feeds a verify node is still synthesis
    expect(inferNodeRole({ id: 'merge', dependsOn: ['a', 'b'] }, false).role).toBe('synthesis');
    expect(inferNodeRole({ id: 'step-2', dependsOn: ['a'] }, false).role).toBe('research');
    // "checkout" is not "check"
    expect(inferNodeRole({ id: 'checkout-flow' }, false).role).toBe('research');
  });

  it('defaults: research fast, synthesis and verify strong', () => {
    expect(defaultTierForRole('research')).toBe('fast');
    expect(defaultTierForRole('synthesis')).toBe('strong');
    expect(defaultTierForRole('verify')).toBe('strong');
  });
});

describe('modelAllowedByList (same rule as desktop models.allowed)', () => {
  it('no list allows all; exact and prefix* match; empty list allows nothing', () => {
    expect(modelAllowedByList(undefined, 'x')).toBe(true);
    expect(modelAllowedByList(null, 'x')).toBe(true);
    expect(modelAllowedByList(['gemma4:*'], 'gemma4:e4b')).toBe(true);
    expect(modelAllowedByList(['gemma4:12b'], 'gemma4:e4b')).toBe(false);
    expect(modelAllowedByList([], 'gemma4:e4b')).toBe(false);
  });
});

describe('resolveNodeModel', () => {
  it('research runs on the fast model with reasons', () => {
    const a = resolveNodeModel({ role: 'research', roleReason: 'feeds another node', config: CONFIG });
    expect(a).toMatchObject({ model: 'gemma4:e4b', tier: 'fast', changed: true });
    expect(a.reasons.join(' | ')).toContain('research node (feeds another node) → fast tier');
    expect(a.reasons.at(-1)).toBe('runs on gemma4:e4b');
  });

  it('synthesis stays on the session model when no strong model is set', () => {
    const a = resolveNodeModel({ role: 'synthesis', config: CONFIG });
    expect(a).toMatchObject({ model: 'qwen3.6:27b', tier: 'strong', changed: false });
  });

  it('a fast hint cannot drop synthesis or verify; a strong hint can raise research', () => {
    const s = resolveNodeModel({ role: 'synthesis', tierHint: 'fast', config: CONFIG });
    expect(s.model).toBe('qwen3.6:27b');
    expect(s.reasons.join(' ')).toContain('planner hint "fast" ignored');
    const v = resolveNodeModel({ role: 'verify', tierHint: 'fast', config: CONFIG });
    expect(v.model).toBe('qwen3.6:27b');
    const r = resolveNodeModel({ role: 'research', tierHint: 'strong', config: CONFIG });
    expect(r).toMatchObject({ model: 'qwen3.6:27b', tier: 'strong' });
    expect(r.reasons.join(' ')).toContain('planner asked for the strong tier');
  });

  it('no fast model configured → everything stays on the session model', () => {
    const a = resolveNodeModel({ role: 'research', config: { sessionModel: 'm' } });
    expect(a).toMatchObject({ model: 'm', changed: false });
  });

  it('out of policy keeps the session model and says why — never another model', () => {
    const cases: Array<[Parameters<typeof resolveNodeModel>[0]['policy'], string]> = [
      [{ allowedModels: ['qwen3.6:*'] }, "not in the organization's allowed models"],
      [{ allowedModels: [] }, "not in the organization's allowed models"],
      [{ lockedReason: 'offline mode: one model server' }, 'offline mode: one model server'],
      [{ isAvailable: () => false }, 'not available on the configured model server'],
      [
        { requireToolCalling: true, capabilities: () => ({ supportsToolCalling: false }) },
        'no native tool calling',
      ],
      [{ requireVision: true, capabilities: () => ({ supportsVision: false }) }, 'cannot read images'],
    ];
    for (const [policy, why] of cases) {
      const a = resolveNodeModel({ role: 'research', config: CONFIG, policy });
      expect(a.model).toBe('qwen3.6:27b');
      expect(a.changed).toBe(false);
      expect(a.reasons.at(-1)).toContain('kept the session model qwen3.6:27b');
      expect(a.reasons.at(-1)).toContain(why);
    }
  });

  it('a strong model outside policy also falls back to the session model', () => {
    const a = resolveNodeModel({
      role: 'synthesis',
      config: { sessionModel: 's', strong: 'big' },
      policy: { allowedModels: ['s'] },
    });
    expect(a).toMatchObject({ model: 's', changed: false });
  });

  it('unknown capabilities are not held against a model', () => {
    const a = resolveNodeModel({
      role: 'research',
      config: CONFIG,
      policy: { requireToolCalling: true, capabilities: () => undefined },
    });
    expect(a.model).toBe('gemma4:e4b');
  });
});

describe('assignNodeModels + materializeProposal', () => {
  const proposal: GraphProposal = {
    kind: 'graph',
    nodes: [
      { id: 'scan-a', prompt: 'Survey area A of the codebase.' },
      { id: 'scan-b', prompt: 'Survey area B of the codebase.', tier: 'strong' },
      { id: 'synth', prompt: 'Combine the surveys into a report.', dependsOn: ['scan-a', 'scan-b'] },
    ],
  };

  it('assigns by shape, carries hints, and lands on the spec without touching the fingerprint', () => {
    const models = assignNodeModels(proposal.nodes!, CONFIG);
    expect(models['scan-a'].model).toBe('gemma4:e4b');
    expect(models['scan-b'].model).toBe('qwen3.6:27b');
    expect(models.synth.model).toBe('qwen3.6:27b');
    expect(describeNodeModel('scan-a', models['scan-a'])).toMatch(/^scan-a → fast gemma4:e4b — research node/);

    const plain = materializeProposal(proposal, { makeExecutor: () => () => ({ output: 'x' }), envelopeFor: () => undefined });
    const tiered = materializeProposal(proposal, {
      makeExecutor: () => () => ({ output: 'x' }),
      envelopeFor: () => undefined,
      modelFor: (n) => models[n.id],
    });
    expect(plain.spec.nodes[0].model).toBeUndefined();
    expect(tiered.spec.nodes[0].model?.model).toBe('gemma4:e4b');
    expect(graphFingerprint(tiered.spec)).toBe(graphFingerprint(plain.spec));
  });

  it('the scheduler threads the model into the executor context and node_start event', async () => {
    const models = assignNodeModels(proposal.nodes!, CONFIG);
    const seen: Record<string, string | undefined> = {};
    const { spec, executors } = materializeProposal(proposal, {
      makeExecutor: () => (ctx: NodeRunContext) => {
        seen[ctx.nodeId] = ctx.model?.model;
        return { output: 'ok' };
      },
      envelopeFor: () => undefined,
      modelFor: (n) => models[n.id],
    });
    const events: Array<{ type: string; payload: { id?: string; model?: string; tier?: string } }> = [];
    const result = await runGraph(spec, executors, { emitEvent: (type, payload) => events.push({ type, payload: payload as never }) });
    expect(result.status).toBe('completed');
    expect(seen).toEqual({ 'scan-a': 'gemma4:e4b', 'scan-b': 'qwen3.6:27b', synth: 'qwen3.6:27b' });
    const start = events.find((e) => e.type === 'graph:node_start' && e.payload.id === 'scan-a');
    expect(start?.payload).toMatchObject({ model: 'gemma4:e4b', tier: 'fast' });
  });
});

describe('planner tier hints', () => {
  it('prompt mentions tiers only when asked (default prompt unchanged)', () => {
    expect(buildPlannerPrompt('t')).not.toContain('"tier"');
    expect(buildPlannerPrompt('t', { tierHints: true })).toContain('"tier": "fast"');
  });

  it('parses valid tier hints and drops junk', () => {
    const parsed = parseGraphProposal(
      JSON.stringify({
        kind: 'graph',
        nodes: [
          { id: 'a', prompt: 'gather the material', tier: 'fast' },
          { id: 'b', prompt: 'gather other material', tier: 'gpt-9-ultra' },
          { id: 'c', prompt: 'combine the results', dependsOn: ['a', 'b'] },
        ],
      })
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.proposal?.nodes?.[0].tier).toBe('fast');
    expect(parsed.proposal?.nodes?.[1].tier).toBeUndefined();
  });
});

describe('wrapLoopAsNode with per-node model', () => {
  it('hands the node context to chatFactory so the host can pick the node model', async () => {
    const asked: Array<string | undefined> = [];
    const chat: ChatFn = async function* () {
      yield 'final answer';
    };
    const exec = wrapLoopAsNode(
      {
        registry: new ToolRegistry(),
        ctx: { cwd: '/tmp' } as never,
        chatFactory: (nodeCtx) => {
          asked.push(nodeCtx.model?.model);
          return chat;
        },
        loopOptionsFor: (nodeCtx) => (nodeCtx.model?.tier === 'fast' ? { maxIterations: 2 } : undefined),
      },
      () => 'do the thing'
    );
    const out = await exec({
      nodeId: 'n',
      signal: new AbortController().signal,
      upstream: {},
      model: { model: 'gemma4:e4b', tier: 'fast', changed: true, reasons: [] },
    });
    expect(asked).toEqual(['gemma4:e4b']);
    expect(String(out.output)).toContain('final answer');
  });
});

describe('defaultNodePrompt hands dependents the full upstream output', () => {
  const ctx = (output: unknown, summary?: string): NodeRunContext => ({
    nodeId: 'synth',
    signal: new AbortController().signal,
    upstream: { scan: { id: 'scan', state: 'done', output, summary } },
  });

  it('uses the output, not the 200-character summary', () => {
    const long = 'intro line\n' + 'x'.repeat(500) + '\nENDPOINTS: GET /health, POST /rates';
    const prompt = defaultNodePrompt('Combine.')(ctx(long, long.slice(0, 200)));
    expect(prompt).toContain('ENDPOINTS: GET /health, POST /rates');
  });

  it('falls back to the summary without output, and marks a cut', () => {
    expect(defaultNodePrompt('Combine.')(ctx(undefined, 'just a summary'))).toContain('just a summary');
    const huge = 'y'.repeat(UPSTREAM_CHARS + 50);
    expect(defaultNodePrompt('Combine.')(ctx(huge))).toContain('(50 more characters not shown)');
  });
});
