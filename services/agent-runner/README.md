# @burtson-labs/agent-runner

The service Bandit's commercial gateway delegates cloud turns to — and,
deliberately, nothing more than **another host of the framework**: a
`ToolExecutionContext` rooted at a prepared workspace, a provider, and the
same `ToolUseLoop` the CLI and IDE run.

Decided in the runtime-unification ADR (Option A): the gateway keeps auth,
credits, tasks and GitHub; this runner executes turns. The seam is
`src/contract.ts` — versioned, task-in / NDJSON-events-out, and nothing
else crosses in either direction.

```
POST /v1/turns    TurnRequest → NDJSON RunnerEvent stream
GET  /healthz     { ok, protocol, capabilities }
```

`capabilities` lists additive behaviours this build implements
(`egress-policy`). A caller that depends on a field an older runner would
silently ignore — `provider.egress` above all — checks for it here first.

Stream rule the gateway relies on: `turn.completed` / `turn.error` is
always the final line; a stream that ends without one is a failed turn,
never a completed one. Completing with zero artifacts requires a
`noChangeReason` a human can read.

Keepalive: while a turn is idle (model cold-load, a long tool call) the
runner writes a single space between lines every 15 s, so no proxy on the
path drops the quiet stream (Cloudflare cuts after 100 s with no bytes). A
reader must tolerate leading whitespace on a line. The stream also carries
`Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` so
nginx and compressors pass it through unbuffered.

`turn.completed` also says whether the loop was cut off at its iteration or
tool budget (`hitLimit`, with `iterations` and `toolCalls`), and
`turn.error` carries `hitLimit` on `NO_CHANGES_FOR_MUTATION`. A turn that
changed files used to hide this, so a long task looked finished when it had
stopped halfway; the gateway continues such a turn in a fresh segment
against the same workspace. The tool budget scales with `maxIterations`
(`max(120, maxIterations × 8)`), and batches that write are serialised so
two edits to one file in one batch cannot race.

A change request that ends with no edit, no stated blocker and budget left
is not accepted at once: the runner sends the model a reminder on the same
conversation that restates the request, lists what its tools found (search
hits name the likely files) and requires the change or a reply starting
`BLOCKED:`. At most `AGENT_RUNNER_MAX_NUDGES` reminders (default 2); each one
emits `turn.nudged`, and the terminal event carries `nudges`. When they are
spent, `NO_CHANGES_FOR_MUTATION` fails the turn as before, and its message
now quotes the model's last reply. A refused edit (permission gate) counts as
the blocker and is not nudged. `search_code` is smart-case (a lowercase
pattern matches any case), reads extended regex, skips binaries and
build/dependency directories, and returns workspace-relative paths.

`pnpm test` runs the service's suite: auth, the workspace jail (`..`,
absolute and symlink escapes), the request body cap, correlation ids,
cancellation, the permission gate, and the stream-termination rule.
`pnpm build && pnpm smoke` additionally proves the seam end-to-end with the
scripted provider — full event grammar, jailing (including the macOS /var
symlink case), protocol negotiation — no model attached.

## Deployment & trust boundary

**This service executes model-authored file writes and commands inside the
workspace you give it. Treat it as the most privileged thing you run, and
never put it on a network where anything unauthenticated can reach it.**

The runner deliberately owns none of the concerns a product needs: no
users, no credits, no repository access, no task bookkeeping. Those belong
to the component in front of it. That split is what keeps the seam small —
and it means the runner is **half a system**: deploying it alone, reachable,
is a misconfiguration, not a deployment.

Two supported postures, and the service refuses to start outside them:

1. **Behind an authenticating gateway.** Something in front authenticates
   the caller, decides they may run a turn, prepares the workspace, and
   proxies to the runner over a private network. Set `AGENT_RUNNER_TOKEN`
   anyway — defence in depth costs one environment variable.
2. **Standalone with its own token.** Set `AGENT_RUNNER_TOKEN` and every
   request except `GET /healthz` must present
   `Authorization: Bearer <token>` (compared in constant time). Unknown
   routes are authenticated too, so the surface does not leak.

With no token configured the runner is a development instance: it binds
loopback only, and asking it to bind anything else is a startup error, not
a warning. There is no mode in which an unauthenticated runner listens on
a routable address.

What the runner enforces on its own, regardless of what is in front:

