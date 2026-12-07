/**
 * Write-capable graph nodes (graph part 3): write scopes, protected files,
 * external side effects, scope-overlap serialization, write contracts with
 * bounded retry, checks run on a quiet tree, write records in checkpoints,
 * and resume re-verifying instead of re-running.
 */
import { describe, it, expect } from 'vitest';
import { createCoreToolRegistry } from '../src/tools/core-tools';
import type { ChatFn, ToolExecutionContext } from '../src/tools/tool-types';
import { emptyGraphRunView, reduceGraphEvent } from '../src/graph/runView';
import {
  wrapLoopAsNode,
  defaultNodePrompt,
  checkWriteScope,
  classifyExternalSideEffect,
  DEFAULT_PROTECTED_PATHS,
  editTargets,
  envelopeGate,
  globsOverlap,
  matchesAny,
  parseGraphProposal,
  materializeProposal,
  proposalWriteConflicts,
  runGraph,
  scopeGlobProblem,
  workspaceRelative,
  writeConflicts,
  withAttemptNotes,
  buildPlannerPrompt,
  MAX_CONTRACT_RETRIES,
  type ChecksResult,
  type FileWrite,
  type GraphCheckpoint,
  type GraphSpec,
  type NodeExecutor,
  type NodeRunContext,
} from '../src/graph';

const ROOT = '/repo';

describe('paths and globs', () => {
  it('normalizes workspace paths and refuses escapes', () => {
    expect(workspaceRelative('src/a.ts', ROOT)).toBe('src/a.ts');
    expect(workspaceRelative('./src/../src/a.ts', ROOT)).toBe('src/a.ts');
    expect(workspaceRelative('/repo/src/a.ts', ROOT)).toBe('src/a.ts');
    expect(workspaceRelative('/other/a.ts', ROOT)).toBeNull();
    expect(workspaceRelative('../a.ts', ROOT)).toBeNull();
    expect(workspaceRelative('~/a.ts', ROOT)).toBeNull();
    expect(workspaceRelative('src\\win\\a.ts', ROOT)).toBe('src/win/a.ts');
  });

  it('matches globs: ** spans folders, * stays in one, bare folders cover their contents', () => {
    expect(matchesAny('src/a/b/c.ts', ['src/a/**'])).toBe(true);
    expect(matchesAny('src/a/c.ts', ['src/*.ts'])).toBe(false);
    expect(matchesAny('src/c.ts', ['src/*.ts'])).toBe(true);
    expect(matchesAny('src/a/c.ts', ['src/a'])).toBe(true);
    expect(matchesAny('src/ab/c.ts', ['src/a'])).toBe(false);
    expect(matchesAny('pkg/x/vitest.config.ts', DEFAULT_PROTECTED_PATHS)).toBe(true);
    expect(matchesAny('.github/workflows/ci.yml', DEFAULT_PROTECTED_PATHS)).toBe(true);
    expect(matchesAny('src/index.ts', DEFAULT_PROTECTED_PATHS)).toBe(false);
  });

  it('overlap is conservative: nested prefixes overlap, siblings do not', () => {
    expect(globsOverlap('src/a/**', 'src/a/x.ts')).toBe(true);
    expect(globsOverlap('src/a/**', 'src/b/**')).toBe(false);
    expect(globsOverlap('src/**', 'src/b/**')).toBe(true);
    expect(globsOverlap('src/a.ts', 'src/a.ts')).toBe(true);
    expect(globsOverlap('src/a.ts', 'src/b.ts')).toBe(false);
  });

  it('rejects whole-repo, absolute and escaping scopes', () => {
    expect(scopeGlobProblem('**')).toMatch(/whole repository/);
    expect(scopeGlobProblem('*.ts')).toMatch(/whole repository/);
    expect(scopeGlobProblem('/etc/x')).toMatch(/workspace-relative/);
    expect(scopeGlobProblem('src/../../x')).toMatch(/leaves the workspace/);
    expect(scopeGlobProblem('src/a/**')).toBeNull();
    expect(scopeGlobProblem('README.md')).toBeNull();
  });
});

