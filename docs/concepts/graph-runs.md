# Graph runs

A graph run splits one request into a few smaller turns (nodes) with explicit dependencies. Independent nodes run at the same time; a node that depends on others starts when they have finished and sees their results. A typical shape is "survey area A" and "survey area B" in parallel, then "compare them". The model proposes the plan; the host decides everything that runs: the tools each node may use, how many nodes run at once, and what counts as a finished node.

---

## When a turn becomes a graph

The host asks the model to classify the request first: `direct` (one answer), `loop` (one ordinary multi-step turn) or `graph` (2 or more separable parts). Only `graph` runs as a graph; anything else, an invalid plan, or a plan over the node cap runs as a normal turn, so routing never costs a turn. Hosts route only read-shaped requests early in a conversation, because nodes start from fresh prompts and, in this version, use read-only tools (the last node may save a page to Bandit Stash when you asked for one and are signed in).

`BANDIT_GRAPH=0` turns routing off in the CLI; an organization can turn it off everywhere (below).

## Where graph runs work

| App | Runs the graph | What you see |
|---|---|---|
| Bandit CLI | in the terminal session | node lines as they start and finish; `/graph status`, `/graph inspect <node>`, `/graph why <node>`, `/graph retry <node>`; `bandit graph resume` |
| Stealth IDE, chat sidebar and Agents window (local sessions) | in the IDE's own engine, with the window's permission gate and offline rules | a graph card |
| stealth.banditailabs.com (cloud sessions) | on the cloud runner | the same graph card, from the runner's event stream |
| Bandit Desktop | not yet: Desktop's chat engine has no graph support | — |

Every surface folds the same events (`graph:plan`, `graph:node_start`, `graph:node_result`, `graph:done` and the rest, each with a `runId`) through agent-core's `reduceGraphEvent`, and draws them with agent-ui's `GraphRunCard`, so a run looks the same wherever it executed.

## The graph card

- **Plan.** Nodes in columns: the ones that start first, then each later step, with what each node waits for.
- **Progress.** Each node shows waiting, running, done, failed, skipped (an upstream node failed) or stopped, with its time.
- **Contracts.** Every planned node must produce an answer. Select a node to see whether its contract held, its instruction, the evidence it collected (files read or changed), its error and its output.
- **Stop.** Stops the run. Running nodes are cancelled and nothing new starts; the run ends as stopped, never as failed.
- **Resume / Retry node.** A failed, stopped or interrupted run can continue: finished nodes are restored from the saved record and the rest run again. Retry node re-runs one node and everything downstream of it. In the IDE the record is the workspace's `.bandit/graph-run.json`, the same file the CLI uses, so `bandit graph resume` in the IDE terminal continues a run the IDE started, and the other way round.

## Organization policy

The managed policy's `graph` section applies to every app:

```json
{
  "graph": {
    "mode": "watch",
    "enabled": true,
    "maxNodes": 4,
    "maxConcurrency": 2,
    "readOnlyOnly": true
  }
}
```

- `enabled: false` — no graph runs; requests run as normal turns.
- `maxNodes` (2–12) — the planner is told the cap and a larger plan is refused.
- `maxConcurrency` (1–8) — most nodes running at once.
- `readOnlyOnly` — no node may change files or publish.
- `mode` — `watch` changes nothing and reports what the policy would limit (the card shows a note); `enforce` applies it. A section without `mode` enforces. A policy can only tighten the app defaults (6 nodes, 2 at once).

The console writes new sections in watch mode. Its Graph runs panel lists what was reported.

## Auditing

- **Reporting channel.** With reporting on and `turn` among the reported kinds, apps send a `graph` record for each policy decision (`would-block` in watch mode, `blocked` in enforce, with the rule) and one per finished run (status, node counts, duration). Never the request, a node's instruction or its output.
- **Turn logs.** The IDE writes every graph event into the turn's log in `.bandit/turns/` (node output clipped). Cloud runs land in the gateway's task events and runtime log.

## For host authors

`runGraphTurn({ task, host, policy, emitEvent, onRecord, resume, signal })` in [`@burtson-labs/agent-core`](./agent-core.html) runs the whole sequence (plan, policy, run, answer) with your chat factory, tool registry and permission gate. Pass the returned record back as `resume` to continue a run. `runGraph` is the scheduler underneath it if you build the graph yourself.
