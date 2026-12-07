/**
 * Graph synthesis quality: exact arithmetic without a shell (calculate),
 * a zero-inference coverage check with a bounded retry for combining steps,
 * and per-step usage counting.
 */
import { describe, it, expect } from 'vitest';
import {
  buildCalculateTool,
  CalculationError,
  coverageGaps,
  coverageRetryPrompt,
  defaultNodePrompt,
  evaluateExpression,
  keyFacts,
  runGraph,
  wrapLoopAsNode,
} from '../src/graph';
import type { NodeResult } from '../src/graph';
import type { ChatFn, ToolLoopMessage } from '../src/tools/tool-types';
import { ToolRegistry } from '../src/tools/tool-registry';

describe('calculate', () => {
  it('evaluates arithmetic exactly, with precedence, percent and functions', () => {
    expect(evaluateExpression('3 * 1999 + 4550')).toBe(10547);
    expect(evaluateExpression('round(10547 * (100 - 10) / 100)')).toBe(9492);
    expect(evaluateExpression('round(9492 * 6.5%)')).toBe(617);
    expect(evaluateExpression('147,000 * 0.92')).toBeCloseTo(135240);
    expect(evaluateExpression('ceil(26 / 6) * 6')).toBe(30);
    expect(evaluateExpression('2 ^ 3 ^ 2')).toBe(512);
    expect(evaluateExpression('-(2 + 3) * 4')).toBe(-20);
    expect(evaluateExpression('round(-2.5)')).toBe(-3);
    expect(evaluateExpression('min(3, 1, 2) + max(4, 9)')).toBe(10);
  });

  it('refuses anything that is not plain arithmetic', () => {
    for (const bad of ['process.exit()', '1 +', 'constructor', '2 ** 3)', '1/0', '']) {
      expect(() => evaluateExpression(bad), bad).toThrow(CalculationError);
    }
  });

  it('is a tool: one line per expression, errors reported', async () => {
    const tool = buildCalculateTool();
    const ok = await tool.execute({ expression: '699 + 4 * 180\n999 + 5 * 260 + 750' }, {} as never);
    expect(ok.output).toBe('699 + 4 * 180 = 1419\n999 + 5 * 260 + 750 = 3049');
    const bad = await tool.execute({ expression: 'rm -rf /' }, {} as never);
    expect(bad.isError).toBe(true);
  });
});

describe('coverage', () => {
  const research =
    'Endpoints in server.go:\n1. `GET /health` returns status\n2. `POST /rates` prices a parcel\nHeavy parcels pay 750 cents from 5000 g. Zones 1-3 cost 499, 699 and 999.';

  it('takes routes, code spans, constants and meaningful numbers, not list counters', () => {
    const facts = keyFacts(research + ' MAX_WEIGHT_GRAMS is 30000.');
    expect(facts).toEqual(expect.arrayContaining(['GET /health', 'POST /rates', '750', '5000', '499', 'MAX_WEIGHT_GRAMS', '30000']));
    expect(facts).not.toContain('1');
    expect(facts).not.toContain('2');
  });

  it('flags an upstream step whose findings the synthesis mostly drops', () => {
    const upstream: Record<string, NodeResult> = {
      endpoints: { id: 'endpoints', state: 'done', output: research },
      noise: { id: 'noise', state: 'done', output: 'nothing much here' },
    };
    const gaps = coverageGaps('Prices: zone 2 costs 1419 for 3200 g.', upstream);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].nodeId).toBe('endpoints');
    expect(gaps[0].missing).toContain('GET /health');
    expect(coverageGaps('GET /health and POST /rates; 750 cents over 5000 g; zones 499/699/999.', upstream)).toEqual([]);
    // Markdown tables and thousands separators still count.
    expect(coverageGaps('| GET | `/health` |... `POST /rates` 750 5,000 499 699 999', upstream)).toEqual([]);
    expect(coverageRetryPrompt('old', gaps)).toContain('from "endpoints"');
  });
});

describe('wrapLoopAsNode: coverage retry and usage', () => {
  const upstream: Record<string, NodeResult> = {
    endpoints: {
      id: 'endpoints',
      state: 'done',
      output: '`GET /health` and `POST /rates`; surcharge 750 from 5000 g; bases 499, 699, 999.',
    },
  };

  it('re-runs once with the missing findings named, and counts every call', async () => {
    const prompts: string[] = [];
    let call = 0;
    const chat: ChatFn = async function* (messages: ToolLoopMessage[]) {
      prompts.push(String(messages.filter((m) => m.role === 'user').at(-1)?.content ?? ''));
      call += 1;
      yield call === 1
        ? 'The price is 1419.'
        : 'Endpoints GET /health and POST /rates; 750 surcharge from 5000 g; bases 499, 699, 999. The price is 1419.';
    };
    const exec = wrapLoopAsNode(
      { registry: new ToolRegistry(), ctx: { cwd: '/tmp' } as never, chat, coverage: { maxRetries: 1 } },
      defaultNodePrompt('Combine.')
    );
    const out = await exec({ nodeId: 'synth', signal: new AbortController().signal, upstream });
    expect(String(out.output)).toContain('GET /health');
    expect(prompts[1]).toContain('leaves out most of what some upstream steps found');
    expect(out.evidence?.some((e) => e.kind === 'coverage-retry')).toBe(true);
    expect(out.usage?.modelCalls).toBe(2);
    expect(out.usage?.promptChars).toBeGreaterThan(0);
    expect(out.usage?.completionChars).toBeGreaterThan(0);
  });

  it('keeps the first answer when the retry is no better, and stops after maxRetries', async () => {
    let calls = 0;
    const chat: ChatFn = async function* () {
      calls += 1;
      yield calls === 1 ? 'Price 1419.' : 'Price is still 1419.';
    };
    const exec = wrapLoopAsNode(
      { registry: new ToolRegistry(), ctx: { cwd: '/tmp' } as never, chat, coverage: { maxRetries: 1 } },
      defaultNodePrompt('Combine.')
    );
    const out = await exec({ nodeId: 'synth', signal: new AbortController().signal, upstream });
    expect(String(out.output)).toBe('Price 1419.');
    expect(out.evidence?.some((e) => e.kind === 'coverage-gap')).toBe(true);
    expect(calls).toBe(2);
  });

  it('the scheduler records usage on the node result (checkpoints carry it)', async () => {
    const chat: ChatFn = async function* () {
      yield 'done';
    };
    const exec = wrapLoopAsNode({ registry: new ToolRegistry(), ctx: { cwd: '/tmp' } as never, chat }, () => 'go');
    const r = await runGraph({ nodes: [{ id: 'a' }] }, { a: exec });
    expect(r.nodes.a.usage).toMatchObject({ modelCalls: 1 });
  });
});
