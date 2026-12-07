/**
 * Phase 2 plumbing: run one ToolUseLoop turn as a graph node — the loop is
 * wrapped, never rewritten. Each execution builds a FRESH loop + conversation;
 * cross-node context flows explicitly through upstream outputs folded into the
 * node's prompt (no shared hidden state between nodes, which is what makes a
 * graph inspectable and retryable per-node later).
 */
import { createToolUseLoop, type ToolUseLoopOptions } from '../tools/tool-use-loop';
import type { ChatFn, ToolExecutionContext } from '../tools/tool-types';
import type { ToolRegistry } from '../tools/tool-registry';
import type { EvidenceItem, NodeExecutor, NodeRunContext, NodeUsage } from './types';
import { composeGates, envelopeGate } from './envelopes';
import type { PathCanonOptions } from '../security/pathCanon';
import { EDIT_TOOLS, editTargets } from './writes';
import { coverageGaps, coverageRetryPrompt, type CoverageGap, type CoverageOptions } from './coverage';

export interface LoopNodeDeps {
  registry: ToolRegistry;
  ctx: ToolExecutionContext;
  /** ChatFn shared by every execution of this node. Provide exactly one of
   *  `chat` / `chatFactory`. */
  chat?: ChatFn;
  /** Builds a fresh ChatFn per node execution (per-node provider/model).
   *  Receives the node's run context, so a host can honor `ctx.model`. */
  chatFactory?: (nodeCtx: NodeRunContext) => ChatFn | Promise<ChatFn>;
  /** Per-node loop option overrides (e.g. nativeTools for the node's model),
   *  merged over `loopOptions`. */
  loopOptionsFor?: (nodeCtx: NodeRunContext) => Partial<ToolUseLoopOptions> | undefined;
  systemPrompt?: string;
  /** Forwarded into the loop (beforeToolExecute gate, emitEvent, budgets…).
   *  The graph run's AbortSignal is injected automatically. */
  loopOptions?: ToolUseLoopOptions;
  /**
   * Coverage check for a step that combines upstream results (coverage.ts):
   * when its answer leaves out most of what an upstream step found, the step
   * runs again, at most `maxRetries` times (default 1), told which findings
   * are missing. Only applies to executions that have upstream results.
   */
  coverage?: CoverageOptions & { maxRetries?: number };
  /** How the host canonicalises paths for the write-scope gate: pass `fs`
   *  (host-kit nodePathFs) to resolve symlinks, and `caseInsensitive` on
   *  macOS/Windows (security/pathCanon.ts). */
  pathCanon?: Omit<PathCanonOptions, 'workspaceRoot'>;
}

/**
 * Build the node's prompt. Default folds each upstream node's summary/output
 * under a heading so the model sees exactly what earlier nodes produced.
 */
export type NodePromptBuilder = (ctx: NodeRunContext) => string;

/** Characters of each upstream result folded into a dependent node's prompt. */
export const UPSTREAM_CHARS = 8000;

export function defaultNodePrompt(base: string): NodePromptBuilder {
  return (ctx) => {
    const upstreamIds = Object.keys(ctx.upstream);
    if (upstreamIds.length === 0) return base;
    const sections = upstreamIds.map((id) => {
      const r = ctx.upstream[id];
      // The node's OUTPUT, not its summary: a loop node's summary is the first
      // 200 characters of its answer (a UI line), so preferring it handed every
      // synthesis node a few lines of each upstream result and the synthesis
      // dropped whatever came after them. Summary only when there is no output.
      const full =
        typeof r.output === 'string'
          ? r.output
          : r.output === undefined || r.output === null
            ? (r.summary ?? '')
            : JSON.stringify(r.output);
      const body =
        full.length > UPSTREAM_CHARS
          ? `${full.slice(0, UPSTREAM_CHARS)}\n…(${full.length - UPSTREAM_CHARS} more characters not shown)`
          : full;
      return `### Result of "${id}"\n${body}`;
    });
    return `${base}\n\n## Upstream results\n\n${sections.join('\n\n')}`;
  };
}

