<div align="center">
  <a href="https://burtson.ai">
    <picture>
      <img src="https://cdn.burtson.ai/logos/burtson-labs-logo.png" alt="Burtson Labs" width="200" style="width: 200px !important; max-width: 200px !important; height: auto; display: inline-block;" />
    </picture>
  </a>

  # @burtson-labs/agent-core

  **Core reasoning and planning engine for the Bandit Agent Framework.**

  Owns the `ToolUseLoop` — the iteration controller that drives every Bandit agent run, parent or subagent, in both the VS Code extension and the CLI host.
</div>

---

## <img src="https://icons.burtson.ai/svg-accent/download.svg" width="22" align="absmiddle"> Install

```bash
pnpm add @burtson-labs/agent-core
```

## <img src="https://icons.burtson.ai/svg-accent/zap.svg" width="22" align="absmiddle"> Quick start

`agent-core` is provider-agnostic — pair it with a provider client (`@burtson-labs/agent-adapters-provider` wraps Ollama, OpenAI-compatible endpoints, and the hosted Bandit gateway) and a host-side tool set (`@burtson-labs/host-kit` ships the extras the CLI and extension use). The minimal shape:

```ts
import { createAgentRuntime } from "@burtson-labs/agent-core";

const runtime = createAgentRuntime({
  providerClient,                    // satisfies ProviderClient
  systemPrompt: "You are a helpful coding agent.",
  tools: [/* built-ins + your own */]
});

const plan = await runtime.plan("Summarize this repo");
const result = await runtime.execute();
const report = await runtime.report();
```

The host wires up streaming + auth on the provider; the loop owns iteration, retry/fallback, compaction, output-budget serialization, and the detector contract.

Tool progress is based on completed outcomes. A per-turn ledger retains the last 24 calls with full, canonically ordered parameters. Two repetitions of a mutation sequence (up to six distinct steps) block the next repetition, including alternating edits whose outputs keep changing. Distinct intervening mutations break that pattern. Failed or denied calls get at most three actual attempts with the same parameters; permission checks still apply to every execution.

The ledger is bounded by entry count, not total bytes: parameter keys and text results remain exact. Screenshot comparisons retain only full-content fingerprints, so the guard does not keep old image bytes alive after history compaction. These fingerprints are progress hints, not security or identity checks.

When the model ends a turn while its last `todo_write` plan still has pending or in-progress items, the loop asks once for the plan's true status before accepting the answer. It never marks items done itself; if the model only updates the plan, the answer it already gave remains the final response. Hosts whose `todo_write` merges partial updates into a stored list pass `getPlanItems` so the check reads the stored plan.

Repeated reads remain available so changed results can supply new evidence. When the same call (any tool, `run_command` included) succeeds three times in a row with the same result and nothing else in between, the third result is reported to the model as a repeat that names the call, and a fourth identical call is refused without running; re-runs after another call (such as an edit) or whose output changed are unaffected. Known task/status polling and bounded watches remain governed by the existing tool, time and iteration limits. Unchanged results, denied/failed actions and plan-only updates cannot earn an iteration extension. A detected repeat or six non-poll rounds without progress allows one corrective step; continued failure stops with an explicitly incomplete response and retains the completed message/result pairs through the host's checkpoint hook.

### Graph turns in any host

`runGraphTurn({ task, host, policy, emitEvent, onRecord, resume, signal })` runs one graph turn the same way in the CLI, the IDE, Desktop or a cloud runner. The host supplies its chat factory, tool registry, permission gate and read-only tool list; the function asks the model for a plan, applies the org's `graph` policy, runs the nodes and returns the sinks' answer. Any outcome other than `ran` (`not-graph`, `rejected`, `disabled`) means "run this turn normally". Every event carries `runId`: `graph:planning`, `graph:not_graph`, `graph:plan` (nodes and dependencies), `graph:policy`, the scheduler's node events, `graph:node_result` (output, evidence, contract violations) and `graph:done`. `onRecord` receives a `GraphRunRecord` after every node settles — the same shape as the CLI's `.bandit/graph-run.json` — and passing it back as `resume` restores finished nodes and re-runs the rest.

Policy (`resolveGraphLimits`, `graphPolicyViolations`): in `watch` mode nothing changes and every rule a run would break is reported; in `enforce` mode (also the default when `mode` is absent) a disabled policy stops routing, the node cap goes to the planner, concurrency is clamped and write-capable nodes lose their extra tools. A policy can only tighten the host defaults (6 nodes, 2 at once).