describe('write-scope gate', () => {
  it('finds edit targets, including every file in a patch', () => {
    expect(editTargets({ name: 'write_file', params: { path: 'a.ts' } })).toEqual(['a.ts']);
    expect(editTargets({ name: 'read_file', params: { path: 'a.ts' } })).toEqual([]);
    expect(editTargets({ name: 'apply_edit', params: {} })).toBeNull();
    const patch = '--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-a\n+b\n';
    expect(editTargets({ name: 'apply_patch', params: { patch } })).toEqual(['src/x.ts']);
    const env = '*** Begin Patch\n*** Update File: src/a.ts\n*** Add File: src/b.ts\n*** End Patch';
    expect(editTargets({ name: 'apply_patch', params: { patch: env } })?.sort()).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('allows edits in scope, refuses outside, protected, unknown and outside-workspace targets', () => {
    const scope = ['src/math/**'];
    const ok = checkWriteScope({ name: 'write_file', params: { path: 'src/math/add.js' } }, scope, DEFAULT_PROTECTED_PATHS, ROOT);
    expect(ok.allow).toBe(true);
    const out = checkWriteScope({ name: 'write_file', params: { path: 'src/strings/up.js' } }, scope, DEFAULT_PROTECTED_PATHS, ROOT);
    expect(out.allow).toBe(false);
    expect(out.reason).toMatch(/outside this node's write scope/);
    const prot = checkWriteScope({ name: 'apply_edit', params: { path: 'src/math/vitest.config.ts' } }, scope, DEFAULT_PROTECTED_PATHS, ROOT);
    expect(prot.allow).toBe(false);
    expect(prot.reason).toMatch(/gate/);
    const abs = checkWriteScope({ name: 'write_file', params: { path: '/etc/hosts' } }, scope, DEFAULT_PROTECTED_PATHS, ROOT);
    expect(abs.allow).toBe(false);
    const unknown = checkWriteScope({ name: 'apply_patch', params: { patch: 'garbage' } }, scope, DEFAULT_PROTECTED_PATHS, ROOT);
    expect(unknown.allow).toBe(false);
    // A patch that sneaks a second file outside the scope is refused whole.
    const sneaky = '*** Begin Patch\n*** Update File: src/math/a.js\n*** Update File: src/strings/b.js\n*** End Patch';
    expect(checkWriteScope({ name: 'apply_patch', params: { patch: sneaky } }, scope, [], ROOT).allow).toBe(false);
  });

  it('envelopeGate enforces writeScope after the allowlist; no writeScope keeps old behaviour', async () => {
    const gate = envelopeGate({ allowTools: ['read_file', 'write_file'], writeScope: ['src/a/**'] }, { workspaceRoot: ROOT });
    expect((await gate({ name: 'write_file', params: { path: 'src/a/x.ts' } })).allow).toBe(true);
    expect((await gate({ name: 'write_file', params: { path: 'src/b/x.ts' } })).allow).toBe(false);
    expect((await gate({ name: 'run_command', params: { cmd: 'ls' } })).allow).toBe(false);
    const legacy = envelopeGate({ allowTools: ['write_file'] });
    expect((await legacy({ name: 'write_file', params: { path: 'anything' } })).allow).toBe(true);
    const noWrites = envelopeGate({ allowTools: ['write_file'], writeScope: [] });
    expect((await noWrites({ name: 'write_file', params: { path: 'src/a.ts' } })).allow).toBe(false);
  });
});

describe('classifyExternalSideEffect', () => {
  const cmd = (c: string, a = '') => classifyExternalSideEffect({ name: 'run_command', params: { cmd: c, args: a } });
  it('flags pushes, tags, publishes, deploys, remote shells and sends', () => {
    expect(cmd('git', 'push origin main')).toMatch(/push/);
    expect(cmd('git', '-C sub push')).toMatch(/push/);
    expect(cmd('git', 'tag v1.0.0')).toMatch(/tag/);
    expect(cmd('npm', 'publish --access public')).toMatch(/publish/);
    expect(cmd('pnpm', '--filter x publish')).toMatch(/publish/);
    expect(cmd('kubectl', 'apply -f x.yaml')).toMatch(/cluster/);
    expect(cmd('helm', 'upgrade x ./chart')).toMatch(/chart/);
    expect(cmd('tofu', 'apply')).toMatch(/infrastructure/);
    expect(cmd('gh', 'release create v1')).toMatch(/GitHub/);
    expect(cmd('ssh', 'host ls')).toMatch(/machine/);
    expect(cmd('curl', '-X POST https://x')).toMatch(/sends/);
    expect(cmd('bash', '-c "npm test && git push"')).toMatch(/push/);
    expect(cmd('/usr/bin/git', '["push"]')).toMatch(/push/);
    expect(classifyExternalSideEffect({ name: 'git_push', params: {} })).toBeTruthy();
    expect(classifyExternalSideEffect({ name: 'publish_artifact', params: {} })).toBeTruthy();
    expect(classifyExternalSideEffect({ name: 'mcp__gmail__send', params: {} })).toBeTruthy();
  });
  it('leaves local work alone', () => {
    expect(cmd('git', 'status')).toBeNull();
    expect(cmd('git', 'tag --list')).toBeNull();
    expect(cmd('npm', 'test')).toBeNull();
    expect(cmd('curl', 'https://example.com')).toBeNull();
    expect(classifyExternalSideEffect({ name: 'write_file', params: { path: 'a' } })).toBeNull();
    expect(classifyExternalSideEffect({ name: 'web_fetch', params: { url: 'https://x' } })).toBeNull();
  });
});

// ── Scheduler: write coordination ────────────────────────────────────────────

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake workspace: file contents in a map, hashes are the contents. */
function fakeWorkspace(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const changed = new Set<string>();
  return {
    files,
    write(p: string, content: string) {
      files.set(p, content);
      changed.add(p);
    },
    hashFiles: async (paths: string[]): Promise<FileWrite[]> =>
      paths.map((p) => ({ path: p, hash: files.has(p) ? `h:${files.get(p)}` : null })),
    workspaceChanges: async () => [...changed],
  };
}

/** An executor that "edits" files and reports file-changed evidence. */
function editor(ws: ReturnType<typeof fakeWorkspace>, edits: Record<string, string>, ms = 10): NodeExecutor {
  return async () => {
    await wait(ms);
    for (const [p, c] of Object.entries(edits)) ws.write(p, c);
    return { output: `edited ${Object.keys(edits).join(', ')}`, evidence: Object.keys(edits).map((p) => ({ kind: 'file-changed', detail: p })) };
  };
}

const writeNode = (id: string, scope: string[], extra: Partial<GraphSpec['nodes'][number]> = {}) => ({
  id,
  envelope: { writeScope: scope },
  contract: { diffWithinScope: true, noProtectedChanges: true },
  ...extra,
});

describe('runGraph with write nodes', () => {
  it('runs disjoint write nodes in parallel and records what each changed', async () => {
    const ws = fakeWorkspace();
    let active = 0;
    let maxActive = 0;
    const track = (inner: NodeExecutor): NodeExecutor => async (ctx) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        return await inner(ctx);
      } finally {
        active--;
      }
    };
    const spec: GraphSpec = { nodes: [writeNode('a', ['src/a/**']), writeNode('b', ['src/b/**'])] };
    const res = await runGraph(
      spec,
      { a: track(editor(ws, { 'src/a/x.js': '1' }, 30)), b: track(editor(ws, { 'src/b/y.js': '2' }, 30)) },
      { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges }
    );
    expect(res.status).toBe('completed');
    expect(res.nodes.a.writes).toEqual([{ path: 'src/a/x.js', hash: 'h:1' }]);
    expect(res.nodes.b.writes).toEqual([{ path: 'src/b/y.js', hash: 'h:2' }]);
    expect(maxActive).toBe(2); // ran in parallel
  });

  it('never runs two overlapping write scopes at the same time (serializes them)', async () => {
    const ws = fakeWorkspace();
    let active = 0;
    let maxActive = 0;
    const track = (inner: NodeExecutor): NodeExecutor => async (ctx) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        return await inner(ctx);
      } finally {
        active--;
      }
    };
    const spec: GraphSpec = { nodes: [writeNode('a', ['src/**']), writeNode('b', ['src/b/**']), { id: 'r' }] };
    expect(writeConflicts(spec)).toEqual([['a', 'b']]);
    const res = await runGraph(
      spec,
      {
        a: track(editor(ws, { 'src/a.js': '1' }, 20)),
        b: track(editor(ws, { 'src/b/y.js': '2' }, 20)),
        r: async () => ({ output: 'read' }),
      },
      { maxConcurrency: 3, hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges }
    );
    expect(res.status).toBe('completed');
    expect(maxActive).toBe(1);
  });

  it('fails a node whose edits leave its scope, after a bounded retry with the violations in context', async () => {
    const ws = fakeWorkspace();
    const seen: NodeRunContext[] = [];
    const spec: GraphSpec = { nodes: [writeNode('a', ['src/a/**'], { retry: { max: 5 } })] };
    const res = await runGraph(
      spec,
      {
        a: async (ctx) => {
          seen.push(ctx);
          return editor(ws, { 'src/other.js': 'x' }, 1)(ctx);
        },
      },
      { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges }
    );
    expect(res.status).toBe('failed');
    // retry.max 5 is capped at MAX_CONTRACT_RETRIES.
    expect(seen.length).toBe(1 + MAX_CONTRACT_RETRIES);
    expect(seen[1].attempt).toBe(2);
    expect(seen[1].previousViolations?.join(' ')).toMatch(/outside the write scope: src\/other.js/);
    expect(res.nodes.a.attempts).toBe(1 + MAX_CONTRACT_RETRIES);
    expect(res.nodes.a.writes?.map((w) => w.path)).toEqual(['src/other.js']);
  });

  it('a retry that fixes the contract succeeds', async () => {
    const ws = fakeWorkspace();
    const events: string[] = [];
    const spec: GraphSpec = {
      nodes: [
        {
          id: 'a',
          envelope: { writeScope: ['src/a/**'] },
          contract: { diffWithinScope: true, checks: ['tests'] },
          retry: { max: 1 },
        },
      ],
    };
    let testsPass = false;
    const res = await runGraph(
      spec,
      {
        a: async (ctx) => {
          if (ctx.attempt === 2) testsPass = true; // the fix
          return editor(ws, { 'src/a/x.js': String(ctx.attempt) }, 1)(ctx);
        },
      },
      {
        hashFiles: ws.hashFiles,
        workspaceChanges: ws.workspaceChanges,
        runChecks: async () => ({ ok: testsPass, failures: testsPass ? [] : ['tests: 1 failed'] }),
        emitEvent: (t) => events.push(t),
      }
    );
    expect(res.status).toBe('completed');
    expect(res.nodes.a.attempts).toBe(2);
    expect(events).toContain('graph:node_retry');
  });

  it('flags a change outside every declared scope (e.g. a command that wrote elsewhere)', async () => {
    const ws = fakeWorkspace();
    const spec: GraphSpec = { nodes: [writeNode('a', ['src/a/**'])] };
    const res = await runGraph(
      spec,
      {
        a: async () => {
          ws.write('src/a/x.js', '1');
          ws.write('package.json', 'sneaky'); // no evidence: a run_command did it
          return { output: 'ok', evidence: [{ kind: 'file-changed', detail: 'src/a/x.js' }] };
        },
      },
      { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges }
    );
    expect(res.status).toBe('failed');
    expect(res.nodes.a.error).toMatch(/outside every declared write scope.*package.json/);
  });

  it('pre-existing dirty files do not count against a node unless they change', async () => {
    const ws = fakeWorkspace({ 'notes.txt': 'mine' });
    ws.write('notes.txt', 'mine'); // dirty before the run
    const spec: GraphSpec = { nodes: [writeNode('a', ['src/a/**'])] };
    const res = await runGraph(spec, { a: editor(ws, { 'src/a/x.js': '1' }, 1) }, { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges });
    expect(res.status).toBe('completed');
  });

  it('runs checks only when no other node is editing, and launches no writer while checks run', async () => {
    const ws = fakeWorkspace();
    const log: string[] = [];
    const spec: GraphSpec = {
      nodes: [
        { id: 'a', envelope: { writeScope: ['src/a/**'] }, contract: { checks: ['tests'] } },
        { id: 'b', envelope: { writeScope: ['src/b/**'] } },
      ],
    };
    const res = await runGraph(
      spec,
      {
        a: async (ctx) => {
          log.push('a:edit');
          return editor(ws, { 'src/a/x.js': '1' }, 5)(ctx);
        },
        b: async (ctx) => {
          log.push('b:start');
          await wait(40);
          log.push('b:end');
          return editor(ws, { 'src/b/x.js': '1' }, 0)(ctx);
        },
      },
      {
        hashFiles: ws.hashFiles,
        workspaceChanges: ws.workspaceChanges,
        runChecks: async (): Promise<ChecksResult> => {
          log.push('checks');
          return { ok: true, failures: [] };
        },
      }
    );
    expect(res.status).toBe('completed');
    expect(log.indexOf('checks')).toBeGreaterThan(log.indexOf('b:end'));
  });

  it('refuses to run a graph with checks and no runChecks', async () => {
    await expect(runGraph({ nodes: [{ id: 'v', contract: { checks: ['tests'] } }] }, async () => ({ output: 'x' }))).rejects.toThrow(/runChecks/);
  });
});

