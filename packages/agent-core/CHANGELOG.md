# Changelog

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
