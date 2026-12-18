import { describe, expect, it } from 'vitest';

import { TelemetryExporter } from '../src/telemetry/otlpExporter';

/**
 * `startTurn(goal, model, attrs)`: a host's categorical labels (the
 * permission mode) ride on the turn span and on a `bandit.turn.count` point,
 * so a collector can count turns per mode. Labels are clipped and redacted;
 * the metric carries no goal text.
 */
describe('TelemetryExporter turn labels', () => {
  const run = async (attrs?: Record<string, string | undefined>) => {
    const posts: Array<{ path: string; body: unknown }> = [];
    const t = 1_700_000_000_000;
    let now = t;
    const exporter = new TelemetryExporter(
      { endpoint: 'http://collector.test', headers: {}, mode: 'metrics+traces', serviceName: 'bandit-test' },
      { now: () => now, sink: async (path, body) => void posts.push({ path, body }) }
    );
    exporter.startTurn('fix the failing test', 'qwen3.6:27b', attrs);
    now += 1500;
    await exporter.endTurn();
    return posts;
  };

  const find = (posts: Array<{ path: string; body: unknown }>, name: string) => {
    const metricsBody = posts.find((p) => p.path.includes('metrics'))?.body as {
      resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ name: string; sum?: { dataPoints: Array<{ attributes: Array<{ key: string; value: { stringValue?: string } }>; asInt: string }> } }> }> }>;
    };
    return metricsBody.resourceMetrics[0].scopeMetrics[0].metrics.find((m) => m.name === name);
  };

  it('counts one turn per endTurn, labelled with the mode', async () => {
    const posts = await run({ 'bandit.permission.mode': 'auto' });
    const count = find(posts, 'bandit.turn.count');
    expect(count?.sum?.dataPoints).toHaveLength(1);
    const point = count!.sum!.dataPoints[0];
    expect(point.asInt).toBe('1');
    const attrs = Object.fromEntries(point.attributes.map((a) => [a.key, a.value.stringValue]));
    expect(attrs).toEqual({ 'gen_ai.request.model': 'qwen3.6:27b', 'bandit.permission.mode': 'auto' });
    // The span carries the same label; the goal stays on the span only.
    const traces = posts.find((p) => p.path.includes('traces'))?.body as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ name: string; attributes: Array<{ key: string; value: { stringValue?: string } }> }> }> }>;
    };
    const turn = traces.resourceSpans[0].scopeSpans[0].spans.find((s) => s.name === 'agent.turn')!;
    const spanAttrs = Object.fromEntries(turn.attributes.map((a) => [a.key, a.value.stringValue]));
    expect(spanAttrs['bandit.permission.mode']).toBe('auto');
    expect(spanAttrs['bandit.turn.goal']).toBe('fix the failing test');
    expect(attrs['bandit.turn.goal']).toBeUndefined();
  });

  it('works with no labels, drops empty ones and clips long ones', async () => {
    const bare = find(await run(), 'bandit.turn.count');
    expect(bare?.sum?.dataPoints[0].attributes.map((a) => a.key)).toEqual(['gen_ai.request.model']);
    const long = find(await run({ 'bandit.permission.mode': 'x'.repeat(100), empty: '', missing: undefined }), 'bandit.turn.count');
    const attrs = Object.fromEntries(long!.sum!.dataPoints[0].attributes.map((a) => [a.key, a.value.stringValue]));
    expect(attrs['bandit.permission.mode']).toHaveLength(64);
    expect(attrs.empty).toBeUndefined();
    expect(attrs.missing).toBeUndefined();
  });
});
