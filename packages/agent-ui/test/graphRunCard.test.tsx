import { describe, expect, it } from 'vitest';
import { emptyGraphRunView, reduceGraphEvent, type GraphRunView } from '@burtson-labs/agent-core';

import { GraphRunCard } from '../src/components/GraphRunCard';
import { buttonNamed, click, mount } from './_dom';

const fold = (events: Array<[string, unknown]>): GraphRunView =>
  events.reduce((v, [t, p]) => reduceGraphEvent(v, t, p, 1000), emptyGraphRunView());

const PLAN: Array<[string, unknown]> = [
  ['graph:planning', { runId: 'r1', task: 'survey' }],
  [
    'graph:plan',
    {
      runId: 'r1',
      reason: 'two scans then a synthesis',
      maxConcurrency: 2,
      nodes: [
        { id: 'scan-a', label: 'Scan A', readOnly: true, prompt: 'Survey A', contract: { outputNonEmpty: true } },
        { id: 'scan-b', label: 'Scan B', readOnly: true, contract: { outputNonEmpty: true } },
        { id: 'synth', label: 'Synthesis', dependsOn: ['scan-a', 'scan-b'], readOnly: true, contract: { outputNonEmpty: true } },
      ],
    },
  ],
  ['graph:start', { nodes: 3, maxConcurrency: 2 }],
  ['graph:node_start', { id: 'scan-a' }],
];

describe('GraphRunCard', () => {
  it('lays nodes out in dependency columns with live state and a Stop button', () => {
    let stopped = 0;
    const el = mount(<GraphRunCard view={fold(PLAN)} onStop={() => stopped++} onResume={() => undefined} />);
    const columns = el.querySelectorAll('.graph-run-card__column');
    expect(columns).toHaveLength(2);
    expect(columns[0].textContent).toContain('Scan A');
    expect(columns[1].textContent).toContain('after scan-a, scan-b');
    expect(el.querySelector('.graph-run-card__node.is-running')?.textContent).toContain('Scan A');
    expect(el.textContent).toContain('0/3 nodes done');
    expect(el.textContent).not.toContain('Resume');
    click(buttonNamed(el, 'Stop'));
    expect(stopped).toBe(1);
  });

  it('inspects a node: contract result, evidence, error, output; failed runs offer Resume and Retry', () => {
    const view = fold([
      ...PLAN,
      ['graph:node_done', { id: 'scan-a', summary: 'A is fine' }],
      ['graph:node_result', { id: 'scan-a', state: 'done', output: 'Full A report', evidence: [{ kind: 'file-read', detail: 'src/a.ts' }], durationMs: 1200 }],
      ['graph:node_contract_violation', { id: 'scan-b', violations: ['output is empty'] }],
      ['graph:node_failed', { id: 'scan-b', error: 'output is empty' }],
      ['graph:node_skipped', { id: 'synth' }],
      ['graph:done', { status: 'failed', durationMs: 4000 }],
    ]);
    const retried: string[] = [];
    let resumed = 0;
    const el = mount(<GraphRunCard view={view} onResume={() => resumed++} onRetryNode={(id) => retried.push(id)} />);
    expect(el.textContent).toContain('1 failed');
    click(buttonNamed(el, 'Resume'));
    expect(resumed).toBe(1);

    click(el.querySelectorAll('.graph-run-card__node')[0]);
    const inspector = el.querySelector('.graph-run-card__inspector')!;
    expect(inspector.textContent).toContain('✓ Produces an answer');
    expect(inspector.textContent).toContain('src/a.ts');
    expect(inspector.textContent).toContain('Full A report');
    expect(inspector.textContent).toContain('1.2 s');

    click(el.querySelectorAll('.graph-run-card__node')[1]);
    expect(el.querySelector('.graph-run-card__inspector')!.textContent).toContain('✕ Produces an answer');
    click(buttonNamed(el, 'Retry node'));
    expect(retried).toEqual(['scan-b']);
  });

  it('shows the org policy note: watch mode says what it would limit', () => {
    const view = fold([
      ...PLAN,
      ['graph:policy', { mode: 'watch', enforced: false, violations: [{ rule: 'max-nodes', message: 'The plan has 3 nodes; your organization allows 2.' }] }],
    ]);
    const el = mount(<GraphRunCard view={view} />);
    expect(el.querySelector('.graph-run-card__policy.is-watch')?.textContent).toContain('your organization allows 2');
    expect(el.textContent).not.toContain('Stop');
  });
});
