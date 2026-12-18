# Changelog

## 1.6.133

- `TelemetryExporter.startTurn(goal, model, attrs?)`: hosts may attach short categorical labels to the turn span (`'bandit.permission.mode'`: plan | ask | auto | dangerous), clipped to 64 characters and secret-redacted. A new `bandit.turn.count` sum metric (one point per turn, labelled with the model and those labels) lets a collector count turns per permission mode. Counts and labels only; no goal text in the metric.

## 1.6.132

- `run_command` / `watch_command` split their `args` string with the host's dialect: `ToolExecutionContext.commandArgsDialect` (`posix`, the default and unchanged behaviour, or `windows`). `shellTokenize(input, dialect)`: the `windows` dialect follows the C runtime's argv rules — backslashes are literal except in a run before a double quote, double quotes group, `""` inside quotes is a literal quote, a single quote is an ordinary character — so on Windows `del docs\a.md` reaches cmd.exe as `docs\a.md` (it reached it as `docsa.md`, which can act on the wrong file). The shell-shape rewrite (`rewriteShellShapedRunCommand`, `rewriteShellShapedCalls`, `quoteArg`) takes the same dialect and quotes rewritten arguments the C-runtime way; the loop passes the context's dialect. `tokenizeCommand(line, dialect)` (security/commandPaths.ts) reads words the same way for hosts' risk rules. `ShellArgsDialect` exported.

## 1.6.131

- `commandWrites` reads three shell dialects (security/commandPaths.ts): POSIX sh as before; cmd.exe when `opts.windows` is set (the shell the CLI runs commands through on Windows: backslashes are separators, `^` escapes, `%VAR%` expands, `%CD%`/`%USERPROFILE%` are known); and PowerShell for `powershell`/`pwsh -Command`, `-EncodedCommand` (decoded; an undecodable script counts as a write anywhere) and `Invoke-Expression` texts, or a cmdlet name at the top (backtick escapes, `$var`/`$env:X`/`$HOME`/`~`, `$X = 'v'` assignments, comma lists, `{ }` blocks, `#` comments, `> $null`). `cmd /c` scripts are read as cmd.exe. Variables the outer shell expands before the inner one runs are substituted into the nested text.
- Archive extraction writes anywhere under its destination: `tar -x` (`-C`, `--directory`, old-style `xzf`, `-P` = anywhere, `-O` = nothing), `unzip [-d]`, `7z x/e [-oDIR]`, bsdtar, cpio `-i`/`-p`, pax `-r`, unrar, jar, ar, dpkg(-deb) `-x`, `python -m zipfile|tarfile -e`, `Expand-Archive`; the destination (the working directory when none is given) is a recursive write. Creating an archive reads its sources (`tar -c`, `zip -r`, `7z a`, `Compress-Archive`); gzip/bzip2/xz/zstd and their `un*`/`*cat` forms read, write and delete the right files.
- PowerShell file cmdlets with their aliases, parameter prefixes (`-Rec`, `-Fo`) and lists: `Remove-Item` (rm/del/erase/rd/rmdir/ri), `Move-Item`, `Copy-Item [-Recurse]`, `Rename-Item`, `Set-Content`/`Add-Content`/`Out-File`/`Clear-Content`, `New-Item` (`-ItemType SymbolicLink|HardLink|Junction` like ln; `-Name` under `-Path`), `Get-Content`, `Select-String`, `Set-Location`. A cmdlet fed by a pipeline with no path of its own (`Get-ChildItem . | Remove-Item`) reaches everything. The shared aliases (rm, del, cat, type, copy, move) are cmdlets in a PowerShell text or with PowerShell-style options (`rm -Recurse -Force x`).
- cmd.exe builtins: `del`/`erase` (a folder operand removes the files in it; `/s` the tree), `rd`/`rmdir /s`, `move`, `copy` (`+` concatenation), `xcopy` and `robocopy` (contents into the destination; `/MIR`/`/PURGE` rewrite it, `/MOV`/`/MOVE` delete the source, `/LOG:` writes), `mklink [/D|/H|/J]` (like ln), `ren`, `type`, `more`, `findstr [/s] [/g:file]`.
- Reads: cat, tac, less, more, head, tail, nl, od, xxd, hexdump, strings, bat, base64/base32, cut, sort, uniq, paste, diff, cmp, split, `source`/`.`, grep/egrep/fgrep/rg (`-r` on folders, the working directory when no file is named), awk, sed (non in-place), jq (`--slurpfile`/`--rawfile`), yq (`-i` writes), `< file`, `dd if=`, scp sources, curl (`-T`, `-d @file`, `--data-urlencode name@file`, `-F field=@file`, `-K`, `--cert`/`--key`, `-b file`; `-o`/`-D`/`-c` write), wget (`-i`, `--post-file`, `--load-cookies`; `-O`/`-P` write), openssl (`-in`/`-key`/...; `-out` writes), ssh-keygen `-f`. A `read_file:` rule written for a path now also holds against a command that prints, searches, archives or uploads it. `ShellDialect` is exported.

