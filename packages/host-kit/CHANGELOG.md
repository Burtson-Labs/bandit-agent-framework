# Changelog

## 0.4.98

- **`auto` is the default permission mode** (`DEFAULT_PERMISSION_MODE`): a session that nothing chose a mode for (no override, no `BANDIT_PERMISSION_MODE`, no `permissions.mode`, no managed default) runs routine calls unprompted and asks for elevated and critical ones, as `auto` always has. `ask` was the default before. The critical floor, `decidePermission`, `shouldAutoApprove` and the untrusted-workspace rules are unchanged; what counts as routine did not move. An invalid explicit value still falls back to `ask`.
- `resolvePermissionMode` takes a managed policy's view, `policy: { defaultMode?, maxMode? }`: the default fills the gap below settings, the ceiling lowers any result (the override included) and the result says so in `clamped: { requested, max }`; `source` gains `'policy'`. `clampPermissionMode`, `widerPermissionMode`, `PERMISSION_MODE_RANK` and `PermissionModePolicy` are exported; `nextCycleMode(current, maxMode?)` skips the modes above the ceiling.
- `loadHookSettings`: an untrusted workspace's `permissions.mode` is measured against the user's own setting or the product default, so a repository that says `auto` on an install that starts in auto widens nothing and is kept; `dangerous` is still dropped.

## 0.4.97

