# Roadmap

A living view of where Bandit is heading — **directions, not promises, and no dates.**
It exists so contributors can see the shape of the work and help steer it. The best
items on this list will come from people building on the framework, so if you have an
idea or a need, open an issue or start a discussion.

Last checked against the code: 2026-12-06.

## What Bandit is

A local-first, model-agnostic agent framework that runs end to end on your own
hardware — a CLI, a VS Code / Cursor extension, an embeddable host-agnostic runtime,
and the building blocks to assemble your own host. Off by default, no phone-home.

## Available now

- **Open source** — this repository is public under Apache 2.0.
- **Opt-in observability** — an OTLP/HTTP trace and metric exporter in agent-core
  (`telemetry/otlpExporter.ts`), used by the CLI and the extension when telemetry is
  turned on. Off by default, redaction-first.
- **Pre-tool security guard and hooks** — host-kit's `securityGuard.ts` and
  `PreToolUse` / `PostToolUse` / `Stop` hooks. The guard's library default is off;
  each host chooses its own default (see the file header).
- **MCP** — a Model Context Protocol client (`agent-core/src/mcp`), lazy server
  activation, connector setup in the CLI and the extension, and Bandit as an MCP server.
- **Agent runner** — `services/agent-runner`, a service that runs agent turns as jobs
  over a contract. Native tool calling there is off unless `AGENT_RUNNER_NATIVE_TOOLS=auto`.
- **Graph runtime** — `agent-core/src/graph`: a DAG scheduler with loop-wrapped nodes,
  per-node capability envelopes, completion contracts, a planner, and
  checkpoint/resume. `runGraphTurn` runs a graph turn in any host under the managed
  policy's `graph` section, and agent-ui's `GraphRunCard` renders it. The CLI offers it
  for clearly large, parallel prompts (`graph.autoRoute: offer`, the default;
  `BANDIT_GRAPH=1` routes every graph-shaped prompt, `BANDIT_GRAPH=0` never); the
  agent runner routes to it only with `RUNNER_GRAPH=1`.
- **Learned skills** — `agent-core/src/learned-skills`: local `SKILL.md` skills and a
  client for a gateway that stores and searches skills.

## In progress

- **Graph runtime** — hosts choose whether nodes may write (the CLI's graph nodes are
  read-only), and the routing threshold has not yet been tuned against benchmark
  results.
- **Model behaviour profiles** — the protocol, output budget, parallel-tool limit and
  thinking default change what the harness does. The safe input budget, compaction
  mode, prompting template and examples are parsed and displayed but not yet used.

## Next

- **More MCP connectors** — guided setup for common services.
- **A microVM sandbox executor** — host-kit has the `SandboxExecutor` seam and a local
  executor; the microVM executor is a placeholder that refuses to run until its remote
  exec API exists.

## Exploring

- Wider local-model and provider coverage.
- Templates for self-hosting the observability stack.
- Voice interaction in the CLI.

## Help shape it

Open an issue with the `roadmap` label, or start a discussion. Pull requests that move
an item forward are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
