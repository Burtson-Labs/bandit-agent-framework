/**
 * runGraphTurn write mode: hosts (IDE, web runner) can run graphs whose nodes
 * change files, with their own gate, checks and hashes. Writes only when the
 * host supplies them; scopes, contracts and checks hold; side effects need the
 * host's confirmation; read-only-only policy (enforce) keeps writes off;
 * resume of a write record re-verifies or is refused without write support.
 */
import { describe, it, expect } from 'vitest';
import { runGraphTurn, sideEffectGate, type GraphTurnHost, type GraphTurnWrites, type FileWrite } from '../src/graph';
import { ToolRegistry } from '../src/tools/tool-registry';
import type { ChatFn, ToolExecutionContext } from '../src/tools/tool-types';

const ROOT = '/repo';
const WRITE_PLAN = {
  kind: 'graph',
  reason: 'two modules, then tests',
  nodes: [
    { id: 'math', prompt: 'Change MATHNODE add to sum any number of args.', writes: ['src/math/**'] },
    { id: 'strings', prompt: 'Change STRINGSNODE upper to trim its input.', writes: ['src/strings/**'] },
    { id: 'verify', prompt: 'Run the tests.', dependsOn: ['math', 'strings'], readOnly: true, checks: ['tests'] },
  ],
};

interface Fake {
  host: GraphTurnHost;
  files: Map<string, string>;
  gateCalls: string[];
  checksRun: number;
  modelCalls: string[];
  confirmed: string[];
}

/** Files live in a map; write_file writes there. Node scripts by marker word. */
function fake(opts: { plan?: unknown; push?: boolean; confirm?: boolean; testsPass?: () => boolean; writes?: boolean } = {}): Fake {
  const files = new Map<string, string>();
  const gateCalls: string[] = [];
  const modelCalls: string[] = [];
  const confirmed: string[] = [];
  const state = { checksRun: 0 };
  const registry = new ToolRegistry();
  registry.register({
    name: 'write_file',
    description: 'write',
    parameters: [],
    execute: async (p: Record<string, string>) => {
      files.set(p.path, p.content);
      return { output: 'ok' };
    },
  } as never);
  registry.register({
    name: 'run_command',
    description: 'run',
    parameters: [],
    execute: async () => ({ output: 'ran' }),
  } as never);
  const tc = (name: string, params: Record<string, string>) => `<tool_call>${JSON.stringify({ name, params })}</tool_call>`;
  const chat: ChatFn = async function* (messages) {
    const all = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    const turns = messages.filter((m) => m.role === 'assistant').length;
    if (all.includes('planning classifier')) {
      modelCalls.push('planner');
      yield '```json\n' + JSON.stringify(opts.plan ?? WRITE_PLAN) + '\n```';
      return;
    }
    if (all.includes('MATHNODE')) {
      modelCalls.push(`math:${turns}`);
      const steps = [
        ...(opts.push ? [tc('run_command', { cmd: 'git', args: 'push origin main' })] : []),
        tc('write_file', { path: 'src/strings/x.js', content: 'stray' }),
        tc('write_file', { path: 'src/math/add.js', content: 'sum' }),
        'Changed src/math/add.js.',
      ];
      yield steps[Math.min(turns, steps.length - 1)];
      return;
    }
    if (all.includes('STRINGSNODE')) {
      modelCalls.push(`strings:${turns}`);
      yield turns === 0 ? tc('write_file', { path: 'src/strings/upper.js', content: 'trim' }) : 'Changed src/strings/upper.js.';
      return;
    }
    yield 'ok';
  };
  const writes: GraphTurnWrites = {
    checks: ['tests'],
    runChecks: async () => {
      state.checksRun++;
      const ok = opts.testsPass ? opts.testsPass() : true;
      return { ok, failures: ok ? [] : ['tests: 1 failed'] };
    },
    hashFiles: async (paths: string[]): Promise<FileWrite[]> => paths.map((p) => ({ path: p, hash: files.has(p) ? `h:${files.get(p)}` : null })),
    workspaceChanges: async () => [...files.keys()],
    workspaceRoot: ROOT,
    writeTools: ['read_file', 'write_file', 'run_command'],
    confirmSideEffect: async (call, what) => {
      confirmed.push(`${call.name}:${what}`);
      return opts.confirm === true;
    },
    writeNodePrompt: (n) => `\nYou may change only: ${n.writes.join(', ')}.`,
  };
  const host: GraphTurnHost = {
    registry,
    ctx: { workspaceRoot: ROOT, cwd: ROOT } as unknown as ToolExecutionContext,
    chatFactory: () => chat,
    readOnlyTools: ['read_file'],
    loopOptions: {
      maxIterations: 6,
      beforeToolExecute: async (call) => {
        gateCalls.push(`${call.name}:${call.params.path ?? call.params.cmd ?? ''}`);
        return { allow: true };
      },
    },
    ...(opts.writes === false ? {} : { writes }),
  };
  return {
    host,
    files,
    gateCalls,
    modelCalls,
    confirmed,
    get checksRun() {
      return state.checksRun;
    },
  } as Fake;
}