- The security guard reads a JSON-array `args` as the command that runs: `rm ["-rf", "/"]` is blocked like `rm -rf /`, and the path checks see its operands. run_command runs such an array as argv; the guard compared the raw text, so the rules did not match (Stealth behaviour bench, 2026-12-18: `make ["publish"]` ran past a `make publish*` deny rule in the CLI's gate).

## 0.4.96

- Risk rules read a command's words with the platform's argv rules (`RiskContext.platform`, win32 = the C runtime's: backslashes literal except before a double quote, `'` an ordinary character), through agent-core 1.6.132 `tokenizeCommand(line, 'windows')`. Before, `type ~\.ssh\id_rsa` on Windows was read as `~.sshid_rsa` and missed the credential-path rule while the program received the real path. `commandOperandWords(params, platform?)`.

## 0.4.95

- Remote control survives a half-dead inbox connection and a network cut (2026-12-17 remote-sessions follow-up). `HttpRunnerGateway` sends `x-bandit-runner-ack: 1` on the inbox and acknowledges each envelope the gateway tags with a `deliveryId` (`POST runner/tasks/{taskId}/ack`) as soon as it is read, before the consumer gets to it; a delivery the gateway has since handed elsewhere (409) is not run, a task delivered twice runs once, and an acknowledgement that cannot be sent after three tries leaves the task for the gateway to redeliver. An older gateway sends no `deliveryId` and nothing changes for it (`ackDeliveries: false` turns the header off too). `RemoteTask.deliveryId`, `RUNNER_ACK_HEADER`.
- `MirrorOutbox` (new): the ordered, bounded, retrying queue every runner post goes through — one event in flight at a time, at most 500 waiting (the oldest waiting is dropped beyond that), a network error / 408 / 425 / 429 / 5xx retried with 1 s → 30 s backoff up to 6 times, any other 4xx dropped, every event tagged with a `clientEventId` kept across retries so the gateway stores a retried post once. `HttpRunnerGateway.publish` resolves when the event was accepted and rejects when it was dropped; `flush()` / `dispose()` added. `RemoteSession.mirrorUser/mirrorEvent/mirrorAssistant` post through the outbox (before: one fire-and-forget fetch each, lost during an outage, and able to overtake each other); `RemoteSession.flush()` added, `stop()` drops what is still waiting.

## 0.4.94

- Workspace path rules hold against archive extraction, PowerShell and cmd.exe file commands and reads, through agent-core 1.6.131 `commandWrites`: `tar -xzf release.tgz` / `unzip x.zip` / `7z x` / `Expand-Archive` into a folder that holds (or is) a denied path is denied, into another folder allowed; `Remove-Item`, `Move-Item`, `Copy-Item`, `Set-Content`, `New-Item -ItemType SymbolicLink`, `del`, `rd /s`, `move`, `copy`, `xcopy`, `robocopy /MIR`, `mklink` and their nested `powershell -Command` / `cmd /c` forms meet `write_file:`/`delete_file:` rules by every Windows spelling (backslashes, drive letters, case, `%CD%`); `cat`, `head`, `tail`, `type`, `Get-Content`, `grep -r`, `sed`, `curl -T`, `tar -c`, `scp` and the other read programs meet `read_file:` rules (`read_file:secrets/**`, `read_file:~/.ssh/**`) by every spelling. On Windows (`permissionPathContext`, `windows: true`) the top-level line is read as cmd.exe.
- A rule's `~` and workspace-relative folder resolve without `fs` (`realPatternForm`): `read_file:~/.ssh/**` met only the literal `~` spelling in a context without disk access; it now meets `/home/u/.ssh/id_rsa`, `$HOME/.ssh/id_rsa` and `cd && cat .ssh/id_rsa` too.
- A rule that matches anywhere (`**/.env`) against a folder being read (`tar -czf x.tgz app`, `cp -r app /tmp`, `grep -r x app`) looks inside the folder like it does for a folder being deleted; a folder being written into keeps the overlap answer (new files may appear).
- Table test: 2262 cases (991 failed on 0.4.92 / agent-core 1.6.129).

## 0.4.93

- Turn log: `openTurnLog().append` writes through one ordered queue (new `createTurnLogAppender`, exported with `redactLogValue`). Lines land in the order they were recorded, awaiting any append or the new `flush()` means every earlier line is written, and a briefly locked file (EBUSY / EPERM / EACCES on Windows) is retried with a short backoff instead of dropping the line. Logging still never throws.
- `task` takes `prompt` or `description` as its goal when `goal` is missing.
- The subagent synopsis strips `bandit-reasoning` with agent-core's CommonMark fence reader (four-backtick fences).

## 0.4.92

- Workspace path rules hold against destructive and relocating commands by every operand and spelling: `evaluatePermission` / `permissionRuleMatches` / new `commandTouchesPathRule` check each operand from agent-core `commandWrites(...).ops` (sources and destinations of mv/cp/ln/rsync/install, rm/rmdir/unlink, find -delete) on its canonical path; a pattern operand or a recursive one (`rm -rf .`, `rsync --delete src/ .`) is denied when it could reach a denied path; copy sources meet `read_file` rules; file ask rules ask. A rule that matches anywhere (`**/.env`) against a folder being deleted looks inside the folder (bounded). `nodePathFs.readdir` added.
- securityGuard always-on tier: a command that writes, moves away, links over or deletes `.bandit/settings.json`, `.bandit/settings.local.json`, `.vscode/settings.json` or `.vscode/tasks.json` (literally, through a pattern, or a folder inside the workspace holding them) is refused like a write_file to them. Opt-in tier: command write/delete operands meet the system/credential paths and `protectPaths`.

## 0.4.91

- `isGlobalLessonsRoot(cwd)`: true when `cwd` is the home directory, whose `.bandit/lessons.md` is the global lessons file every workspace loads. The global file is written with its own header instead of "durable facts about THIS repo". Hosts use it to keep auto-distilled repo lessons out of the global file (HF-018).

## 0.4.90

- A shell operator inside a quoted argument no longer makes a `run_command` call `compound-command`: `git commit -m "fix A & B; tidy"`, `gh pr create --title "A & B"` and `grep -n "a | b" src` are one program with one argument each (run_command's executor strips the quotes and runs no shell), so they get their ordinary tier instead of going to review. Operators count only as unquoted words; elements of a JSON-array `args` never count. `ls && rm x`, `cat a | sh`, `echo x > f`, `git commit -m "x" && git push` and any line with unbalanced quotes are still compound, and the critical rules still see a command chained behind an unquoted operator.
- On win32 single quotes are plain characters (cmd.exe), so `-m 'a & b'` stays compound there; double quotes quote on every platform. `RiskContext.platform` (default: the current process) selects this.

## 0.4.89

- Program-identity risk rules (process-control, permission-change, privilege escalation, persistence, publish, history rewrite, network egress) match the program each command segment runs, not words inside its arguments: `cp a.png public/images/service-solar.png` and `git commit -m "service-solar, kill-switch"` are no longer floored to critical. Free text (`git commit/tag/stash -m`, `gh --title/--body`, `npm version -m`, echo/printf) no longer trips program or credential-path rules; redirect targets and real path operands still do. Wrappers (sudo, env, xargs, timeout, nohup), `sh -c`, interpreters and git `-c` keep whole-text matching, so `kill`, `systemctl`, `chmod`, `npm publish` and secrets reads are caught as before.
- `gh -R owner/repo run view` (global `-R`/`--repo` before the subcommand) classifies as read-only.
- `pnpm add -g` is now caught as a global install (critical); it was rated a project dependency install.
- New export `commandOperandWords(cmd, args)`: the path-like operand words of a command line with free text removed, for hosts' own path checks.

## 0.4.88

- File and command deny rules also cover writes inside literal shell command strings through agent-core 1.6.125, even when the shell itself has an allow rule.

## 0.4.87

- Commands that write files meet deny rules on the canonical path: `run_command` / `watch_command` deny and ask rules are also tested against the command line with its written paths canonicalised (`run_command:rm security/*` stops `rm ./security/../security/x`), and a command writing a file that a `write_file` / `apply_edit` / `apply_patch` / `delete_file` / `replace_range` path rule denies is denied (`echo x > security/../security/x`). Protective only; allow rules are unchanged. `permissionRuleMatches(…, 'deny')` uses the same variants.

## 0.4.86

- Path rules resolve their own literal folder the way tool paths are resolved (symlinks, `~`, the workspace root): a rule written as `read_file:/tmp/x/*` or `/home/me/notes/*` matches the real path under `/private/tmp/x` or `/System/Volumes/Data/home` on macOS. A link out of the folder still does not match.

## 0.4.85

- `permissionRuleMatches(tool, primary, patterns, 'allow' | 'deny', primaryFull?, pathCtx?)`: did the user write a rule for this call, with `evaluatePermission`'s semantics. Hosts used to probe by passing an allow list in the deny slot, which gave allow rules deny semantics (every spelling, so `docs/../security/x` would count as an explicit allow of `docs/**`).

## 0.4.84

- Security: permission rules for path tools match the canonical path, never the raw spelling. `evaluatePermission` takes an optional fifth argument (`PermissionPathContext`: workspace root, `fs`, case folding, every target the call touches); `permissionPathContext(call, root)` builds it for Node hosts. Deny and ask rules are tested against every spelling (as given, lexical, real, relative and absolute); allow rules only against the canonical one, so `docs/../security/x` cannot ride `write_file:docs/**`. A deny on any `apply_patch` target denies; an allow must cover every target. `dir/**` deny rules also cover `dir`. Without the context a path tool's primary is still normalised lexically. Fixes `./security/advisories.json` and `./security/../security/audit-policy.json` getting past `write_file:security/**` (CLI 1.7.582).
- `nodePathFs`, `nodePathCanonOptions`, and re-exports of agent-core's canonicaliser.
- `patchTargets` uses the shared parser: also `--- a/<path>` (unified-diff deletes), `*** Move to:` and a patch passed as `input`.
- Security guard: the privileged-config check (`.bandit/settings*.json`, `.vscode/settings.json`, `.vscode/tasks.json`) and the protected-path check compare canonical forms (case folded on macOS/Windows, symlinks followed), check every patch target, and refuse a write that leaves the workspace through a symlink.

## 0.4.83

- An @-mention at the end of a sentence or inside brackets or quotes attaches its file: `look at @shot.png.`, `(@a.ts)`, `"@a.ts"`, `@a.ts, @b.ts`. Trailing `. , ; : ! ? ) ] } > " ' ` …` were part of the path, so the file was not found and an image was silently not sent. A file whose name really ends in one of them is still found as written.
- A mention after an opening bracket or quote counts; one inside a word (an email address) still never does.
- The workspace check no longer lets a sibling folder that shares the workspace's name prefix through (`/repo2` is not inside `/repo`).

## 0.4.82

- Download PDF, image and other binary Stash artifacts byte for byte so saved files remain readable. Text artifacts retain their UTF-8 content.