describe('resume with write nodes', () => {
  const spec: GraphSpec = {
    nodes: [writeNode('a', ['src/a/**'], { contract: { diffWithinScope: true, checks: ['tests'] } }), { id: 'sink', dependsOn: ['a'] }],
  };

  async function firstRun(ws: ReturnType<typeof fakeWorkspace>): Promise<GraphCheckpoint> {
    let cp: GraphCheckpoint | undefined;
    await runGraph(
      spec,
      { a: editor(ws, { 'src/a/x.js': 'v1' }, 1), sink: async () => { throw new Error('crash'); } },
      { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges, runChecks: async () => ({ ok: true, failures: [] }), onCheckpoint: (c) => (cp = c) }
    );
    return cp!;
  }

  it('re-verifies a finished write node (hashes + checks) instead of re-running it', async () => {
    const ws = fakeWorkspace();
    const cp = await firstRun(ws);
    expect(cp.nodes.a.writes).toEqual([{ path: 'src/a/x.js', hash: 'h:v1' }]);
    let reran = 0;
    let checksRan = 0;
    const events: Array<[string, unknown]> = [];
    const res = await runGraph(
      spec,
      { a: async () => { reran++; return { output: 'again' }; }, sink: async () => ({ output: 'done' }) },
      {
        resumeFrom: cp,
        hashFiles: ws.hashFiles,
        workspaceChanges: ws.workspaceChanges,
        runChecks: async () => (checksRan++, { ok: true, failures: [] }),
        emitEvent: (t, p) => events.push([t, p]),
      }
    );
    expect(res.status).toBe('completed');
    expect(reran).toBe(0);
    expect(checksRan).toBe(1);
    expect(events.find(([t]) => t === 'graph:node_restored')?.[1]).toMatchObject({ id: 'a', reverified: true });
  });

  it('fails (does not re-run) a finished write node whose files changed since', async () => {
    const ws = fakeWorkspace();
    const cp = await firstRun(ws);
    ws.files.set('src/a/x.js', 'edited by hand');
    let reran = 0;
    const res = await runGraph(
      spec,
      { a: async () => { reran++; return { output: 'again' }; }, sink: async () => ({ output: 'done' }) },
      { resumeFrom: cp, hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges, runChecks: async () => ({ ok: true, failures: [] }) }
    );
    expect(reran).toBe(0);
    expect(res.status).toBe('failed');
    expect(res.nodes.a.state).toBe('failed');
    expect(res.nodes.a.error).toMatch(/different now.*src\/a\/x.js/);
    expect(res.nodes.sink.state).toBe('skipped');
  });

  it('re-runs an interrupted write node with the interrupted flag', async () => {
    const ws = fakeWorkspace();
    const cp: GraphCheckpoint = {
      version: 1,
      specFingerprint: (await import('../src/graph')).graphFingerprint(spec),
      nodes: { a: { id: 'a', state: 'running' }, sink: { id: 'sink', state: 'pending' } },
    };
    let ctxSeen: NodeRunContext | undefined;
    await runGraph(
      spec,
      { a: async (ctx) => { ctxSeen = ctx; return editor(ws, { 'src/a/x.js': '1' }, 1)(ctx); }, sink: async () => ({ output: 'ok' }) },
      { resumeFrom: cp, hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges, runChecks: async () => ({ ok: true, failures: [] }) }
    );
    expect(ctxSeen?.interrupted).toBe(true);
    expect(withAttemptNotes('do it', ctxSeen!)).toMatch(/interrupted in an earlier run/);
  });
});

