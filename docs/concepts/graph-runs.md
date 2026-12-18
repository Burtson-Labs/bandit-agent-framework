# Graph runs

A graph run splits one request into a few smaller turns (nodes) with explicit dependencies. Independent nodes run at the same time; a node that depends on others starts when they have finished and sees their results. A typical shape is "survey area A" and "survey area B" in parallel, then "compare them". The model proposes the plan; the host decides everything that runs: the tools each node may use, how many nodes run at once, and what counts as a finished node.

---

## When a turn becomes a graph

Graph runs are offered, not automatic. On Bandit's graph benchmark a graph used about four times the tokens of a normal turn and did not answer better, so a normal turn stays the default everywhere.

**Bandit CLI.** The `graph.autoRoute` setting decides how typed prompts reach the graph route:

- `offer` (the default): for a fresh prompt that is clearly large, parallel, read-shaped work (four or more independent parts, or three with "in parallel" / "concurrently"), the interactive CLI asks first: *This looks like 6 independent parts. Run it as a graph?* **Normal turn** is the default answer; you can also run graphs for the rest of the session, or not be asked again this session.
- `on`: route every graph-shaped read prompt to a graph without asking.
- `off`: never; `bandit graph plan "<task>"` still runs one on request.

Set it with `bandit config set graph.autoRoute offer|on|off`. `BANDIT_GRAPH=1` forces `on` and `BANDIT_GRAPH=0` turns every graph route off, whatever the settings say. Edit requests are never offered (they are the separate `graph.writes` opt-in, below); nothing is offered later in a conversation (nodes start from fresh prompts and would not see it), for a turn from remote control, or when the organization's graph policy is off. One-shot runs (`bandit "<prompt>"`) never ask: they run a graph only with `on`. Answers to the offer are counted on this machine only (`~/.bandit/graph-offers.json`).

**Stealth IDE** (0.2.179 and later). A clearly large read-shaped request early in a conversation gets the same choice, **Normal turn** first and by default, or **Run as a graph**, on the same bar (four independent parts, or three explicitly requested in parallel). Small requests, coding requests and ordinary interrupted-turn recovery keep the normal path. The choice applies to this turn; it does not save a preference or enable graph writes. After an explicit graph choice, the host asks the model to classify the request as `direct` (one answer), `loop` (one ordinary multi-step turn) or `graph` (two or more separable parts). Only `graph` runs as a graph; another classification or an invalid proposal falls back to the normal turn. IDE graph nodes use read-only tools and keep the IDE's permission and offline checks: they cannot edit files, run commands or publish results, and a saved record cannot grant them those capabilities.

**Bandit Desktop** (0.3.25 and later). The same offer, on the same bar and in the same words, before a large read request goes to the model: **Normal turn** (the default, also on Escape) or **Run as a graph**. Desktop nodes use read-only tools only: the web search, page reading and account Knowledge search the chat offers on that connection, plus the documents on the computer. There is no workspace, so nothing edits files, runs commands or publishes. A planner that says "one ordinary turn" hands the message back to the model.

**Cloud runner.** Graph routing is off by default. A deployment must explicitly opt in before cloud graph events are produced; showing graph cards does not change that deployment setting.

An organization can turn graph runs off or cap them everywhere (see Organization policy, below).

## Graphs that change files (CLI, opt-in)

Graph nodes are read-only unless you opt in with `bandit config set graph.writes true` (or `BANDIT_GRAPH_WRITES=1`; `BANDIT_GRAPH_WRITES=0` and `BANDIT_GRAPH=0` win). Then a fresh, graph-shaped change request in a git repository can run as a graph: the planner splits it into write nodes, each with a declared write scope (for example `src/parser/**`), and a verify node that runs the project's checks (`tests`, plus `typecheck` / `lint` when package.json has those scripts). Anything else runs as a normal turn.

- Every node call goes through the same permission gate as a normal turn: permission mode, rules, hooks, the security guard and the other guards. A push, publish, tag, deploy or message from inside a node asks in every mode, `dangerous` included; an unattended run refuses it.
- An edit outside a node's scope, or to a gate file (CI workflows, lint/test/type-check config, deny/audit policy), is refused. Two nodes whose scopes overlap never run at the same time.
- A node is done only when its contract holds: it changed at least one file, only inside its scope, no gate file, nothing outside every declared scope, and the verify node's checks pass. A failed contract gets one more attempt with the reasons, then the graph stops and reports. If a check's program is missing, the graph reports **Changes made, not verified** instead of claiming completion.
- Nothing is committed or pushed by the graph itself.

## Model per node (CLI, opt-in)

By default every node runs on the session model. With `graph.modelTiers.enabled` in `~/.bandit/config.json` (or `BANDIT_GRAPH_TIERS=1`; `BANDIT_GRAPH_TIERS=0` wins), research nodes run on the `fast` model and combining and verify nodes on the `strong` one (`graph.modelTiers.fast` / `.strong`, or `BANDIT_GRAPH_FAST_MODEL` / `BANDIT_GRAPH_STRONG_MODEL`; an unset tier keeps the session model). The planner always uses the session model. A tier only changes the model id on the provider and server the session already uses, and only when the model is in the organization's `agents.models.allowed` list, is available (pulled, on Ollama) and can call tools when the session model can; otherwise the node keeps the session model and the reason is logged. A machine policy that cannot be read locks every node to the session model.