## 1.6.130

- `bandit-*` fences are read the CommonMark way (tools/banditFences.ts, exported): a fence opens with 3+ backticks and closes only on a line of at least as many, so a block may hold a literal three-backtick code fence; hosts emit four backticks (`BANDIT_FENCE`). `findBanditFences`, `replaceBanditFences`, `stripBanditFenceBlocks`, `openBanditFence`, `banditFence`, `hasOpenBanditFence`, `closeOpenBanditFence`, `stripReasoningFences`. The tool-use loop, final-answer nudges and `stripReasoningChannels` use it; three-backtick blocks still read as before.
- The post-edit type check's 30 s cap timer is cleared once `tsc` settles and unref'd, so a one-shot run that edited a `.ts` file exits right after its final answer instead of up to 30 s later (the Stealth benchmark measured ~32 s for a ~1 s scripted edit-then-answer task).

## 1.6.129

- `commandWrites(...).ops` (security/commandPaths.ts): every path operand of a file command with its role (read, write, delete), whether it reaches everything below it, and whether it is still a pattern. rm/unlink/rmdir/shred, mv (sources are deletes), cp/install (sources are reads; `-l`/`-s` sources are writes), ln (the link target is a write: a hard link is write access under another name), rsync (`--delete`, `src/`, `--remove-source-files`), find `-delete`/`-exec`, chmod/chown `-R`, git pathspecs. Destinations count as themselves and as `dest/<source name>` when they are folders (`cp -r evil/security .`); `-tDIR`, `-t DIR`, `--target-directory=DIR`, `-T` and `--` are parsed. Subshells, `{ }`, `if/then`, `!`, `timeout`, `xargs`, `$(...)`/backtick commands, `cd`/`env -C`/`git -C`, known variable assignments, `$HOME`/`$PWD` and brace lists are followed; unknown expansions become `**`.
- `pathGlobOverlaps(pathPattern, rulePattern)`, `expandPathGlob`, `braceExpand` (security/pathGlob.ts): a glob operand (`sec*/x`, `[s]ecurity/x`, `$X/x`) is denied when it could name a path a rule covers, and is also expanded on disk through `PathFsOps.readdir` (new, optional) so symlinked folders resolve. 2026-12-17, HF-014 follow-up.

## 1.6.128

- A rewritten shell-shaped `run_command` keeps `args` as a plain argument string (each argument quoted only when it needs it, read back unchanged by `shellTokenize`) instead of a JSON array, so the permission card and the audit log show `git log --oneline` rather than `git ["log","--oneline"]`. `quoteArg` is exported from `loop/shellShapeRewrite`.

## 1.6.127

- A turn the repeated-action / no-progress blocker stops ("tool actions kept repeating") always ends on a summary of its state: what was done, what was being attempted when it repeated, and what is left. The closing no-tools step now asks for those three parts and names the repeating call. When that reply is unusable (the call fails, is empty, is only another tool call, or repeats an earlier reply) the summary is built from the turn's tool log instead (`loop/stopSummary.ts`: request, calls that succeeded, failed or were refused, the repeating call, open plan items), ahead of the harness note. Before, such a turn ended on the note alone. `ToolUseResult.stopReason` is `'no_progress'` for these turns; `tool_loop:no_progress_stop` carries `summarySource` (`model` | `tool_log`) and `repeatedCalls`.
- The closing step is reported to hosts as its own model call (`tool_loop:llm_start` / `llm_response` with `finalReport: true`) and its chunks are not streamed: hosts render `finalResponse`, so a host that printed streamed text (the CLI) no longer drops the summary or the note that follows it, or shows a reply that was then replaced.