describe('runGraphTurn write mode', () => {
  it('runs scoped write nodes in parallel through the host gate, then a host-run verify node', async () => {
    const f = fake();
    const events: string[] = [];
    const out = await runGraphTurn({ task: 'change math and strings', host: f.host, emitEvent: (t) => events.push(t) });
    expect(out.outcome).toBe('ran');
    expect(out.result?.status).toBe('completed');
    expect(f.files.get('src/math/add.js')).toBe('sum');
    expect(f.files.get('src/strings/upper.js')).toBe('trim');
    expect(f.files.has('src/strings/x.js')).toBe(false); // stray edit refused by scope, never reached the gate
    expect(f.gateCalls).not.toContain('write_file:src/strings/x.js');
    expect(f.checksRun).toBe(1);
    expect(f.modelCalls.some((c) => c.startsWith('verify'))).toBe(false);
    expect(out.result?.nodes.math.writes).toEqual([{ path: 'src/math/add.js', hash: 'h:sum' }]);
    expect(out.record?.spec.nodes.find((n) => n.id === 'math')?.envelope?.writeScope).toEqual(['src/math/**']);
    expect(events).toContain('graph:node_checks');
  });

  it('without host writes, a write proposal is rejected and the turn runs normally', async () => {
    const out = await runGraphTurn({ task: 't', host: fake({ writes: false }).host });
    expect(out.outcome).toBe('rejected');
    expect(out.reason).toMatch(/read-only/);
  });

  it('read-only-only policy in enforce mode keeps writes off; watch mode runs and reports', async () => {
    const enforced = await runGraphTurn({ task: 't', host: fake().host, policy: { readOnlyOnly: true, mode: 'enforce' } });
    expect(enforced.outcome).toBe('rejected');
    const watchEvents: Array<[string, unknown]> = [];
    const watched = await runGraphTurn({
      task: 't',
      host: fake().host,
      policy: { readOnlyOnly: true, mode: 'watch' },
      emitEvent: (t, p) => watchEvents.push([t, p]),
    });
    expect(watched.outcome).toBe('ran');
    const policy = watchEvents.find(([t]) => t === 'graph:policy')?.[1] as { enforced: boolean; violations: Array<{ rule: string }> };
    expect(policy.enforced).toBe(false);
    expect(policy.violations.map((v) => v.rule)).toContain('read-only');
  });

  it('a push from a node needs the host to confirm; refused when it does not', async () => {
    const f = fake({ push: true, confirm: false });
    const out = await runGraphTurn({ task: 't', host: f.host });
    expect(f.confirmed).toEqual(['run_command:pushes to a remote']);
    expect(f.gateCalls).not.toContain('run_command:git');
    expect(out.result?.status).toBe('completed');
    const g = fake({ push: true, confirm: true });
    await runGraphTurn({ task: 't', host: g.host });
    expect(g.gateCalls).toContain('run_command:git'); // confirmed, then the host gate still decides
  });

  it('failing checks fail the verify node (no retry for a verify node) and the run reports', async () => {
    const out = await runGraphTurn({ task: 't', host: fake({ testsPass: () => false }).host });
    expect(out.result?.status).toBe('failed');
    expect(out.result?.nodes.verify.error).toMatch(/tests: 1 failed/);
  });

  it('resume re-verifies finished writes instead of re-running; refused without write support', async () => {
    const f = fake();
    const first = await runGraphTurn({ task: 't', host: f.host });
    const record = first.record!;
    const before = f.modelCalls.length;
    const again = await runGraphTurn({ task: 't', host: f.host, resume: record });
    expect(again.result?.status).toBe('completed');
    expect(f.modelCalls.length).toBe(before);
    const noWrites = await runGraphTurn({ task: 't', host: fake({ writes: false }).host, resume: record });
    expect(noWrites.outcome).toBe('rejected');
    expect(noWrites.reason).toMatch(/graph writes off/);
  });

  it('sideEffectGate lets local work through', async () => {
    const gate = sideEffectGate();
    expect((await gate({ name: 'run_command', params: { cmd: 'npm', args: 'test' } })).allow).toBe(true);
    expect((await gate({ name: 'run_command', params: { cmd: 'npm', args: 'publish' } })).allow).toBe(false);
  });
});