| Control | Behaviour |
| --- | --- |
| Workspace jail | `workspacePath` must resolve inside `AGENT_RUNNER_WORKSPACE_ROOT` both lexically and after `realpath`. No root configured = every turn is refused. |
| Provider egress | `provider.baseUrl` must be http(s), and must match `AGENT_RUNNER_ALLOWED_PROVIDER_HOSTS` when that is set. |
| User endpoints (SSRF) | A provider sent with `egress: "public-only"` (a URL a user typed, such as the web Providers tab's custom Ollama URL) must resolve to public addresses only — no loopback, private, CGNAT, link-local/metadata, NAT64/6to4 or other special ranges — or the turn is refused with `400 EGRESS_BLOCKED`. The provider's connections re-check the address at connect time (DNS rebinding) and redirects are refused. `AGENT_RUNNER_EGRESS_ALLOW_PRIVATE` is the only way through. |
| Tool policy | Every tool call passes the permission gate; a security floor (destructive commands, credential paths, writes outside the workspace) applies in every mode. |
| Request size | Bodies over the cap are refused with `413` and the connection is torn down rather than buffered. |
| Cancellation | A caller that disconnects aborts the turn — the loop stops and no further tool call executes. |

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8790` | Listen port. |
| `AGENT_RUNNER_HOST` | `0.0.0.0` with a token, `127.0.0.1` without | Interface to bind. A non-loopback value without a token refuses to start. |
| `AGENT_RUNNER_TOKEN` | unset | Bearer token required on every endpoint except `/healthz`. Unset = loopback-only dev mode. |
| `AGENT_RUNNER_WORKSPACE_ROOT` | unset | Containment root every `workspacePath` must resolve inside. **Required** — without it every turn is refused. |
| `AGENT_RUNNER_ALLOWED_PROVIDER_HOSTS` | unset (any http(s) host) | Comma-separated provider allowlist. Entries match the hostname, or `host:port` when they contain a colon. |
| `AGENT_RUNNER_PERMISSION_MODE` | `standard` | `standard` (deny the critical risk tier), `read-only` (reads and searches only), `unrestricted` (tier checks off — isolated sandboxes only; the security floor still applies). |
| `AGENT_RUNNER_LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` \| `silent`. |
| `AGENT_RUNNER_MAX_BODY_BYTES` | `1000000` | Largest request body buffered before a `413`. |
| `AGENT_RUNNER_EGRESS_ALLOW_PRIVATE` | unset (none) | Comma-separated CIDRs and hostnames a `public-only` (user-supplied) provider endpoint may reach even though they are not public. A hostname entry trusts whatever it resolves to. A malformed CIDR refuses startup. |
| `AGENT_RUNNER_MAX_NUDGES` | `2` | Reminders a change request gets after ending with no edit and no stated blocker (see above). `0` restores the immediate `NO_CHANGES_FOR_MUTATION`; capped at 5. |
| `AGENT_RUNNER_NATIVE_TOOLS` | `off` | `off`: every turn uses the text tool channel (Bandit's tool block). `auto`: per model — native tool calling when the model takes tools (Ollama `/api/show` capabilities first, the runtime's capability table when Ollama cannot be asked) and its behavior profile prefers the native envelope; openai-compatible servers go native. The same rule as the desktop IDE and the CLI. `turn.completed.toolChannel` reports which channel ran. A typo refuses startup. |
| `RUNNER_GRAPH` | off | Set `1` to route graph-shaped prompts to a graph (planner + parallel nodes); off by default since 2026-12-07, because a graph turn costs about 4× the tokens of a plain one. `0` keeps it off. |

### Logs and correlation

Every line is a single JSON object: `ts`, `level`, `requestId`, `event`,
then situational fields. Each request carries a correlation id — the
caller's `X-Request-Id` when it is well-formed, a generated one otherwise —
which is echoed on the response (including errors) and stamped on every log
line that request produces. Liveness probes log at `debug`.

### Container

The published image runs as uid 1000, not root, and ships `/workspaces`
owned by that uid as the conventional mount point for
`AGENT_RUNNER_WORKSPACE_ROOT`. A workspace mounted from elsewhere must be
owned by the same uid — both for write access and because `git` refuses
repositories owned by another user. When it is not, a change request fails
at once with `WORKSPACE_NOT_WRITABLE` (a question still runs), and a write
refused mid-turn tells the model the workspace is read-only instead of
handing it a raw `EACCES` with the mount path. The Bandit gateway, which
clones as root into the volume it shares with this sidecar, chowns each
workspace to uid 1000 before every turn.

Recommended orchestrator settings, all of which the image already
satisfies: run as non-root, disallow privilege escalation, drop all
capabilities, read-only root filesystem with a writable volume at the
workspace root, and a network policy that admits traffic only from the
component in front and permits egress only to the configured provider
hosts.

Next increment: per-turn sandboxing.