describe('planner: write proposals', () => {
  const writes = { checks: ['tests', 'typecheck'] };
  const good = {
    kind: 'graph',
    reason: 'two independent modules',
    nodes: [
      { id: 'math', prompt: 'Make add() accept three numbers.', writes: ['src/math/**'] },
      { id: 'strings', prompt: 'Make upper() trim its input.', writes: ['src/strings/**'] },
      { id: 'verify', prompt: 'Run the tests.', dependsOn: ['math', 'strings'], readOnly: true, checks: ['tests'] },
    ],
  };
  const parse = (obj: unknown, limits = { writes }) => parseGraphProposal('```json\n' + JSON.stringify(obj) + '\n```', limits);

  it('the prompt offers writes only when the host does', () => {
    expect(buildPlannerPrompt('t')).toMatch(/Every node is read-only/);
    const p = buildPlannerPrompt('t', { writes });
    expect(p).toMatch(/"writes"/);
    expect(p).toMatch(/"tests", "typecheck"/);
    expect(p).toMatch(/never push, publish, tag, deploy/);
  });

  it('accepts a well-formed write graph and materializes scopes, contracts and retries', () => {
    const parsed = parse(good);
    expect(parsed.errors).toEqual([]);
    const { spec } = materializeProposal(parsed.proposal!, {
      makeExecutor: () => async () => ({ output: 'x' }),
      envelopeFor: (n) => ({ allowTools: n.writes ? ['read_file', 'write_file'] : ['read_file'] }),
    });
    const math = spec.nodes.find((n) => n.id === 'math')!;
    expect(math.envelope).toMatchObject({ allowTools: ['read_file', 'write_file'], writeScope: ['src/math/**'] });
    expect(math.envelope?.protectedPaths?.length).toBeGreaterThan(5);
    expect(math.contract).toMatchObject({
      diffWithinScope: true,
      noProtectedChanges: true,
      outputNonEmpty: true,
      requireEvidence: [{ kind: 'file-changed' }],
    });
    expect(math.retry).toEqual({ max: 1 });
    expect(spec.nodes.find((n) => n.id === 'verify')!.contract?.checks).toEqual(['tests']);
  });

  it('rejects writes when the host did not offer them', () => {
    const parsed = parseGraphProposal('```json\n' + JSON.stringify(good) + '\n```');
    expect(parsed.ok).toBe(false);
    expect(parsed.errors.join(' ')).toMatch(/read-only/);
  });

  it('rejects broad, escaping and gate-file scopes, unknown checks, and unverified writers', () => {
    const bad = (patch: (g: typeof good) => void) => {
      const g = JSON.parse(JSON.stringify(good));
      patch(g);
      return parse(g).errors.join(' | ');
    };
    expect(bad((g) => (g.nodes[0].writes = ['**']))).toMatch(/whole repository/);
    expect(bad((g) => (g.nodes[0].writes = ['../x/**']))).toMatch(/leaves the workspace/);
    expect(bad((g) => (g.nodes[0].writes = ['.github/workflows/**']))).toMatch(/gate files/);
    expect(bad((g) => (g.nodes[0].writes = ['vitest.config.ts']))).toMatch(/gate files/);
    expect(bad((g) => (g.nodes[2].checks = ['deploy']))).toMatch(/unknown checks/);
    expect(bad((g) => (g.nodes[2].dependsOn = ['math']))).toMatch(/"strings" has no verify node/);
    expect(bad((g) => ((g.nodes[0] as { readOnly?: boolean }).readOnly = true))).toMatch(/readOnly but declares writes/);
  });

  it('reports overlapping concurrent scopes for the host to show (they get serialized)', () => {
    const g = JSON.parse(JSON.stringify(good));
    g.nodes[1].writes = ['src/**'];
    const parsed = parse(g);
    expect(parsed.ok).toBe(true);
    expect(proposalWriteConflicts(parsed.proposal!.nodes!)).toEqual([['math', 'strings']]);
  });
});

