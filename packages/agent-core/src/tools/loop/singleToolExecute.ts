/**
 * Per-tool execution closure for ToolUseLoop.runWithMessages.
 *
 * The dispatcher takes one ParsedToolCall and runs it end-to-end:
 *
 *  - Look up the tool in the registry. Unknown tool → error result.
 *  - Consult the per-turn outcome ledger before repeating a mutation cycle.
 *  - Run the host's `beforeToolExecute` gate. Blocked → error result.
 *  - Execute the tool. On success: bump the success-only edit counter
 *    via `onEditToolSucceeded()` for file-editing tools, and record the
 *    touched file (normalized to basename) in `filesReadThisTurn` /
 *    `filesWrittenThisTurn`. On exception: catch + emit `tool_error`.
 *  - Emit `tool_execute` before invocation and `tool_result` (with a
 *    redacted output snippet) after.
 *
 * The factory captures all the per-turn deps in a closure and returns
 * a single async function. Mutable turn-state — `progressLedger`,
 * `filesReadThisTurn`, `filesWrittenThisTurn` — is passed by reference
 * so the dispatcher mutates the same objects the orchestrator (and the
 * loop's detector pipeline) read.
 *
 * The success-only edit counter (`editToolsInvoked` in the orchestrator)
 * has multiple downstream readers (false-completion detector, wrap-up
 * template chooser), so it's routed through `onEditToolSucceeded` rather
 * than incremented directly here.
 */
import type { ParsedToolCall } from '../tool-use-parser';
import type { ToolExecutionContext, ToolResult } from '../tool-types';
import type { ToolRegistry } from '../tool-registry';
import { applySecretRedactionIfEnabled } from '../tool-use-parser';
import { unknownToolMessage } from './toolNameSuggest';
import { MUTATING_FILE_TOOLS } from './parallelExecute';
import { IDENTICAL_REPEAT_LIMIT, isObservationPoll, type ToolProgressLedger } from './toolProgress';

/**
 * Short, redacted label for a call, for messages the model reads ("you
 * already ran run_command `git add a.txt`"). Never used for events: those
 * carry only the tool name.
 */
export function describeToolCall(name: string, params: Record<string, unknown>): string {
  const text = (value: unknown): string => {
    if (Array.isArray(value)) {return value.map((item) => String(item)).join(' ');}
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {return parsed.map((item) => String(item)).join(' ');}
        } catch { /* plain text */ }
      }
      return trimmed;
    }
    return value === undefined || value === null ? '' : String(value);
  };
  let target: string;
  if (name === 'run_command' || name === 'watch_command') {
    target = [text(params.cmd ?? params.command), text(params.args)].filter(Boolean).join(' ');
  } else {
    target = text(params.path ?? params.pattern ?? params.query ?? params.url ?? params.cmd ?? params.command ?? '');
  }
  target = target.replace(/\s+/g, ' ').trim();
  if (target.length > 120) {target = `${target.slice(0, 117)}…`;}
  target = applySecretRedactionIfEnabled(target).replace(/`/g, "'");
  return target ? `${name} \`${target}\`` : name;
}


export type DispatchEmit = (type: string, payload?: unknown) => void;
export type BeforeToolExecuteFn = (
  call: { name: string; params: Record<string, string> }
) => Promise<{ allow: boolean; reason?: string }> | { allow: boolean; reason?: string };

export interface ToolDispatchDeps {
  registry: ToolRegistry;
  ctx: ToolExecutionContext;
  beforeToolExecute: BeforeToolExecuteFn;
  emit: DispatchEmit;
  /** Bounded outcome ledger shared by every dispatcher in this turn. */
  progressLedger: ToolProgressLedger;
  /** Mutable set of basenames read this turn (used by false-completion detector). */
  filesReadThisTurn: Set<string>;
  /** Mutable set of basenames written this turn. */
  filesWrittenThisTurn: Set<string>;
  /** Predicate identifying file-editing tools (write/apply_edit/replace_range). */
  isFileEditTool: (name: string) => boolean;
  /** Called once per successful file-editing tool result. Hosts use this
   * to bump the `editToolsInvoked` counter that gates false-completion
   * nudges and wrap-up template selection. */
  onEditToolSucceeded: () => void;
}

export type ToolDispatchResult = {
  name: string;
  output: string;
  isError?: boolean;
  /** Evidence for loop control; never inferred from output prose. */
  progress?: boolean;
  repeatBlocked?: boolean;
  /** Set with repeatBlocked when the refusal was for an identical repeat:
   * the redacted label of the call (see describeToolCall). */
  repeatedCall?: string;
  polling?: boolean;
  /** Carried through from ToolResult: pictures for the results message. */
  images?: string[];
  /** Carried through from ToolResult: where the output came from (the envelope's origin attribute). */
  origin?: string;
};