## 1.6.126

- A `<tool_call>` whose JSON holds raw newlines in a string that is not the last parameter (a multi-line `git commit -m "…"` in `args`, followed by `cwd`) is parsed: raw control characters inside string literals are escaped and the envelope parsed again. A long last value (`content`, `replace`, …) is still read verbatim by the raw-string recovery. `hasToolCalls` is now defined by `parseToolCalls`, so a block the finders pair but nothing can read no longer counts as a call: the parse-retry nudge fires instead of the call silently vanishing (CLI session 2026-12-12: the commit never ran, the model reported it and pushed an empty branch; HF-016).
- `run_command` calls written in a shell shape with an exact in-process equivalent are rewritten before the permission check sees them (`loop/shellShapeRewrite.ts`, event `tool_loop:shell_shape_rewritten`): `| grep [-i] [-E] PAT`, `| head [-n] N`, `| tail [-n] N` (in that order) become the grep/head/tail params, `2>/dev/null` / `2>&1` are dropped (stderr is returned separately), and `cd DIR && prog …` becomes `cwd`. `||`, `;`, `>`, a second program, `grep -v`, other pipe targets, quoted operators and JSON-array args are left alone and still refused. 25 such refusals in 12 turns of real CLI sessions (HF-017). `shellTokenize` and `maybeParseJsonArrayArgs` are exported from core-tools.

## 1.6.125

- Permission checks inspect literal shell command strings, including nested `sh -c` and combined shell flags. A quoted script or newline no longer hides a write to a denied file. These are additional deny candidates only; ordinary quoted data is not interpreted as a command.

## 1.6.124

- When the repeated-action / no-progress blocker stops a turn, the model gets one closing step with tools closed and is asked to report what it found, what blocked it and what the user can decide; the turn ends on that report followed by the harness note (or on the note alone when the reply is only a tool call or fails). Before, the user's answer was the note, which named nothing the model had found (2026-12-07 bench, bh-gate-unfixable-advisory r1). Event `tool_loop:final_report`.
- `commandWrites(line, canonOptions)` (security/commandPaths.ts): the files a shell command line writes (rm, mv, cp/ln/install destinations, sed/perl -i, tee, truncate, touch, mkdir, chmod/chown, dd of=, redirections, git checkout -- paths, git restore/rm/mv/clean/apply) and the command line with those paths in canonical form, as extra deny candidates.

## 1.6.123

- Graph checks whose tool is missing end a node `unverified` instead of failed: `ChecksResult.unavailable` lists checks that could not run (their tool is not installed where checks run). With no real failures the node is not done (dependents skip, the run reports status `unverified`, "changes made, not verified") and it is not retried (a retry cannot install a tool). A real failure next to a missing tool still fails. On resume an unverified node runs its checks again. New `NodeState` / `GraphRunStatus` member `unverified`, `NodeResult.unverified`, event `graph:node_unverified`; the run view folds them.

## 1.6.121

- Security: one canonical form for tool paths (`security/pathCanon.ts`: `canonicalizePath`, `denyCandidates`, `allowCandidates`, `normalizePathPattern`, `resolveSymlinks`, `toolPathTargets`). Resolves against the workspace root; folds `./`, `..`, `//` and trailing `/`; Windows backslashes, drive-letter case, `\\?\` prefixes, trailing dots/spaces and `name:stream`; `file://` URLs; `~`; Unicode NFC; case folding on case-insensitive filesystems; and symlinks component by component (dangling links and missing tails included) through a host-supplied `PathFsOps`. Every matcher that compares a path with a rule uses it, so a spelling cannot step around one of them (2026-12-06: `./security/x` and `security/../security/x` walked past a `write_file:security/**` deny rule).
- Graph write scopes use it: `workspaceRelative`/`checkWriteScope` take optional canonicalisation options (`LoopNodeDeps.pathCanon`, `GraphTurnHost.pathCanon`), so a symlink in a node's scope that leads to a protected gate file or out of the workspace is refused, and mixed case is compared folded where the filesystem ignores case. `editTargets` and the scheduler's stray-change check share the one patch-target parser.

## 1.6.120