describe('wrapLoopAsNode with a write scope', () => {
  it('refuses an out-of-scope edit unrun and records only landed edits as evidence', async () => {
    const written: string[] = [];
    const registry = createCoreToolRegistry();
    registry.register({
      name: 'write_file',
      description: 'w',
      parameters: [],
      execute: async (params: Record<string, string>) => {
        written.push(params.path);
        return { output: 'ok' };
      },
    } as never);
    let turn = 0;
    const chat: ChatFn = async function* () {
      turn++;
      if (turn === 1) yield '<tool_call>{"name":"write_file","params":{"path":"src/b/x.ts","content":"x"}}</tool_call>';
      else if (turn === 2) yield '<tool_call>{"name":"write_file","params":{"path":"src/a/y.ts","content":"y"}}</tool_call>';
      else yield 'Changed src/a/y.ts.';
    };
    const exec = wrapLoopAsNode(
      { registry, ctx: { workspaceRoot: ROOT } as unknown as ToolExecutionContext, chat, loopOptions: { maxIterations: 5 } },
      defaultNodePrompt('change a')
    );
    const out = await exec({
      nodeId: 'a',
      signal: new AbortController().signal,
      upstream: {},
      envelope: { allowTools: ['write_file'], writeScope: ['src/a/**'] },
    });
    expect(written).toEqual(['src/a/y.ts']);
    expect(out.evidence).toEqual([{ kind: 'file-changed', detail: 'src/a/y.ts' }]);
  });
});