### Typical pairings

| You need | Add |
|---|---|
| LLM provider (Ollama / OpenAI / cloud) | [`@burtson-labs/agent-adapters-provider`](https://www.npmjs.com/package/@burtson-labs/agent-adapters-provider) |
| Run on Node (shell + filesystem) | [`@burtson-labs/agent-adapters-node`](https://www.npmjs.com/package/@burtson-labs/agent-adapters-node) |
| Run in the browser | [`@burtson-labs/agent-adapters-web`](https://www.npmjs.com/package/@burtson-labs/agent-adapters-web) |
| Run inside a VS Code extension | [`@burtson-labs/agent-adapters-vscode`](https://www.npmjs.com/package/@burtson-labs/agent-adapters-vscode) |
| Run from a GitHub Action | [`@burtson-labs/agent-adapters-github`](https://www.npmjs.com/package/@burtson-labs/agent-adapters-github) |
| Memory / hooks / `@`-mentions / extra tools | [`@burtson-labs/host-kit`](https://www.npmjs.com/package/@burtson-labs/host-kit) |
| Pre-built runtime (CLI + extension parity) | [`@burtson-labs/stealth-core-runtime`](https://www.npmjs.com/package/@burtson-labs/stealth-core-runtime) |
| React UI for plan / chat / diff / telemetry | [`@burtson-labs/agent-ui`](https://www.npmjs.com/package/@burtson-labs/agent-ui) |

## <img src="https://icons.burtson.ai/svg-accent/blocks.svg" width="22" align="absmiddle"> What's inside

| Path | Purpose |
|---|---|
| `src/tools/tool-use-loop.ts` | The loop itself. Orchestrates LLM call → response parsing → detector pass → tool execution → repeat. |
| `src/tools/tool-use-parser.ts` | Extracts `<tool_call>` envelopes (XML, fenced, bare-JSON, pythonic fallbacks). |
| `src/tools/tool-registry.ts` | Tool registration + native-schema generation for Ollama's `tools` field. |
| `src/tools/core-tools.ts` | Built-in tools: `read_file`, `apply_edit`, `apply_patch`, `run_command`, `git_*`, etc. |
| `src/tools/compactMessages.ts` | Greedy compaction of stale tool-result messages when the message-token budget bites. |
| `src/tools/post-edit-checks.ts` | Auto type-check after TS/TSX edits. |
| `src/security/secretPatterns.ts` | Secret detection + `redactSecretsString` (used everywhere user/tool text is surfaced). |
| `src/learned-skills/` | Learned skills: `skills_search` / `skills_use` / `skills_suggest_update` tools over the gateway's `/api/skills` (only when it reports skills enabled) and read-only `~/.bandit/skills/<name>/SKILL.md` folders; SKILL.md parse/serialize (agentskills.io / Hermes / Claude compatible); `createSkillOfferTracker` for the host's "Save as a skill?" offer. Skills are data: wrapped as reference material, never executed, never change approval mode. |
| `src/graph/` | Graph runtime: a turn as a DAG of tool-loop nodes. `runGraph` (deterministic scheduler, contracts, envelopes, checkpoints/resume), `parseGraphProposal` (the model proposes, the host runs), `runGraphTurn` (plan → org policy → run → answer for any host, with a resumable `GraphRunRecord`), `graph/policy.ts` (the managed-policy `graph` section: disable, node cap, concurrency cap, read-only only; watch or enforce) and `reduceGraphEvent` (folds `graph:*` events into the view every app renders). |
| `src/telemetry/otlpExporter.ts` | Opt-in, SDK-less OTLP exporter (`TelemetryExporter`, `resolveTelemetryConfig`). Host-agnostic (Web Crypto + `fetch`); maps a turn to a trace + token/TTFT/duration metrics. Shared by the CLI and IDE host. |
| `src/graph/writes.ts` | Write nodes: a write scope of path globs that edit tools must stay inside, protected gate files no node may change (`DEFAULT_PROTECTED_PATHS`), nodes with overlapping scopes never run at once, write contracts (at least one landed edit, diff within scope, no gate-file changes, host-named `checks` run on a quiet tree) with a bounded retry (`MAX_CONTRACT_RETRIES`), per-node file hashes in checkpoints so resume re-verifies finished writes instead of re-running them, and `classifyExternalSideEffect` for hosts that make pushes, publishes, tags, deploys and sends ask in every mode. `runGraphTurn` runs write graphs for any host that passes `GraphTurnHost.writes` (its checks, hashes and gate; side effects need `confirmSideEffect`). |

## <img src="https://icons.burtson.ai/svg-accent/beaker.svg" width="22" align="absmiddle"> Running tests

```bash
pnpm --filter @burtson-labs/agent-core test
```

The suite is split across **synthetic contract tests** (one file per detector cluster) and **real-trace replay tests** (turn logs from `.bandit/turns/` replayed through a fresh loop):

| Concern | File |
|---|---|
| Constructor options merged into runtime | [test/constructorOptionsContract.test.ts](test/constructorOptionsContract.test.ts) |
| "Claim without doing" detectors (false-completion, partial-completion, announce-then-stall) | [test/claimWithoutDoingDetectors.test.ts](test/claimWithoutDoingDetectors.test.ts) |
| "Structured output instead of tool" detectors (code-fence, JSON-todo auto-promote) | [test/structuredOutputDetectors.test.ts](test/structuredOutputDetectors.test.ts) |
| Loop detectors (prose-loop, todo-churn) | [test/loopDetectors.test.ts](test/loopDetectors.test.ts) |
| Malformed/empty recovery (empty-retry, thinking-off-recovery, parse-retry) | [test/malformedEmptyDetectors.test.ts](test/malformedEmptyDetectors.test.ts) |
| Hallucinated `<tool_result>` recovery | [test/hallucinationDetectors.test.ts](test/hallucinationDetectors.test.ts) |
| Subagent coordination (fired-and-forgotten) | [test/subagentCoordinationDetectors.test.ts](test/subagentCoordinationDetectors.test.ts) |
| Plan close-out at turn end (`todo_write` items left open) | [test/planCloseout.test.ts](test/planCloseout.test.ts) |
| Tool execution edge cases (dedup, cap, repeat-breaker, not-found, error, todo-progress) | [test/toolExecutionDetectors.test.ts](test/toolExecutionDetectors.test.ts) |
| Outcome-based progress, exact/alternating mutation cycles, bounded recovery and permission-safe retries | [test/toolProgress.test.ts](test/toolProgress.test.ts) |
| Cancellation contract | [test/cancellationContract.test.ts](test/cancellationContract.test.ts) |
| Compaction + goal-anchor contract | [test/compactionContract.test.ts](test/compactionContract.test.ts) |
| Real-trace replay | [test/turnReplay.test.ts](test/turnReplay.test.ts) |

### Adding a regression fixture from a real failure trace

When you see a weird agent behavior in a real run, drop the turn-log fixture into the test suite so a future loop change can't silently regress it. **See [test/fixtures/turns/README.md](test/fixtures/turns/README.md)** for the full guide — replay-completeness limits, naming conventions, what to assert, and a copy-paste test template.

## <img src="https://icons.burtson.ai/svg-accent/book-open.svg" width="22" align="absmiddle"> Conventions

- **Every detector is one-shot per turn.** Each `tool_loop:*_nudge` event fires at most once before the loop terminates or the model recovers. Adding a new detector means adding the gate flag + a contract test.
- **Constructor options must flow through to runtime.** `ToolUseLoopOptions` set at construction time apply to every `runWithMessages` call. The merge happens in `runWithMessages` — see `effectiveOptions = { ...defaultOptions, ...perCall }`. New options need a corresponding entry in [test/constructorOptionsContract.test.ts](test/constructorOptionsContract.test.ts) (the file's exhaustiveness check fails build if you forget).
- **Helpers go in `test/_helpers.ts`; the replay harness in `test/_replay.ts`.** Both file names start with `_` so they're excluded from vitest's `test/**/*.test.ts` glob.

## <img src="https://icons.burtson.ai/svg-accent/network.svg" width="22" align="absmiddle"> Position in the framework

```
[host: VS Code extension or CLI]
              │
              ▼
       ┌──────────────┐
       │ ToolUseLoop  │  ← this package
       └──────┬───────┘
              │
        ┌─────┴─────┐
        ▼           ▼
 [tool registry]   [chat function]
        │              │
        ▼              ▼
  [host-kit tools]   [Ollama / Bandit cloud / etc.]
```

The loop is host-agnostic. Hosts wire up the chat function (with their own watchdogs / streaming / auth) and supply a tool registry; the loop owns iteration, retry/fallback policy, compaction, output-budget serialization, and the detector contract.

## License

[Apache License 2.0](../../LICENSE) — Copyright 2026 Burtson Labs.