## Where graph runs work

| App | Runs the graph | What you see |
|---|---|---|
| Bandit CLI | in the terminal session | node lines as they start and finish; `/graph status`, `/graph inspect <node>`, `/graph why <node>`, `/graph retry <node>`; `bandit graph resume` |
| Stealth IDE, chat sidebar and Agents window (local sessions) | in the IDE's own engine, with the window's permission gate and offline rules | a graph card |
| Hosted Stealth and cloud sessions in the Agents window | on the cloud runner | a graph card from the runner's event stream; available actions depend on the surface |
| Bandit Desktop | in the app, with the chat's connection (local Ollama, Bandit Cloud or the organization gateway) and read-only tools | a graph card in a panel over the chat; the reply carries a "Ran as a graph" chip |

The graphical surfaces fold the runtime's events (`graph:plan`, `graph:node_start`, `graph:node_result`, `graph:done` and the rest, each with a `runId`) through agent-core's `reduceGraphEvent` and render agent-ui's `GraphRunCard`. The CLI presents its progress and inspection commands in the terminal.

## The graph card

- **Plan.** Nodes in columns: the ones that start first, then each later step, with what each node waits for.
- **Progress.** Each node shows waiting, running, done, failed, skipped (an upstream node failed) or stopped, with its time.
- **Contracts.** Every planned node must produce an answer. Select a node to see whether its contract held, its instruction, any reported evidence, its error and its output. Evidence depends on the host and tools; the card does not promise a complete list of files read.
- **Stop.** Stops the run. Running nodes are cancelled and nothing new starts; the run ends as stopped, never as failed.
- **Resume / Retry node.** Local IDE sessions can continue a failed, stopped or interrupted run: finished nodes are restored from the saved record and the rest run again. Retry node re-runs one node and everything downstream of it. The host checks the record against its current capabilities and organization policy before resuming; a refused Resume does not start an ordinary agent turn.

Bandit Desktop saves its runs in the app's own data folder (`graph-runs/`, the latest twelve) and shows the latest ones again after a restart; a run that was still running is interrupted and offers Resume. Resume and Retry node start a new turn in the open conversation ("Resume graph run: …").

The IDE saves the workspace's latest run to `.bandit/graph-run.json`, the same format the CLI uses. Compatible read-only runs can move between them. The IDE refuses saved write/check contracts and never imports extra tool permissions from a record. A newer run can replace the workspace's saved record; the card reports when its matching record is unavailable. Cloud transcript cards do not offer local Resume or Retry.

## Resume after a crash

A run checkpoints to `.bandit/graph-run.json` as nodes finish. In the CLI, `bandit graph resume` (or `/resume-turn` for a turn that never finished) continues the last run: finished nodes are restored from the record, not run again. For write graphs, finished nodes are re-verified (file hashes, then the checks); a node whose files changed since the checkpoint is reported, not re-run. Side effects (push, publish, tag, deploy, messages) are never repeated automatically: resuming asks again. Before resuming, the host checks the record against its current capabilities and organization policy.

## Organization policy

Graph-capable hosts read the managed policy's `graph` section:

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

- `enabled: false` — in enforce mode, new requests use normal turns and graph Resume is refused.
- `maxNodes` (2–12) — the planner is told the cap; the IDE also checks saved runs against the current cap before Resume.
- `maxConcurrency` (1–8) — most nodes running at once.
- `readOnlyOnly` — no node may change files or publish.
- `mode` — `watch` changes nothing and reports what the policy would limit (the card shows a note); `enforce` applies it. A section without `mode` enforces. A policy can only tighten the app defaults (6 nodes, 2 at once).

The console starts new sections in watch mode and preserves an existing section's mode when it is edited. Its Graph runs panel lists reported policy decisions and finished-run summaries. Viewing the panel does not change or publish policy.

## Auditing

- **Reporting channel.** With reporting on and `turn` among the reported kinds, apps send a `graph` record for each policy decision (`would-block` in watch mode, `blocked` in enforce, with the rule) and one per finished run (status, node counts, duration). Never the request, a node's instruction or its output.
- **Turn logs.** With turn logging enabled, the IDE records graph events in `.bandit/turns/` (node output clipped). Cloud runs land in the gateway's task events and runtime log. Bandit Desktop keeps each run's card view and record on disk (node output clipped) and sends its `graph` records when the organization's policy asks for decisions or the graph section is in watch mode.

## For host authors

`runGraphTurn({ task, host, policy, emitEvent, onRecord, resume, signal })` in [`@burtson-labs/agent-core`](./agent-core.html) runs the whole sequence (plan, policy, run, answer) with your chat factory, tool registry and permission gate. Pass the returned record back as `resume` to continue a run. `runGraph` is the scheduler underneath it if you build the graph yourself.