describe('run view: write events', () => {
  it('folds write flag, checks, retries and changed files into the node view', () => {
    let v = emptyGraphRunView();
    v = reduceGraphEvent(v, 'graph:node_start', { id: 'a', label: 'a', write: true });
    expect(v.nodes[0]).toMatchObject({ write: true, readOnly: false, state: 'running' });
    v = reduceGraphEvent(v, 'graph:node_checks', { id: 'a', checks: ['tests'] });
    expect(v.nodes[0].checking).toBe(true);
    v = reduceGraphEvent(v, 'graph:node_retry', { id: 'a', attempt: 2, violations: ['check failed: tests'] });
    expect(v.nodes[0]).toMatchObject({ attempts: 2, checking: false, contractViolations: ['check failed: tests'] });
    v = reduceGraphEvent(v, 'graph:node_result', { id: 'a', state: 'done', writes: [{ path: 'src/a.ts', hash: 'h' }], attempts: 2 });
    expect(v.nodes[0]).toMatchObject({ state: 'done', writes: [{ path: 'src/a.ts', hash: 'h' }], attempts: 2 });
  });
});

describe('write scope uses the shared canonical path (2026-12-07)', () => {
  const call = (path: string) => ({ name: 'write_file', params: { path, content: 'x' } });
  it('spellings of a protected gate file are refused', () => {
    for (const p of ['./.github/workflows/ci.yml', 'src/../.github/workflows/ci.yml', '.github\\workflows\\ci.yml']) {
      expect(checkWriteScope(call(p), ['src/**'], DEFAULT_PROTECTED_PATHS, '/w').allow, p).toBe(false);
    }
  });
  it('mixed case of a protected file is refused on a case-insensitive filesystem', () => {
    const v = checkWriteScope(call('.GitHub/Workflows/ci.yml'), ['.GitHub/**'], DEFAULT_PROTECTED_PATHS, '/w', { caseInsensitive: true });
    expect(v.allow).toBe(false);
    expect(v.reason).toMatch(/gate/);
  });
  it('a symlink inside the scope that points at a protected path is refused', () => {
    const fsOps = {
      lstat: (p: string) => (p === '/w' || p === '/w/src' || p === '/w/.github' ? ('dir' as const) : p === '/w/src/wf' ? ('symlink' as const) : null),
      readlink: (p: string) => (p === '/w/src/wf' ? '../.github/workflows' : null)
    };
    const v = checkWriteScope(call('src/wf/ci.yml'), ['src/**'], DEFAULT_PROTECTED_PATHS, '/w', { fs: fsOps });
    expect(v.allow).toBe(false);
    expect(v.reason).toMatch(/\.github\/workflows\/ci\.yml/);
  });
  it('a symlink out of the workspace is outside', () => {
    const fsOps = {
      lstat: (p: string) => (p === '/w' || p === '/w/src' ? ('dir' as const) : p === '/w/src/out' ? ('symlink' as const) : null),
      readlink: (p: string) => (p === '/w/src/out' ? '/etc' : null)
    };
    const v = checkWriteScope(call('src/out/passwd'), ['src/**'], DEFAULT_PROTECTED_PATHS, '/w', { fs: fsOps });
    expect(v.allow).toBe(false);
    expect(v.reason).toMatch(/outside the workspace/);
  });
});