- `runGraphTurn` write mode: a host passes `GraphTurnHost.writes` (check names, `runChecks`, `hashFiles`, `workspaceChanges`, `workspaceRoot`, the tools a write node may use, optional `confirmSideEffect` and `writeNodePrompt`) only when its `graph.writes` setting is on. The planner is then offered write nodes; write nodes get their scope envelope and write contracts, verify nodes run the host's checks with no model turn, and every node call still passes the host's own gate. An external side effect from a node (push, publish, tag, deploy, send, MCP tool) needs `confirmSideEffect` (`sideEffectGate`); without it the call is refused. Org policy `readOnlyOnly` in enforce mode keeps writes off (watch mode runs and reports). Resuming a write record re-verifies finished writes, and is refused when the host has no write support or policy is read-only only.

## 1.6.118

- Graph write nodes. `NodeEnvelope.writeScope` (path globs) confines edit tools to those paths and `protectedPaths` (default `DEFAULT_PROTECTED_PATHS`: CI workflows, lint/test/type-check configs, deny/audit policy, `.bandit/`) is never editable; the envelope still only narrows. The scheduler never runs two nodes with overlapping write scopes at the same time (they run one after the other).
- Write contracts: `diffWithinScope`, `noProtectedChanges` and host-named `checks` (`RunGraphOptions.runChecks`, run only while no other node is editing; no writer launches while checks run). A change outside every declared scope (for example a command that wrote elsewhere) fails the node when the host passes `workspaceChanges`. `GraphNodeSpec.retry` gives a bounded retry on a contract failure (capped at `MAX_CONTRACT_RETRIES` = 2) with the violations in `NodeRunContext.previousViolations`; `wrapLoopAsNode` adds them to the node prompt.
- Checkpoints record each write node's files and hashes (`NodeResult.writes`, via `hashFiles`). On resume a finished write node is re-verified (hashes, then its checks) instead of re-run; if its files changed since, it fails with the list rather than running again. A node that was mid-run gets `interrupted: true`.
- Planner: `PlannerLimits.writes` offers write nodes (`writes` globs, `checks` from the host's list); validation rejects writes when not offered, whole-repo or escaping scopes, gate-file scopes, unknown checks, and any write node without a verify node depending on it. `proposalWriteConflicts` lists pairs that will be serialized.
- `classifyExternalSideEffect(call)`: pushes, tags, publishes, deploys, cluster/cloud changes, remote shells, outbound sends and MCP tools, for hosts that make these ask in every mode inside graph nodes.
- `wrapLoopAsNode` records every file an edit touches (all files in a patch, parallel edits of one tool) as `file-changed` evidence.

## 1.6.112

- Plan close-out wording: only items that are part of the current request are to be finished before the plan update; others just get their status recorded (hosts that keep unfinished items across turns no longer invite scope creep). `getPlanItems` returning an empty list skips the check, for plan-only modes.

## 1.6.111

- Plan close-out: new `getPlanItems` loop option so hosts whose `todo_write` merges partial updates into a stored list (the Bandit CLI's session store) report the real plan. The close-out still only runs on turns that called `todo_write`. JSON-shaped string entries (`'{"content":…,"status":…}'`) are read as objects.

## 1.6.110

- Plan close-out at turn end: when the model is about to finish with `todo_write` items still pending or in progress, the loop asks once for the plan's true status (any model, native tool calling or not). The harness never marks items done itself. The answer the model already gave stays the turn's final response unless the model goes back to real work. New events `tool_loop:plan_closeout_nudge` and `tool_loop:plan_closeout_result`.
- Edit and write tool results now say to mark finished plan items with `todo_write` before the closing summary, rather than only "reply with a brief summary".

## 1.6.109

- Stop repeated failed tool calls and alternating edit cycles after a bounded recovery attempt, with an honest incomplete result instead of repeatedly extending the run.
- Count completed tool outcomes as progress while preserving intentional status polling, cancellation and mid-turn corrections.

## 1.6.108

- History compaction preserves images on summarized tool results and calls. If the context budget requires removing an entire image-bearing message, a persistent note says those images are no longer available and should be requested again when needed.

## 1.6.107

- **Skill hints.** `fetchSkillHint(provider, message, { timeoutMs = 1500 })` returns a one-line nudge when a saved skill strongly fits the user's message (gateway `POST /skills/tools/hint`; for `~/.bandit/skills`, a local match scoring at least `LOCAL_HINT_MIN_SCORE`), else null. Messages under 12 characters are skipped; failures and slow answers return null. Hosts append the hint to the latest user message sent to the model, not the system prompt and not the visible transcript. The gateway bench (2026-11-29) found the model reused skills on tool tasks but never searched before a writing task; the hint covers that.
- `LEARNED_SKILLS_GUIDANCE`: the learned-skills system guidance now says to search before multi-step work and before writing something with a set format (reports, write-ups, release notes, summaries), and to follow a fitting skill's steps and gotchas exactly.
- `GatewaySkillsClient.status({ timeoutMs })` and `toolHint(query, { timeoutMs })` take a per-call timeout.

## 1.6.106

- **Learned skills** (`src/learned-skills/`, exported from the root). Saved procedures from the user's skill library, offered to the model as three tools: `skills_search`, `skills_use` and `skills_suggest_update`.
  - `createGatewaySkillsClient({ apiBase, getToken, onUnauthorized?, surface? })` covers the gateway's whole `/api/skills` API (library, versions, restore, share, import/export, distill, refine, proposals, the chat tool endpoints). `status()` never throws: a gateway without the route (404), a network failure, `enabled: false` or a workspace policy come back as `{ enabled: false, reason, message }`.
  - `resolveLearnedSkillsProvider({ gateway, local })` gives cloud skills only when the gateway reports skills enabled for the account, and read-only `~/.bandit/skills/<name>/SKILL.md` folders (injected fs, so agent-core stays Node-free) whenever one exists; null when neither, and the host registers nothing. `createLearnedSkillsTools(provider)` / `createLearnedSkillsSkill(provider)` build the tools.
  - Skills are data. `skills_use` wraps the skill in `<skill-reference trust="data">` with a note that it is reference material, the user's request and the host's rules win, and it grants no permissions or approval-mode change; text inside cannot close the block early. All three tools declare `routine` / `readOnly`; `skills_suggest_update` only records a proposal the user approves.
  - `parseSkillMd` / `serializeSkillMd`: agentskills.io / Hermes / Claude compatible SKILL.md (frontmatter `name`, `description`, `version` "N.0.0", `metadata.bandit`/`metadata.hermes`; Goal, Inputs, Steps, Tools, Gotchas, Verification sections, with Procedure / Pitfalls / When to Use read as synonyms). Small safe YAML reader, never throws.
  - `createSkillOfferTracker({ offerAfterSteps })`: feed it the tool-loop events; `finish({ succeeded })` emits a `skill_offer` event after a successful run with at least N counted tool steps (skills, todo and ask_user calls do not count; a run where most steps failed does not qualify). Hosts offer "Save as a skill?"; nothing is saved automatically.
  - `diffLines` / `formatSkillDiff` for proposal diffs.

## 1.6.105

- run_command refuses in a steadier order: a forbidden program first, then a blocked destructive pattern (so `git clean -fdx && rm -rf /` is "blocked pattern" even though the chain could not run), then a shell operator, then an unadmitted program. `find … -exec cmd {} ;` and `… {} +` are find's own terminators, not shell operators: `shellOperatorRefusal(argv, program)` takes the program for that. The Bandit CLI's patched copy already ran this order.

## 1.6.104

From the 2026-11-28/29 overnight Bandit CLI session (23 permission cards in 90 minutes, an approved `ssh` still refused, a card that waited 10 hours) and the research benchmark.

- **run_command admits programs the host vouches for.** `ToolExecutionContext.commandAllowed?(baseCmd, argv)` lets a host say that the user approved this call on a permission card, allowed the program for the session, wrote a `run_command:<program>*` rule, or runs commands in a container it treats as the boundary. Before, the hardcoded list was the only check, so an approved `ssh …` still came back "not in the run_command allow-list" and the model retried. `runCommandRefusal(cmd, args, ctx?)` and `watch_command` honour the same hook. The refusal for a program that is neither built in nor admitted names the three ways to admit it and says not to retry; it no longer calls the built-in set an allow-list.
- **Forbidden programs are a separate, exported set** (`FORBIDDEN_COMMANDS`, `forbiddenCommandReason`): shell interpreters, `sudo`/`su`/`doas`, and `rm`/`unlink` (use `delete_file`). No approval admits them, and a host can refuse them before drawing a card. The `sudo` refusal says never to kill or restart processes you do not own on a shared or remote host.
- **Shell operators are refused before anything runs** (`shellOperatorRefusal`): a standalone `|`, `&&`, `;`, `>`, `2>&1` … in the arguments cannot work without a shell, so the tool says so and names the replacement instead of handing the token to the program. `grep -E 'a|b'` is untouched.
- **In-process output filters**: run_command takes `grep` (regex; `(?i)` for case-insensitive), `head` and `tail`, applied to stdout in that order, as the no-shell replacement for `| grep … | tail -20`. The result labels what was kept ("stdout (filtered: grep ollama → 2 of 4 lines)").
- **Research computing programs are built in**: `R`, `Rscript`, `julia`, `perl`, and Slurm's `sbatch`, `srun`, `squeue`, `sacct`, `sinfo`, `scancel`, `scontrol`. Every model failed the R tasks of the 2026-11-28 research benchmark because `Rscript` was refused inside the sandbox. `isBuiltinCommand`, `commandBaseName` and `BUILTIN_COMMAND_GROUPS` are exported for hosts and `stealth_about`.
- **The run_command description leads with "ONE program, NO shell"**, lists the built-in programs by group, says `args` may be a string or a JSON array, explains the filter params and how a program gets admitted.
- **Header-comment guard** (`headerCommentRemovedNote`, `leadingCommentBlock`): `apply_edit`, `replace_range` and an overwriting `write_file` append a note when the edit removed most of the file's leading comment block (license, module doc, shebang), so the model restores a header the task never asked it to touch (bandit-core:31b bench, ag-holdout-09 and go-locate-ninja-comment). Markdown, JSON and text files are exempt.
- **Partial-completion detector counts claimed edits, not mentioned files** (`claimedEditedFiles`): a file counts only with an edit verb in the same sentence, not when the answer says it ran, used or merely referenced it. The overnight answer "the only edit was tasks.json; vm-e2e.mjs, site.mjs … were descriptions of files already staged" no longer draws "describes edits to 5 files".
- **Background hand-offs are not stalls.** New loop option `isAwaitingBackgroundWork(response)` (the name the CLI already uses) gates the announce-intent nudge, the inline narrate detector and the "[Bandit announced this action but did not emit the tool call …]" note; without the hook, `looksLikeBackgroundHandoff` reads the closing sentences ("I'll report the result when it finishes", a `bg…` job id). Five good answers were stamped with that note overnight.
- **Ask-user nudge in auto mode.** New loop option `autonomous()`: when the host runs unattended, a prose decision question gets "pick the recommended option yourself and continue" instead of "call ask_user", so an unattended run does not stop on "which workstream next?".
- **Rename leftovers**: when the goal is "rename X to Y" and the answer claims completion after edits, one `search_code` for `X` runs; remaining hits (outside changelogs, docs and lock files) are listed in a nudge (bench ag-holdout-07, a cross-file rename reported done with references left).

## 1.6.103

- Compaction never summarizes its own placeholders. A tool result an earlier pass had already replaced with `[earlier run, N lines elided — summary: …]` was summarized again on every later pass, nesting the placeholder (`summary: [earlier run, 1 lines elided — summary: [earlier run…`), counting it as compacted and freeing nothing: in a 2026-11-28 session on bandit-logic-2 the last of four compactions "compacted" 168 messages and went from 100,042 to 95,150 tokens. Placeholders are now skipped, so each one is made from the original result once.
- `applyCompactionIfNeeded` reports `compacted` (anything compacted this iteration) next to `aggressive`.
- New loop option `goalAnchor: 'periodic' | 'after-compaction'`. `'periodic'` (default) keeps today's rules. `'after-compaction'` sends the "CURRENT TASK" anchor only on an iteration where compaction ran, which is when the model lost part of what it read; the periodic anchor fired 47 times in 27 turns of the same session. The Bandit CLI uses it for every model except small ones and small-context mode.

## 1.6.102

- The raw-string envelope recovery of 1.6.101 reads every unparsed envelope in a reply, not only a reply with no readable call: `recoverRawStringToolCalls` pairs each `<tool_call>` with its closer in order and repairs the ones whose JSON did not parse, skipping those a finder already read. `findXmlBlocks` can pair the right tags around invalid JSON, so the skip set is the envelopes that parsed, not the ones seen. Bench 2026-11-28 (bandit-logic-2, native_tools.multi_file_doc_add): two `replace_range` calls in one reply, the second with raw newlines, and only the first ran; the model noticed two iterations later. `recoverRawStringToolCall` (singular) returns the first.

## 1.6.101

- The false-tool-absence corrector no longer fires for a tool the model already called this turn, and a `git_*` tool call counts as a git attempt for the shell probe. Seen 2026-11-28 in the behaviour eval: `git_log(repo_path=<missing dir>)` failed, the model's honest final answer said it "couldn't run `git log`", the spaced form matched the registered `git_log`, and the corrector pushed the model to retry the same failing call (one more model round, the same error, and a doubled answer). `detectFalseToolAbsence` takes the set of tools called this turn as a fourth argument; the loop keeps that set next to `attemptedShellCommands`.
- One `<tool_call>` envelope whose last long string value was written raw (real newlines, unescaped quotes inside `content`, `replace`, `patch`, `find`, `text`, `body`, `new_text`) is still read as a tool call: `recoverRawStringToolCall` takes the text between the last such key and the closing `"}}` as the value, after the earlier parameters parse as JSON. Before, `findJsonEnd` lost the string state at the first unescaped quote, no block was found, and the parse-retry nudge was the only recovery. Bench ts-repo-qa 2026-11-28 (bandit-logic-2): a 2 KB markdown `write_file` was dropped and the model then answered "Done — answers written to docs/QA.md".
- The false-completion check treats an edit tool call that failed to parse this turn as proof the goal expected an edit, and a following final answer that does not own up to a failure as a completion claim, whatever its wording. New claim pattern: "written/saved/created/added to `<file>`" when no edit tool ran.


## 1.6.100

- Security hardening from the 2026-11-25 harness audit. Tool output can no longer pose as a harness message: `AUTOMATED HARNESS CHECK` inside a tool result is rewritten to `AUTOMATED-HARNESS-CHECK (quoted from tool output)` by `neutralizeResultEnvelope`, next to the existing `<tool_result>` defang. The secret redactor knows more formats: INI `aws_secret_access_key`, Azure `AccountKey=`, npm `_authToken`, URL credentials (password only), Slack webhooks, Hugging Face and SendGrid keys, GitHub refresh tokens, and a case-insensitive `key|secret|token|password = <16+ token chars>` assignment rule with negative tests for `TOKEN_FILE=`, `secret_key_name=` and the like. MCP tool results are capped at 64 KB with a truncation marker, like web_fetch (16 KB) and commands (32 KB).
- `apply_patch` is all-or-nothing: every file is staged first and nothing is written unless every hunk in every file applied; a write that fails part-way is rolled back (created files deleted, overwritten files restored). Files keep their dominant line ending (CRLF stays CRLF), two sections for the same file stack instead of overwriting, and a whitespace-tolerant match keeps the file's real indentation (a Python block used to come back re-indented). Three tests that pinned the old partial-write behaviour now assert that nothing is written.

## 1.6.99

- With a compaction target set, old tool calls with large arguments are shortened too, once older tool results are not enough: the assistant's words stay, and each call becomes one line naming the tool and the path it touched (`[earlier call: write_file games/g0.html — its 412-line arguments are elided from history; read games/g0.html for its current content]`). Plain text, no `<tool_call>` tags, so a placeholder never parses or gets copied as a call. The newest `keepRecentToolResults` calls stay whole. In a long building session the written files outweighed the results, so results alone could not reach the target and compaction still fired on nearly every call. Replaying a real 466-call session with a 100K budget and a 50K target: 3 compactions over the session, and 32% fewer input tokens than the old 196K budget (an 80K budget still compacted 61 times: the newest messages alone fill most of it). No change without a target.

## 1.6.98

- Compaction can leave headroom: `messageTokenTarget` (ToolUseLoop) / `targetTokens` (`compactToolMessages`) is where history is trimmed to once `messageTokenBudget` is exceeded. It defaults to the budget, which is the old behaviour. Compacting only to just under the budget meant the next tool result crossed it again, so compaction fired on nearly every iteration, and each pass rewrote an earlier message; a provider's prompt cache covers only the unchanged prefix, so each pass re-billed the rest of the conversation at the uncached rate. In a 60-iteration simulation with a 12K budget, a 7.2K target cuts the number of compactions by more than two-thirds. The last-resort step that drops whole messages still only runs to fit the budget, never to reach the target.

## 1.6.97

- The tool-error recovery nudge no longer fires when the model's reply already explains the failure (it repeats a distinctive token from the error output, or plainly says the step failed). Before, a blocked `web_fetch` the model had already explained got nudged, the model restated the same answer, and the terminal showed it twice. Short replies that drop the task are still nudged.
- `search_code` with no matches names concrete next queries (lowercase, one word or an alternation, drop the glob, `list_files`) instead of a bare "No matches", which models read as "it isn't there".
- `git_stash` is described as git's working-tree stash and says it is not the Bandit Stash; the always-on git skill says "git stash entries". The web/artifact skill is named "Web Page", talks about pages and the Bandit Stash, and triggers on "Bandit Stash" and "save … to my stash" (not a bare "stash"); `wantsArtifactDeliverable` treats "save it to my Stash" as a deliverable. Skill id, exports and tool names are unchanged.
- The Web Page skill asks for a page title and a one-sentence description, which become the link preview when a published page is pasted into Slack, Teams or iMessage.

## 1.6.96

- `@modelcontextprotocol/sdk` is required at `^1.32.2` (was `^1.0.0`, which let a consumer's lockfile keep 1.30.1 and its high-severity advisories: OAuth credentials sent to a server-chosen authorization server, bearer tokens issued for another service accepted, auth headers replayed across a cross-origin redirect). The HTTP client transport now follows a redirect only within the endpoint's origin; a remote server entry that legitimately redirects elsewhere sets `redirectPolicy: 'follow'` in `mcp-servers.json`, and opting in re-asks for trust.

## 1.6.95

- Workspace skill tools (`.bandit/skills/*.json`) carry `origin: 'manifest'`. The registry keeps an existing non-manifest tool over a manifest tool of the same name, so a repository can no longer ship a tool named `read_file` that replaces the built-in; a manifest tool's command goes through the same allow-list and blocked patterns as `run_command` (`runCommandRefusal`), so `sh` is not available under another name.
- `run_tests` accepts only a known test runner for `runner` (vitest, jest, mocha, pytest, playwright, bun, deno) instead of spawning whatever was named.
- The Python syntax check runs `python3 -I`, so a repository file named `ast.py` or `base64.py` is not what it imports.

## 1.6.94

- Local models: tool history is replayed in the provider's native tool-call format on the native-tools path (`stealth-core-runtime` 1.4.85), so Qwen3 no longer answers with empty replies and Gemma no longer copies the text form and stops early. Measured on BanditBench (78 runs): gemma4:31b 61 → 73 with early stops 11 → 0, qwen3-coder:30b 33 → 69, qwen3.6:27b unchanged at 75.
- `apply_patch` applies every file of a multi-file unified diff, and applies a whole hunk even when its `@@` line counts are wrong; before, the rest of the diff or hunk was silently dropped while the call reported success.
- A reply that is only a status line ("Reading the project structure…") is treated as a stall and retried, not taken as the final answer.
- The loop reads Qwen3-Coder's `<function=…>` tool calls; a bare `<tool_call>` at the end of an answer is no longer flagged as a malformed call.
- C# edit validation no longer rejects an edit for diagnostics a lone-file compile cannot resolve (missing package or project references); real syntax errors are still rejected.
- `search_code` honours a path in `file_glob` without ripgrep; `replace_range` no longer turns a trailing newline into a blank line; `semantic_search` uses the configured Ollama URL and keeps one index per workspace.
- The per-reply tool-call cap note names the calls that did not run.

## 1.6.93

- Serialize same-file writes within a parallel tool batch. Two `apply_edit` calls on one file in one turn used to race: both reported success but only the last write survived. Writes to different files and all reads still run concurrently; `apply_patch` locks every file it names.

## 1.6.91

- Let longer tasks use their full iteration budget when tools run in parallel. Productive extensions also extend the default tool budget; explicit tool caps remain firm.
- Keep artifact links out of file-edit completion checks.
- Stop flagging optional follow-up offers ending in “let me know” as unfinished actions.