/** Wrap one loop run as a NodeExecutor. */
export function wrapLoopAsNode(deps: LoopNodeDeps, buildPrompt: NodePromptBuilder): NodeExecutor {
  if (!deps.chat && !deps.chatFactory) {
    throw new Error('wrapLoopAsNode: provide chat or chatFactory');
  }
  return async (nodeCtx) => {
    const baseChat = deps.chatFactory ? await deps.chatFactory(nodeCtx) : deps.chat!;
    // Per-step usage, counted as the loop's own turn log counts it: every
    // message sent (plus the tool schemas) and every character streamed back.
    // Providers do not report tokens through ChatFn, so hosts estimate from
    // characters, the same way for graph steps and normal turns.
    const usage: NodeUsage = { modelCalls: 0, promptChars: 0, completionChars: 0 };
    const chat: ChatFn = async function* (messages, tools, options) {
      usage.modelCalls += 1;
      usage.promptChars +=
        messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content ?? '').length), 0) +
        (tools ? JSON.stringify(tools).length : 0);
      for await (const chunk of baseChat(messages, tools, options)) {
        usage.completionChars += chunk.length;
        yield chunk;
      }
    };
    const loopOptions: ToolUseLoopOptions = { ...(deps.loopOptions ?? {}), ...(deps.loopOptionsFor?.(nodeCtx) ?? {}) };
    // Auto-evidence: successful edit-tool results become 'file-changed'
    // evidence without the executor author doing anything — so a contract
    // like requireEvidence:[{kind:'file-changed'}] works out of the box.
    // The caller's own emitEvent (if any) still sees every event.
    // Targets queue per tool name (FIFO), filled when the gate ALLOWS an edit
    // (a refused call never reaches the queue) and drained by its result: a
    // node may run two edits of the same tool in one batch, and apply_patch
    // names its files in the patch.
    const evidence: EvidenceItem[] = [];
    const pendingTargets = new Map<string, string[][]>();
    const callerEmit = loopOptions.emitEvent;
    const emitEvent = (type: string, payload?: unknown): void => {
      const p = (payload ?? {}) as { name?: string; isError?: boolean };
      if (type === 'tool_loop:tool_result' && p.name && EDIT_TOOLS.has(p.name)) {
        const targets = pendingTargets.get(p.name)?.shift() ?? [];
        if (!p.isError) {
          if (targets.length === 0) evidence.push({ kind: 'file-changed' });
          for (const t of targets) evidence.push({ kind: 'file-changed', detail: t });
        }
      }
      callerEmit?.(type, payload);
    };
    // Phase 6: the node's envelope (from its spec, threaded via NodeRunContext)
    // composes with any host-injected gate — envelope first, host policy
    // second, first deny wins. The envelope can only narrow, never widen.
    const composed = composeGates(
      envelopeGate(nodeCtx.envelope, { workspaceRoot: deps.ctx.workspaceRoot, pathCanon: deps.pathCanon }),
      loopOptions.beforeToolExecute
    );
    const gate: typeof composed = async (call) => {
      const verdict = await composed(call);
      if (verdict.allow && EDIT_TOOLS.has(call.name)) {
        const queue = pendingTargets.get(call.name) ?? [];
        queue.push(editTargets(call) ?? []);
        pendingTargets.set(call.name, queue);
      }
      return verdict;
    };
    const runOnce = async (prompt: string): Promise<string> => {
      const loop = createToolUseLoop(deps.registry, deps.ctx, {
        ...loopOptions,
        beforeToolExecute: gate,
        emitEvent,
        signal: nodeCtx.signal,
      });
      const result = await loop.run(prompt, chat, deps.systemPrompt);
      if (result.cancelled) {
        throw new Error('node cancelled');
      }
      return result.finalResponse;
    };
    const prompt = withAttemptNotes(buildPrompt(nodeCtx), nodeCtx);
    let output = await runOnce(prompt);

    // Bounded coverage retry for combining steps: keep the attempt with the
    // fewest gaps, so a retry can never make the answer worse by this measure.
    if (deps.coverage && Object.keys(nodeCtx.upstream).length > 0) {
      let gaps: CoverageGap[] = coverageGaps(output, nodeCtx.upstream, deps.coverage);
      const maxRetries = Math.max(0, deps.coverage.maxRetries ?? 1);
      for (let attempt = 0; attempt < maxRetries && gaps.length > 0; attempt++) {
        callerEmit?.('graph:node_coverage_retry', { id: nodeCtx.nodeId, attempt: attempt + 1, gaps });
        evidence.push({ kind: 'coverage-retry', detail: gaps.map((g) => g.nodeId).join(', '), data: gaps });
        const retried = await runOnce(`${prompt}\n\n${coverageRetryPrompt(output, gaps)}`);
        const retriedGaps = coverageGaps(retried, nodeCtx.upstream, deps.coverage);
        if (retriedGaps.length < gaps.length && retried.trim()) {
          output = retried;
          gaps = retriedGaps;
        }
      }
      if (gaps.length > 0) {
        evidence.push({ kind: 'coverage-gap', detail: gaps.map((g) => g.nodeId).join(', '), data: gaps });
      }
    }
    return {
      output,
      summary: output.slice(0, 200),
      evidence,
      usage,
    };
  };
}

/**
 * What a re-run node must know: its previous attempt broke its contract (and
 * why), or the run it belongs to died while it was working. Its files may
 * already hold that earlier work — it must look before it changes anything.
 */
export function withAttemptNotes(prompt: string, ctx: NodeRunContext): string {
  const notes: string[] = [];
  if (ctx.previousViolations?.length) {
    notes.push(
      `## Your previous attempt did not meet this node's contract (attempt ${ctx.attempt ?? 2})\n` +
        ctx.previousViolations.map((v) => `- ${v.slice(0, 2000)}`).join('\n') +
        '\nYour earlier changes are still in the files. Read them, fix what the contract reports, and stay inside your write scope.'
    );
  }
  if (ctx.interrupted) {
    notes.push(
      '## This node was interrupted in an earlier run\nFiles in your write scope may already contain part of that work. Read them before changing anything; do not apply the same change twice.'
    );
  }
  return notes.length ? `${prompt}\n\n${notes.join('\n\n')}` : prompt;
}