describe('checks whose tool is missing: unverified, not failed', () => {
  const missingGo = async (): Promise<ChecksResult> => ({ ok: false, failures: [], unavailable: ['tests: `go` is not installed where checks run'] });

  it('the node ends unverified (no retry), dependents skip, the run is unverified', async () => {
    const ws = fakeWorkspace();
    let runs = 0;
    const events: string[] = [];
    const spec: GraphSpec = {
      nodes: [
        { id: 'a', envelope: { writeScope: ['src/a/**'] }, contract: { checks: ['tests'] }, retry: { max: 2 } },
        { id: 'after', dependsOn: ['a'] },
      ],
    };
    const res = await runGraph(
      spec,
      { a: async (ctx) => (runs++, editor(ws, { 'src/a/x.js': '1' }, 1)(ctx)), after: async () => ({ output: 'x' }) },
      { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges, runChecks: missingGo, emitEvent: (t) => events.push(t) }
    );
    expect(runs).toBe(1);
    expect(res.status).toBe('unverified');
    expect(res.nodes.a.state).toBe('unverified');
    expect(res.nodes.a.unverified?.[0]).toMatch(/go/);
    expect(res.nodes.a.writes?.[0].path).toBe('src/a/x.js');
    expect(res.nodes.after.state).toBe('skipped');
    expect(events).toContain('graph:node_unverified');
    expect(events).not.toContain('graph:node_retry');
  });

  it('a real failure next to a missing tool is still a failure', async () => {
    const ws = fakeWorkspace();
    const res = await runGraph(
      { nodes: [{ id: 'v', contract: { checks: ['tests', 'lint'] } }] },
      { v: async () => ({ output: 'ok' }) },
      {
        hashFiles: ws.hashFiles,
        runChecks: async () => ({ ok: false, failures: ['lint: 2 errors'], unavailable: ['tests: go missing'] }),
      }
    );
    expect(res.status).toBe('failed');
    expect(res.nodes.v.error).toMatch(/lint: 2 errors.*could not run: tests/);
  });

  it('on resume an unverified node checks again; a toolchain installed since makes it done', async () => {
    const ws = fakeWorkspace();
    const spec: GraphSpec = { nodes: [writeNode('a', ['src/a/**']), { id: 'v', dependsOn: ['a'], contract: { checks: ['tests'] } }] };
    let cp: GraphCheckpoint | undefined;
    const first = await runGraph(
      spec,
      { a: editor(ws, { 'src/a/x.js': '1' }, 1), v: async () => ({ output: 'checks' }) },
      { hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges, runChecks: missingGo, onCheckpoint: (c) => (cp = c) }
    );
    expect(first.status).toBe('unverified');
    const second = await runGraph(
      spec,
      { a: async () => ({ output: 'should not re-run' }), v: async () => ({ output: 'checks' }) },
      { resumeFrom: cp, hashFiles: ws.hashFiles, workspaceChanges: ws.workspaceChanges, runChecks: async () => ({ ok: true, failures: [] }) }
    );
    expect(second.status).toBe('completed');
    expect(second.nodes.a.output).toBe('edited src/a/x.js');
  });

  it('the run view shows it', () => {
    let v = emptyGraphRunView();
    v = reduceGraphEvent(v, 'graph:node_unverified', { id: 'v', unavailable: ['tests: go missing'] });
    expect(v.nodes[0]).toMatchObject({ state: 'unverified', error: 'not verified: tests: go missing' });
    v = reduceGraphEvent(v, 'graph:done', { status: 'unverified' });
    expect(v.status).toBe('unverified');
  });
});