export function createToolDispatcher(deps: ToolDispatchDeps): (tc: ParsedToolCall) => Promise<ToolDispatchResult> {
  const {
    registry,
    ctx,
    beforeToolExecute,
    emit,
    progressLedger,
    filesReadThisTurn,
    filesWrittenThisTurn,
    isFileEditTool,
    onEditToolSucceeded
  } = deps;

  return async function dispatchOne(tc: ParsedToolCall): Promise<ToolDispatchResult> {
    let tool = registry.get(tc.name);
    // Name the model actually reached for stays `tc.name`; `resolvedName` is
    // what we run and report the result under (they differ only on an
    // auto-corrected bare MCP name).
    let resolvedName = tc.name;
    if (!tool) {
      // MCP tools register namespaced (`<server>.<tool>`), but models call the
      // bare name the server advertises — `listMessages`, not
      // `burtson-labs.listMessages`. A suggestion error wasn't enough: models
      // ignored it and burned 3+ iterations re-deriving the namespace before
      // getting it right (observed live on bandit-core-2). When exactly ONE
      // registered tool ends in the bare name, just run THAT — the retry loop
      // collapses to zero. Only auto-correct on an UNAMBIGUOUS match; if two
      // servers expose the same bare name we can't guess which, so we fall
      // through to the suggestion error and let the model disambiguate.
      const wanted = tc.name.toLowerCase();
      const matches = registry.getAll()
        .map((t) => t.name)
        .filter((n) => {
          const lower = n.toLowerCase();
          return lower.endsWith(`.${wanted}`) || lower.endsWith(`__${wanted}`);
        });
      if (matches.length === 1) {
        resolvedName = matches[0];
        tool = registry.get(resolvedName);
        emit('tool_loop:tool_name_autocorrected', { from: tc.name, to: resolvedName });
      }
    }
    const polling = isObservationPoll(resolvedName, tc.params);
    const mutation = !polling && resolvedName !== 'todo_write' && (MUTATING_FILE_TOOLS.has(resolvedName) || tool?.risk?.readOnly === false);
    const key = progressLedger.key(resolvedName, tc.params);
    const finish = (result: ToolDispatchResult, outcome: 'success' | 'error' | 'denied' | 'repeat'): ToolDispatchResult => {
      const progress = progressLedger.record(key, mutation, outcome, result.output, result.images)
        && resolvedName !== 'todo_write';
      // Ran again and came back identical to the last runs of the same call
      // (HF-006): keep the real result, but report the repeat by name so the
      // loop's recovery step fires now rather than after the no-progress limit.
      if (outcome === 'success' && !polling && resolvedName !== 'todo_write' && progressLedger.identicalRun(key)) {
        progressLedger.repeatObserved = true;
        emit('tool_loop:repeat_breaker', { name: resolvedName, reason: 'identical' });
        const label = describeToolCall(resolvedName, tc.params);
        return {
          ...result,
          output: `${result.output}${result.output ? '\n\n' : ''}[Loop detected: ${label} has now returned this same result ${IDENTICAL_REPEAT_LIMIT + 1} times in a row with nothing else in between. `
            + 'Running it again will not change anything; if it succeeded, that step is done. Do not send this call again. '
            + 'Take the next different step, or answer with what is known.]',
          repeatBlocked: true,
          repeatedCall: label,
          progress,
          polling
        };
      }
      return { ...result, progress, polling };
    };
    if (progressLedger.shouldBlock(key, mutation, resolvedName === 'todo_write', polling)) {
      // Never emit full keys: params can contain credentials or image bytes.
      emit('tool_loop:repeat_breaker', { name: resolvedName, reason: progressLedger.lastBlockReason });
      if (progressLedger.lastBlockReason === 'identical') {
        const label = describeToolCall(resolvedName, tc.params);
        return finish({
          name: resolvedName,
          output: `Loop detected: ${label} already returned the same result ${IDENTICAL_REPEAT_LIMIT + 1} times in a row, so it was not run again. `
            + 'Its earlier result above still stands (if it succeeded, that step is done). Do not send this call again. '
            + 'Take the next different step, or answer with what is known.',
          isError: true,
          repeatBlocked: true,
          repeatedCall: label
        }, 'repeat');
      }
      return finish({
        name: resolvedName,
        output: 'Loop detected: this call repeats a completed mutation cycle, unchanged plan or exhausted failed action. It was not executed. Inspect the existing results and choose a materially different approach, or report what remains unresolved. Do not bypass a permission denial.',
        isError: true,
        repeatBlocked: true
      }, 'repeat');
    }
    if (!tool) {
      emit('tool_loop:tool_not_found', { name: tc.name });
      const wanted = tc.name.toLowerCase();
      const suggestions = registry.getAll()
        .map((t) => t.name)
        .filter((n) => {
          const lower = n.toLowerCase();
          return lower.endsWith(`.${wanted}`) || lower.endsWith(`__${wanted}`);
        })
        .slice(0, 3);
      if (suggestions.length > 0) {
        const hint = ` Did you mean ${suggestions.map((s) => `"${s}"`).join(' or ')}? MCP tools must be called with their server prefix.`;
        return finish({ name: tc.name, output: `Error: tool "${tc.name}" is not registered.${hint}`, isError: true }, 'error');
      }
      // Not an MCP bare name: point at the registered tool that does the job
      // (`edit_file` → `apply_edit`) instead of a dead end the model reads as
      // "this environment can't edit". See toolNameSuggest.ts.
      return finish({
        name: tc.name,
        output: unknownToolMessage(tc.name, registry.getAll().map((t) => t.name)),
        isError: true
      }, 'error');
    }
    // Also surface the RAW tool_call block (first 400 chars) so
    // observers can diagnose parser-edge cases. When a param
    // extraction goes wrong (unknown wrapper key, nested array,
    // etc.) the isError result is the symptom; the raw block is
    // the evidence. Without it, debugging an empty-params call
    // requires re-running with extra instrumentation.
    //
    // NOTE: the edit-tool counter is incremented inside the try
    // block below, AFTER the result returns and only when
    // `!result.isError`. Counting attempts (which an earlier
    // version did at this point) made the false-completion
    // detector blind to the worst variant of the hallucination:
    // model fires 8 apply_edits, every single one fails with
    // "find not found", model produces a confident "I have
    // fixed the bug" summary. The counter said 8, the detector
    // saw a non-zero count, the user read the lie. Observed
    // 2026-05-01 on the bandit website's plans.tsx grid bug.
    // Report and gate under `resolvedName` — the tool that actually runs — so
    // the permission gate matches server-scoped rules and the model sees the
    // result under the correct namespaced name (which teaches it the name for
    // next time). These equal `tc.name` unless a bare MCP name was corrected.
    emit('tool_loop:tool_execute', {
      name: resolvedName,
      params: tc.params,
      rawSnippet: tc.raw.slice(0, 400)
    });
    const gate = await beforeToolExecute({ name: resolvedName, params: tc.params });
    if (!gate.allow) {
      const reason = gate.reason ?? 'blocked by pre-execute guard';
      emit('tool_loop:tool_blocked', { name: resolvedName, reason });
      return finish({ name: resolvedName, output: `Blocked: ${reason}`, isError: true }, 'denied');
    }
    try {
      const result: ToolResult = await tool.execute(tc.params, ctx);
      // Only count edits that actually landed. A `find`-not-found
      // or schema-rejected edit returns isError:true and changed
      // nothing on disk; counting it would let the false-
      // completion detector wave through "I have fixed the bug"
      // claims that are false.
      const normalizeFilePath = (raw: unknown): string | null => {
        if (typeof raw !== 'string' || !raw) {return null;}
        // Use basename so `src/App.jsx` and `~/proj/src/App.jsx`
        // collide — the user's goal text typically uses the bare
        // filename so a basename comparison is the most forgiving
        // way to ask "did we touch the file the user named?".
        const parts = raw.split(/[/\\]/);
        return parts[parts.length - 1].toLowerCase();
      };
      if (isFileEditTool(tc.name) && !result.isError) {
        onEditToolSucceeded();
        const p = (tc.params as Record<string, unknown>)?.path;
        const norm = normalizeFilePath(p);
        if (norm) {filesWrittenThisTurn.add(norm);}
      }
      if (tc.name === 'read_file' && !result.isError) {
        const p = (tc.params as Record<string, unknown>)?.path;
        const norm = normalizeFilePath(p);
        if (norm) {filesReadThisTurn.add(norm);}
      }
      // Include a short output snippet in the event — critical for
      // downstream observers (eval runner, turn log) to know WHY
      // a tool errored rather than just THAT it did. Capped so long
      // successful results don't flood the event bus.
      //
      // outputSnippet is rendered to the host UI (tool
      // cards in the extension, dim recap in the CLI). Redact
      // before emitting so the user's terminal scrollback doesn't
      // capture raw secrets even when the model's context
      // already has the redacted version. The model-facing path
      // goes through buildToolResultsMessage → formatToolResult,
      // which already applies the same redactor at the parser
      // boundary, so both paths converge on the same masked text.
      const images = Array.isArray(result.images) && result.images.length > 0 ? result.images : undefined;
      emit('tool_loop:tool_result', {
        name: resolvedName,
        isError: result.isError,
        outputLength: result.output.length,
        outputSnippet: applySecretRedactionIfEnabled(result.output.slice(0, 280)),
        // Provenance and attachments ride along for turn logs and cards; the
        // image bytes themselves stay out of the event (they can be megabytes).
        ...(result.origin ? { origin: result.origin } : {}),
        ...(images ? { imageCount: images.length } : {})
      });
      return finish({
        name: resolvedName,
        output: result.output,
        isError: result.isError,
        ...(images ? { images } : {}),
        ...(result.origin ? { origin: result.origin } : {})
      }, result.isError ? 'error' : 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emit('tool_loop:tool_error', { name: resolvedName, error: msg });
      return finish({ name: resolvedName, output: `Error executing tool "${resolvedName}": ${msg}`, isError: true }, 'error');
    }
  };
}
