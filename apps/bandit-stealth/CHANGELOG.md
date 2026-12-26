# Changelog

All notable changes to **Bandit Stealth** are listed here. Versions follow the extension's own release cadence.

## 1.7.466

- **Seasonal effects on the empty chat:** a little snow in December (to 5 January) and small fireworks at New Year, for 20 seconds when the panel loads or until you press a key. Never with reduced motion or a screen reader. Turn them off with `banditStealth.seasonalEffects`, or here and in the CLI with `"seasonalEffects": false` in `~/.bandit/config.json`.
- **Windows: Bandit's logs stay out of git.** On Windows the extension never wrote `.bandit/.gitignore`, so turn logs and checkpoints, which hold your prompts and parts of your files, showed in `git status` and could be committed. The file is now written at the first message in a project, also in one that already has a `.bandit` folder without it. A `.gitignore` you already have there is kept. Logs that are already in git stay there; `git ls-files .bandit` lists them, and `git rm -r --cached --ignore-unmatch .bandit/turns .bandit/checkpoints` and a commit stop git from following them and keep your copies. Take care: when colleagues pull that commit, git deletes those files from their folders, so they should copy first what they want to keep. Old commits still contain them.
- **More of Bandit's private files stay out of git**, on every system. `.bandit/.gitignore` now also lists `tool-details/` (a copy of each tool call with its input and output), `active-turns/`, `plans/`, `migration-preview/`, `agent-report.json`, `embeddings.json`, `workspace-index-v1.json` and unfinished `*.tmp` files. An older list that nobody edited is updated at the first message in a project; if that file is in git, it shows as changed once, so commit it. A list you edited stays as it is: add the names yourself. Files that are already in git stay there; `git ls-files .bandit` lists them.

## 1.7.465

- File deny rules cover writes inside quoted shell commands such as `sh -c 'echo x > security/file'` and nested shell invocations. A shell allow rule cannot override a denied destination.

## 1.7.464 (2026-12-07)

- **Permission rules match the file, not the spelling.** A workspace rule such as `"deny": ["write_file:security/**"]` now also stops `./security/x`, `security/../security/x`, an absolute path to the same file, backslash and mixed-case spellings on Windows and macOS, a symlink into `security/`, an `apply_patch` whose body edits a file there, and a command that writes one (`rm`, `mv`, `cp`, `sed -i`, `tee`, `>`, `git checkout --`). Allow rules only match the canonical path, so `docs/../security/x` no longer rides an allow on `docs/**` (host-kit 0.4.87).

## 1.7.463 (2026-12-06)

- **The security guard is on by default.** The built-in guard that stops a catastrophic tool call before it runs (`rm -rf /` and similar, piping a downloaded script into a shell, disk wipes, credential exfiltration, writes to system and credential paths) used to be off in the extension unless `security.guard.enabled` was set to `true`, while the Bandit CLI and the agent runner ran it by default. It now runs here too unless you set `"security": { "guard": { "enabled": false } }` in `~/.bandit/settings.json` or a trusted workspace's `.bandit/settings.json`; your own `blockCommands` and `protectPaths` still apply.

## 1.7.462 (2026-11-28)

- **Follow-up prompts start answering sooner on local models.** The start of the prompt (tool list and system prompt) now stays byte-identical from one prompt to the next, so Ollama reuses what it already processed instead of reading the whole conversation again. Three things used to change it every turn: the auto-context block (open editor and changed files, with `banditStealth.autoContextEnabled` on) sat inside the system prompt; skills and their tools were picked from the latest prompt only, so "fix the failing test" then "now explain it" dropped the testing skill; and the skill-writing guide came and went the same way. The auto-context block now rides in a `[Context for this message]` note just before your prompt, and skills, the skill guide and on-mention MCP servers stay on for the rest of the conversation once a prompt triggers them. Cloud providers that bill a repeated prompt start at the cached rate benefit the same way.

## 1.7.461 (2026-11-28)

- **Opening your home folder no longer warns about your own settings.** With the home folder open as the workspace, its `.bandit` folder is `~/.bandit`, where your own Bandit settings live. host-kit read `~/.bandit/settings.json` twice there: once as your settings and again as an untrusted project file, so the extension warned `Bandit ignored part of .bandit/settings.json in "mark": permissions.allow`, and with the home folder trusted every hook would have run twice. Your `~/.bandit/settings.json` and `settings.local.json` now load once, in full, as your settings (host-kit 0.4.79). The home folder is recognised by any spelling of it: a symlink, different letter case, a trailing separator or a Windows 8.3 short name such as `C:\Users\HOMEUS~1`. Only the home folder itself: a project under it with its own `.bandit` folder stays untrusted until you trust it, and a project without one sees `~/.bandit/settings.json` only as your settings, as before.
- **"Trust this folder's .bandit settings" refuses folders that are too broad.** In the home folder it says there is nothing to trust. On a folder above the home folder or a drive root (`C:\`, `/`) it refuses, because trust covers every folder under it.

## 1.7.460 (2026-11-28)

Fixes found by testing 1.7.459 hands-on in Windows 11 and Ubuntu 24.04 virtual machines, with and without Python installed.

- **A failing project script is reported as failed.** When an agent plan ran the project's `lint` or `test` script and the script exited with an error, the step still said "Scripts succeeded" (the run is allowed to continue past a failure, and that was mistaken for the result). It now says "Some scripts failed", marks the failing script, and shows its error output.
- **Windows: absolute paths inside the workspace are accepted whatever the drive-letter case.** VS Code reports the workspace as `c:\...` while tools and models usually write `C:\...`; plan reads and writes of such a path inside the workspace were refused as "outside project root". Windows paths are now compared without case. Paths outside the workspace, including a sibling folder whose name starts with the workspace name, are still refused.
- **Windows: an installed Python is found again for the `.py` syntax check.** The Python probe replaced the Windows `Path` with three macOS/Linux folders, so Python was never found on Windows unless `banditStealth.pythonPath` was set. The probe now uses your `Path` as it is. Nothing changes when Python is not installed: the check is skipped silently.
- **Long command output keeps non-English text intact.** Output from a plan command was decoded piece by piece, so a character split between two reads (common in output over 64 KB with accented letters, CJK or emoji) turned into "�". Output is now decoded as one stream.

## 1.7.459 (2026-11-28)

- **Python is no longer required.** Plan steps that scan the project, read and write files, run a command or build a diff used to run in a Python helper (`bandit_agent.py`), so on a machine without Python 3 the extension showed an "install Python" warning at startup and a modal error when a plan ran. These steps now run inside the extension, the helper is gone from the package, and neither prompt appears. Results, error messages, the 400-file and depth-5 scan limits and the rule that reads and writes stay inside the workspace are unchanged; commands still run in `/bin/sh` (`cmd.exe` on Windows) only after the same approval as before. Saved plans keep working. If Python 3 is installed it is still used, silently, to syntax-check `.py` files the agent writes; `banditStealth.pythonPath` now only affects that check.
- **A failed plan command no longer opens the Python error.** Any failed step (a command exiting non-zero, a missing file) used to be reported as "Bandit Stealth requires Python 3 to run agent tasks." It is now reported as the step's own error.
- **Tighter workspace boundary for plan reads and writes.** A path such as `../app-secrets/key.txt` from a workspace named `app` was accepted because the old check compared text prefixes; it is now refused like any other path outside the workspace.

## 1.7.458 (2026-11-15)

- **The Bandit ninja is the thinking indicator.** The status line in the chat now leads with the Bandit mark instead of the glowing orb. Its eyes glance left and right while the model thinks, a band of light crosses its visor while a tool call is being written, and it blinks while the reply streams in. The mark is 28 px so the eyes are readable, it takes your theme's muted text colour, and the phrase after it ends in three small bouncing dots. Screen readers hear one status ("Bandit is thinking", "Running read_file", "Writing") instead of the changing phrase. With reduced motion turned on in your system, the mark stays still and the dots become a plain "…".
- **Bandit can look up your earlier Bandit chats.** When you are signed in to Bandit Cloud and using it as the provider, the agent has two new tools: `search_conversations` finds your past Bandit conversations by words in their titles or messages, and `read_conversation` reads one of them, so questions like "what did we decide about pricing last week?" are answered from what was actually said rather than guessed from a title. They only reach your own conversations that are synced to your Bandit account: never other people's chats, never chats kept local (sync off or a local model), never history from other AI assistants. Like the other Bandit Cloud tools they ask before running by default, the approval card names the Bandit Cloud host and the search words, plan mode does not run them, and they are not offered with Ollama, another provider or offline mode.

## 1.7.457 (2026-11-15)

- **New Stealth icon.** The extension has a new icon in the Marketplace and the Extensions view, and a cropped version of the mark that fills its slot in the activity bar, the chat panel and the settings footer. The activity bar icon still takes the colour of your theme.
- **Clearer wording about where Ollama requests go.** The Ollama provider and `/insights` setting descriptions no longer say "private" or that data never leaves your machine; they say your prompts go to the Ollama server you configured, which may be another machine. The README links the list of every connection Bandit makes and the security page.
- **Long replies are read aloud in full with Bandit Cloud.** Bandit Cloud refuses a speech request over 4,000 characters, so a long reply is now sent as chunks of at most 3,500 characters, split at paragraph and sentence breaks (never mid-word), and played back to back with the next chunk fetched while the current one plays. Stop cancels the chunk being fetched and nothing more is requested. Each chunk counts as an ordinary request toward your daily speech allowance; if one is refused (for example the allowance is used up), reading stops and the reason is shown. OpenAI, ElevenLabs (your own key), Piper and custom servers are unchanged.
- **Read-aloud uses Heart by default, and Bandit Cloud has four voices.** With Bandit Cloud TTS, Settings → Voice now offers Heart (American woman, the default), Michael (American man), Emma (British woman) and George (British man) instead of a free-text box; the old default was the ElevenLabs voice Brian. A saved older Bandit voice is moved to the nearest of the four the next time the extension starts (Brian, Liam, Ryan and other premium voices become Michael; Jessica and Matilda become Heart), at the scope it was saved in. With OpenAI, ElevenLabs (your own key), Piper or a custom server, `banditStealth.voice.voiceId` is still that provider's voice and is not changed.
- **Artifacts are now Bandit Stash.** The cloud tools that save a workspace file and return a link describe it as your Bandit Stash, and report in Stash words (`Saved "report.html" to your Bandit Stash (private)`, `3 item(s) in Bandit Stash`). The approval card reads "Saves report.html to your Bandit Stash". Tool names are unchanged (`publish_artifact`, `share_artifact`, `list_artifacts` …), so allow rules and managed-policy deny lists keep working, and old `/artifacts?a=` links still open. The agent's `git_stash` tool now says it is git only, so "save this to my stash" goes to the Bandit Stash, not `git stash`. The plan and report files under `.bandit/plans/` ("Plan artifacts") are a different thing and keep their name.

## 1.7.456 (2026-10-31)

- **A repository's `.bandit` settings need your trust.** A cloned repository's `.bandit/settings.json` could run its `hooks` as shell commands on your machine from the first tool call, add `permissions.allow` rules, and set `permissions.mode: "dangerous"`, without asking. Until you trust the folder, its `.bandit/settings.json` and `.bandit/settings.local.json` can now only narrow what Bandit does (`deny` and `ask` rules, a narrower mode, offline mode, extra guard rules); hooks, allow rules, a wider mode and `security.guard.enabled: false` are ignored. The first turn in such a folder shows a notice naming the file and what was ignored, with **Trust this folder** and **Not now**. Trusting goes through the new command **Bandit Stealth: Trust this folder's .bandit settings**, which confirms what it enables before anything changes; **Stop trusting this folder's .bandit settings** reverses it. Trust is remembered per folder in `~/.bandit/trusted-workspaces.json`, shared with the CLI (`BANDIT_TRUST_PROJECT_SETTINGS=1` for CI). "Always allow" choices you made from a permission card keep working in an untrusted folder, and your own `~/.bandit/settings.json` is always honoured. Bandit does not offer its own trust while VS Code has the workspace in Restricted Mode, and the extension now declares that it does not run there.
- **Ask mode asks for anything that is not read-only.** Only the known read-only tools (`read_file`, `list_files`, `search_code`, `git_status`, `git_log`, `git_diff` and the like, plus read-named tools of an MCP server marked `"local": true`) run without a card by default. `watch_command`, `test_run`, the git writers and any tool a workspace skill defines used to run on their name alone. Auto mode is unchanged.
- **Persistence and remote-access actions always ask**, in every mode, and no saved grant covers them: writes to shell start-up files, LaunchAgents, cron, systemd units, git hooks and config, `authorized_keys` and the Windows Startup folder; `crontab`, `launchctl`, `schtasks`, `systemsetup`, `ssh -R`, `autossh`, `ngrok`, `cloudflared`, `socat`, `osascript … do shell script`, `find -exec` and `-delete`. `apply_patch` targets are checked like any other path. `git` reads with `--output`, `-c`, `--ext-diff` or `--textconv`, `yq -i`, `npm run-script`, and a build or test run outside the workspace are no longer treated as read-only or routine.
- **A repository's `.vscode/settings.json` can no longer change Bandit's gate or endpoints.** `agent.permissionMode`, `agent.autoApproveEdits`, the Bandit, OpenAI-compatible and Ollama URLs and headers, the voice URLs, `gatewayUrl`, `pythonPath`, `systemPrompt`, `useTerminal`, `insightsAi` and `feedbackUrl` are user settings now, and the mode pill and the cycle command write to your user settings instead of the repository's.
- **Remote-control turns stay in plan mode.** A turn sent from the web UI runs read-only whatever the local mode is, and a remote prompt starting with `!` or `/` is refused.
- **Workspace skill tools cannot replace built-ins or skip the command allow-list.** A `.bandit/skills/*.json` tool named `read_file` no longer replaces the built-in, and its command goes through the same allow-list and blocked patterns as `run_command`. `run_tests` runs only a known test runner, and the Python syntax check runs `python3 -I`.
- `search_code` passes the pattern after `--`, so a pattern shaped like an option stays a pattern. On Windows, `run_command` arguments containing `& | < > ^ %` are refused. The Pull Model button runs only an id that looks like an Ollama model reference.

## 1.7.455 (2026-10-22)

- **Queued messages are editable and never lost.** Messages sent while the agent works are listed above the composer; each can be edited or removed. Stop, or a turn that fails, puts the queued messages back in the composer unsent instead of dropping them or sending them into the same error. The queue survives a window reload. You can now type and queue while an approval or question card is open without answering it, and Stop answers an open card (denies an approval, dismisses a question).
- **Stop no longer re-sends what it put back** in the composer (seen in code-server, where the Stop button turned into Send during the same click).
- **Tools that contact another host ask first.** `web_fetch`, `web_search`, `fetch_image`, `git_push`, `git_pull`, the Bandit Cloud artifact tools and MCP tools from servers not marked `"local": true` used to run without a prompt in the default `ask` mode. They ask now, and the card shows the full URL, the search text or the git remote's URL. Plan mode refuses them; allow rules and auto mode work as before.
- **`fetch_image` refuses private, loopback and link-local addresses**, like `web_fetch`, and is no longer treated as read-only.
- **Remote images in chat replies load only when you click them.** The panel's content security policy no longer allows remote images; a click fetches that one image through the `web_fetch` address guard.
- **Voice follows the chat provider.** The new default `auto` uses Bandit cloud voice only while chat uses Bandit cloud. With Ollama or an OpenAI-compatible server, text and recorded audio are never sent to Bandit cloud, even with a saved key; pick a local provider (Piper, a Whisper server) to use voice.
- **Offline mode.** `banditStealth.offline`, `BANDIT_OFFLINE=1`, `"offline": true` in `.bandit/settings.json`, or `network.offline` in the machine policy file leaves the configured model server as the only host Bandit contacts.
- **Artifact and image tools** are offered only while the chat provider is Bandit cloud.
- **Your Bandit key is checked with a POST body**, no longer as `?key=` in the URL.
- **MCP servers receive your Bandit key only if they opt in** (`"auth": "bandit"`).
- **models.dev is skipped** for a model server on `localhost` or your local network, and with `BANDIT_NO_MODELS_DEV=1`.
- **`/insights` report** embeds its logo instead of loading it from cdn.burtson.ai.
- **`.bandit/.gitignore`** is written when Bandit creates `.bandit/`, so turn logs and checkpoints stay out of git.

## 1.7.454 (2026-10-19)

- **Diff reviews stay on your machine.** Apply, Explain and Discard used to send the file path and the first 120 lines of the diff to the Bandit feedback endpoint, whichever provider you used. Nothing about a diff is sent now.
- **Thumbs ratings are sent only when you click one, are signed in to Bandit, and have `banditStealth.feedback.enabled` on.** With Ollama or any other provider nothing is sent, and a failed send no longer falls back to sending the rating through the chat model.

## 1.7.453 (2026-10-18)

- **New conversation, history and settings live in the view's title bar.** They are VS Code title-bar buttons now, with trace logs and Open in Terminal under the `…` menu, and the view title shows the conversation name or the page you're on. The in-panel circle buttons are gone, so the settings button can no longer be cut off in a narrow side bar.
- **The panel follows your VS Code theme and font.** Buttons, inputs, badges, focus rings and text use VS Code's theme colours and UI font in light, dark and high-contrast themes and in Cursor. Headings and labels are sentence case instead of spaced capitals.
- **Settings is easier to scan.** Sections have names as well as icons and can be reached with the arrow keys, the account shows as one row (name, email, plan, credits, masked key), and nothing overflows at 300px. The "Set API Key" command now opens Settings → Account, and Settings opens on Account for Bandit users instead of Providers.
- **A quieter start page.** A smaller logo, one line of copy, and three starter prompts that fill the composer.

## 1.7.451

- **Remote sessions reconnect after a silent drop.** The runner inbox now reconnects when it receives no bytes for 60 seconds (the gateway pings every few seconds), so a dropped tunnel or a laptop that slept no longer leaves the session hanging. The inbox reader also accepts CRLF line endings and ignores gateway keepalive pings.

## 1.7.450

- **The extension activates again on a clean install.** 1.7.448 reached the Marketplace with an empty `node_modules` and failed on `Cannot find module '@burtson-labs/agent-adapters-vscode'`, so the panel stayed blank. The extension host is now one bundled file with no runtime dependencies; the build refuses to package anything that still needs `node_modules`, and CI checks the VSIX before it is published.

- **Gemma 4 e4b and 12b use native tool calls in Ollama.** Both models now get tools through Ollama's tool channel instead of the text protocol, which finished the same edit task more often in testing (e4b 7/7 vs 5/6, 12b 5/5 vs 2/5). Gemma 4 e2b stays on text.
- **A wrong tool name points at the right tool.** When a model calls a tool Bandit doesn't have, such as `edit_file`, the error names the matching tool (`apply_edit`) or the closest match instead of only saying the tool is unknown.

## 1.7.449

- **Approval cards can't answer twice.** A double click or a shortcut followed by Esc sends one decision, and a request you already answered doesn't come back when the extension re-sends it after a reconnect. The choices read as buttons to screen readers, and the deny-notes box has a label.
- **Question cards are keyboard complete.** Arrow keys, Home and End move between question tabs, each question is labelled for screen readers, and Enter that confirms an IME candidate no longer submits the form.
- **Usage meters say "Unknown" instead of guessing.** Token counts a provider never reported show as unknown rather than 0, and a usage window with no reported limit no longer draws a full bar.
- **Enter that confirms an IME candidate no longer sends your prompt** or picks a slash command.

## 1.7.448

- **Bandit can generate and edit images in the repository.** Signed-in CLI and editor turns get a `generate_image` tool that accepts an optional reference image and mask, saves the result inside the workspace, and rejects path escapes.
- **GPU handoff is graceful.** Bandit claims the image worker only when needed, releases it after the job, and waits for local Ollama inference to recover before continuing the agent loop.
- **Generated cloud copies expire.** Reference uploads, rendered images, metadata, and in-memory job records use a 24-hour retention window backed by an application reaper and MinIO lifecycle rule.

## 1.7.447

- **Approval cards show the full `run_command` line.** Mobile/remote mirrors and the shared PermissionCard no longer ask you to approve a blank "Allow this run_command?" — cmd + args (and a primary fallback) render in the monospace block.
- **PDF without the Python install spiral.** CLI adds `render_pdf` / `preview_pdf` (Chrome headless, no headers/footers). Prompts stop steering toward weasyprint/playwright/fpdf2 for ordinary PDF work. Gateway `create_file` `format=pdf` is the cloud path.
- **CLI xterm harness scaffold** under `ops/demo-videos/harness/cli-xterm/` for Playwright screenshots / future self-improve loops.

## 1.7.445

- **The cloud runner service is locked down.** It now requires a bearer token, refuses to listen on a public interface without one, keeps every request inside a configured workspace root, runs tool calls through the same permission gate the editor uses, tags each request with a correlation id in structured logs, stops a turn the moment the caller disconnects, and ships as a non-root container. Its security behavior is covered by a new test suite.
- **Dependency advisories are now a build gate.** Vulnerable transitive packages were raised to fixed versions, and CI fails on any new high or critical advisory in the shipped tree (with a dated, reviewable exception list). Lint runs on every pull request.

- **`web_fetch` can't be steered into your private network.** A page or prompt could previously talk the agent into reaching loopback, your LAN, or a cloud metadata endpoint — by pointing a public-looking hostname at an internal address, by redirecting to one mid-fetch, or by disguising the address (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`, `[::ffff:127.0.0.1]`). `web_fetch` now resolves a URL once, rejects it if *any* address it resolves to is private or reserved, and connects to exactly the address it checked. Redirects are followed one hop at a time with the full check re-run on every target, capped at 5 hops, and can never drop to `file:`/`data:`.
- **Blocked fetches say what tripped them.** The message names the address that failed the check, so "why can't it read this URL?" is answerable at a glance. Pointing the agent at internal docs on purpose still works with `BANDIT_ALLOW_PRIVATE_WEB_FETCH=1`.
- **Your API keys now live in the OS keychain, not `settings.json`.** The OpenAI-compatible key, the speech-to-text and text-to-speech keys, and the Tavily key were stored as plain settings — which meant a workspace-scoped key could be committed to a repo, and a user-scoped one synced between machines in cleartext. They move to secure storage automatically the next time Bandit starts; nothing to re-enter, and every command works the same. The Tavily key still mirrors to `~/.bandit/config.json` so the CLI sees it.

## 1.7.444

- **Bandit can email you an artifact.** New `email_artifact` tool: after publishing, the agent can create a share link and email it to a recipient — the delivery half of the nightly morning brief (the cluster bench job now ends by having Bandit write, publish, and email a short report on its own scores).

## 1.7.443

- **Bandit now learns as you work, out of the box.** Learning memory (repo lessons distilled into `.bandit/lessons.md`) and next-prompt suggestions are ON by default — turn either off with `/lessons off` / `/suggest off` (CLI) or the extension settings. Lessons only distill from turns that actually used tools, and now capture which tools ran and whether the turn errored, so what's learned is sharper.
- **Lessons can graduate.** `/lessons promote` copies a repo's lessons to `~/.bandit/lessons.md`, which loads in every workspace — a lesson learned once applies everywhere.
- **`/memory consolidate`** merges duplicate BANDIT.md / CLAUDE.md / AGENTS.md into one canonical file so the three conventions stop drifting apart.

## 1.7.442

- **Revising an artifact no longer stalls on "warming up".** Fetching an artifact to revise was flooding the model with the entire file in one gulp, which made the very next reply look like a 120-second cold start (and could force a model reload). Artifact content is now sized sensibly — typical artifacts come back inline; large ones go to a workspace file for targeted edits — and the response watchdog now measures the real payload, so big turns get the patience they actually need.

## 1.7.441

- **Revising an artifact is robust to the link form.** `get_artifact` / `update_artifact` now resolve the artifact from any link — the dashboard URL, the raw storage URL, a bare key, or even a URL with the wrong host — since only the artifact key matters and the request always goes to the right place. Fixes a case where Bandit got a spurious "not found" on the first try and had to hunt through your artifact list.

## 1.7.440

- **Revising an artifact reads it from the cloud, not a local file.** `get_artifact` now hands Bandit the current published content directly (straight from the API) instead of saving it to disk and forcing a second read of that file. A revision now works from what's actually published, in one step — no confusing "reading from the filesystem" detour.

## 1.7.439

- **Revise from the link you were handed.** Paste the artifact link Bandit gave you (the dashboard link) and `get_artifact` / `update_artifact` resolve it directly — before, only the raw storage URL worked, so revising from the shared link failed and Bandit had to hunt for it.
- **Less pestering on "make it nice".** When you ask Bandit to polish an artifact or follow your UX guidelines, it now applies its house style (mobile, light + dark, line icons) instead of asking what the guidelines are. It only asks about things it genuinely can't infer — a logo, brand colors — and only on bigger from-scratch builds.

## 1.7.438

- **Revise a published artifact in place.** Bandit can now pull an artifact you already published back into the workspace (`get_artifact`) and republish your edits to the **same link** (`update_artifact`) — so "tweak that report" or "add a section to the dashboard" updates the existing artifact instead of minting a new one. Works from the CLI and the editor.

## 1.7.437

- **Bandit builds nicer HTML artifacts.** When you ask for an HTML page, report, dashboard, or anything Bandit will publish as an artifact, it now designs for it: a mobile-friendly responsive layout, light + dark theme (follows your system, with a toggle), crisp inline line-icons, and a clean self-contained page. It may also briefly ask how polished you want it — branding, colors, imagery — before building. The same bar applies to artifacts published from a graph run.

## 1.7.436

- **Graph answers render like a normal turn.** When a prompt runs as a graph in the CLI (e.g. "research X and publish a briefing"), the synthesized answer now renders with headers, bold, lists, and tables instead of printing raw `#` / `**` / `| … |` markup — matching how a normal turn already looks. Graph research nodes can also reach the web again (`web_fetch` / `web_search`).

## 1.7.435

- **"Research this and publish a briefing" now fans out.** In the CLI, when you ask Bandit to research a few things and turn them into a shareable report/briefing/page, it runs the research in parallel as a graph and the final step publishes the artifact and hands you the link — instead of working through it one source at a time. Only that final step can publish; the research stays read-only, and it's signed-in only (publishing is a cloud feature). Pure research/analysis (no "publish") still runs fully read-only. `BANDIT_GRAPH=0` opts out.

## 1.7.434

- **Bring archived artifacts back yourself.** Artifacts that haven't been touched in a while move to cold storage to free space; opening one now tells you it's archived instead of failing cryptically. Restore it on demand from the CLI with `bandit artifact restore <url>` (or `unarchive`), or just ask Bandit to — it has a new `restore_artifact` tool. You can also move one to cold storage early with `bandit artifact archive <url>` to free space now.

## 1.7.433

- **Keyboard shortcut for the permission mode.** Cycle ask → auto → plan in the VS Code extension with **Alt+Shift+P** (or click the mode chip in the status bar) — matching the CLI's quick mode switch.

## 1.7.432

- **Graph plans can research the web again.** Nodes in a `/graph` run can now use `web_fetch`, `web_search`, and the other read-only tools (PDF/memory/artifact reads, image checks) — they were previously limited to reading local files, so a "research X on the web" node came back empty and fell back to what the model already knew. Read-only is still enforced (no edits, no shell); the web is just readable now.

## 1.7.431

- **Images in artifacts just work.** When Bandit builds an HTML artifact with an image — a remote URL, a local file, or an image you pasted — it now **inlines the image into the file on publish**, so the artifact is self-contained and renders anywhere. No more broken images or watching Bandit hunt through a dozen searches for a "hotlinkable" URL (most direct image links are blocked in the browser but fetch fine server-side). A new `fetch_image` check lets Bandit confirm an image is usable before embedding it.

## 1.7.429

- **Published artifacts give you a link that actually opens.** Publishing (from the agent or the CLI) now hands back a **Stealth dashboard link** that signs you in and shows the artifact — instead of the raw storage URL, which (being private) returned an "Authorization header missing" error when opened in a browser. Click it → you're in the dashboard viewing it, where you can also share or delete it.

## 1.7.428

- **Bandit can see and tidy up your artifacts.** Ask "what have I published?" and Bandit lists your artifacts; ask it to "delete that draft" and it removes the right one (deleting also revokes the artifact's share links). Two new tools — `list_artifacts` and `delete_artifact` — round out publish/share so the whole artifact lifecycle works in a turn. The dashboard also gains an **All / Private / Team filter** so team artifacts are easy to browse.

## 1.7.427

- **Switch an artifact between private and team anytime.** Toggle it from the Artifacts dashboard ("Make team" / "Make private") or the CLI (`bandit artifact scope <url> team|private`) — no need to re-publish. Any live share links you've handed out keep working across the switch. (Also: the Artifacts button now appears in the desktop app, not just the browser.)

## 1.7.426

- **Private artifacts are now truly private.** An artifact's own URL requires you to be signed in — outside viewers can only open a **share link** you create, which stays expiring and revocable. Publishing says so plainly and points you to `bandit artifact share`/`email`; `/insights --share` now hands back a real openable share link. Added `/artifact share | email | shares | unshare` inside the CLI too. (A dead or revoked link now shows a friendly page instead of a raw error.)

## 1.7.425

- **Email a share link.** `bandit artifact email <url> <recipient> [--expires 7d] [--message "note"]` creates an external link and emails it — the recipient gets a clean message with a "View artifact" button, no Bandit account needed. You can also email a link straight from the Artifacts dashboard's Share panel. Links still expire and revoke like any other.

## 1.7.424

- **Bandit can share externally for you.** Ask Bandit to "publish this and give me a link I can send a client" and it now mints an **expiring, revocable external link** itself — no separate command. The link works for anyone (no Bandit account), auto-expires, and you can revoke it from the dashboard or `bandit artifact unshare <token>`.

## 1.7.423

- **Manage & share right where you publish.** Publishing an artifact now prints a link to your **Artifacts dashboard** so you can jump straight to it to create external share links, revoke them, or delete the file — from the browser. The dashboard's new **Share externally** panel lets you mint an expiring link (1/7/30 days), copy it, see view counts, and revoke — no CLI needed.

## 1.7.422

- **External share links — controlled.** `bandit artifact share <url> [--expires 7d]` mints a link anyone can open (even people without Bandit) that **auto-expires** and you can **revoke anytime** with `bandit artifact unshare <token>`. `bandit artifact shares <url>` lists a file's active links (with view counts). There's a per-account cap on active links, and deleting an artifact kills its links — so external exposure stays bounded.

## 1.7.421

- **Smoother cold starts.** Cloud models now warm up in the background the moment Bandit boots, so your first prompt after a break isn't stuck waiting for the model to spin up. And if a request ever does catch a cold model, you get a friendly "warming up…" note instead of timeout internals and env-var suggestions. (Skips local models; set `BANDIT_NO_WARM=1` to opt out.)

## 1.7.420

- **Private or team artifacts, your choice.** Artifacts are now **private to you by default** — teammates no longer see them in `bandit artifact ls`. Add `--team` to publish into your team's shared space: `bandit artifact <file> --team`, `/insights --share --team`, or `scope: "team"` on the agent's publish tool. `ls` tags each artifact `private`/`team`, and `clear` only removes your private ones unless you pass `--team`. (The shareable link still opens for anyone you send it to, whatever the scope.)

## 1.7.419

- **Share links are clickable, copied, and open in your browser.** Publishing an artifact (`/insights --share`, `bandit artifact`, `/artifact`) now prints a clickable terminal link and copies the URL to your clipboard automatically. `/insights --share` also opens the published report in your browser so you can see it right away. Your artifact list (`ls`) links are clickable too.

## 1.7.418

- **Fixed: sharing artifacts from the standalone CLI binary.** `/insights --share`, `bandit artifact <file>`, and the agent's publish-artifact tool were failing with a 500 on the standalone build — its upload request didn't carry a clean content length, which the storage backend rejected. Uploads now build the request in a runtime-agnostic way, so the standalone binary and the Node install behave identically.

## 1.7.417

- **Manage your artifacts.** `bandit artifact ls` lists your shareable artifacts, `bandit artifact rm <url>` deletes one, and `bandit artifact clear` removes them all — same as `/artifact ls | rm | clear` in the terminal. Artifacts also now auto-expire after 90 days, so they stop piling up.

## 1.7.416

- **The editor agent can publish artifacts now, too.** Ask Bandit in the VS Code chat to "write a README and publish it as an artifact" and it will — the same `publish_artifact` tool the terminal agent has, handing back a shareable link in one turn. Cloud feature; the tool only appears when you're signed in to Bandit cloud, so local/Ollama turns stay fully offline.

## 1.7.415

- **Type `/` and see the commands.** Hitting `/` at the start of a prompt in the terminal now opens a live, filterable command menu — arrow keys to move, a one-line description on each, Enter or Tab to fill it in. No more guessing what's available after the slash; keep typing to narrow the list, Esc to dismiss.

## 1.7.413

- **Share your insights report as a link.** `/insights --share` publishes the HTML report as a Bandit Artifact and hands back a URL anyone can open — it renders right in the browser, no download. Cloud feature; plain `/insights` still writes and opens the report locally.

## 1.7.411

- **Bandit can now publish artifacts itself.** Ask it to "write a README and publish it as an artifact" and it will — it writes the file, then uses the new `publish_artifact` tool to upload it and hand back a shareable link, all in one turn. (Cloud feature; the tool only appears when you're signed in.) Complements the `/artifact <path>` command for publishing an existing file by hand.

## 1.7.410

- **Bandit Artifacts (cloud): publish a file, get a shareable link.** `/artifact <path>` in the terminal (or `bandit artifact <path>` from the shell) uploads a file to your Bandit cloud storage and prints a URL anyone can open. Cloud-only; local-only stays fully offline.

## 1.7.409

- **Graph runs from a normal prompt (experimental).** When you open a conversation with a research-shaped, multi-part ask — "research X, separately get the latest on Y, then combine them" — the terminal now plans and runs it as a parallel graph automatically instead of grinding through it serially, and shows the synthesized result. It only kicks in on a fresh conversation for read-only, decomposable prompts (edit requests get a one-time suggestion instead); set `BANDIT_GRAPH=0` to turn it off.
- **Experimental: spec-driven runs.** Write a spec — a goal plus checkable acceptance criteria — and Bandit turns it into a dependency graph that plans the work and verifies each criterion. `BANDIT_GRAPH=1 bandit spec new <name>` scaffolds a spec; `bandit spec run <file>` plans it and reports, per criterion, what's already met vs. missing (read-only in this preview — no edits). Composes the graph runtime: spec → plan → acceptance-criteria-as-checks.

## 1.7.408

- **Learning memory (opt-in): Bandit gets better at your repo over time.** After each turn, it distills any durable, repo-specific fact — "this project uses pnpm", "tests for src/api live in test/api", "the build needs codegen first" — into `.bandit/lessons.md`, and reads those lessons back on future turns. Turn it on with `banditStealth.learnFromRuns` in the editor or `/lessons on` in the CLI; `/lessons` shows what it's learned, `/lessons clear` wipes it. The file is plain markdown you can review, edit, or commit. Off by default (one small extra model call per turn), and distillation is conservative — most turns learn nothing.

## 1.7.407

- **Next-prompt suggestions (opt-in).** After a turn, Bandit can suggest your likely next prompts — clickable chips in the editor composer (click to fill, then edit or send), a dim `next?` hint line in the terminal. Turn it on with `banditStealth.suggestNextPrompt` in the editor or `/suggest on` in the CLI. It makes one small extra model call per turn using your active model, so it's off by default and fast local models feel best.

## 1.7.406

- **Remote control now works in the editor too.** `/remote on` in the chat composer registers your VS Code session with Bandit cloud, so you can continue it from Bandit Stealth Web — watch the conversation live and send turns that run right here in your workspace (plan mode / read-only by default). `/remote off` stops it, `/remote status` shows the link. Same feature the terminal already had, same shared engine behind both.

## 1.7.405

- **Experimental: graph-run routing hint.** With `BANDIT_GRAPH=1`, when a prompt looks like it splits into independent parts (e.g. "survey X and Y separately, then compare"), Bandit mentions once per session that `graph plan` can run it as a parallel graph. Purely a heuristic hint — no extra model calls, and it never fires for a plain single-step task.

## 1.7.404

- **Experimental: Bandit can now plan its own graphs.** `BANDIT_GRAPH=1 bandit graph plan "<task>"` asks the model to classify the task — run it directly, as a normal focused turn, or as a dependency graph — and for graph-shaped work it proposes the nodes and dependencies. You see the proposal first; add `--run` to execute it, with every node locked read-only in this preview. `bandit graph resume` continues any interrupted run (demo or planned), restoring finished nodes instantly, and `/graph` in the REPL inspects it (`status`, `inspect`, `why`, `retry`).

## 1.7.403

- **`/graph` — inspect graph runs from the REPL (experimental).** `/graph` shows the last run's nodes at a glance; `/graph inspect <node>` digs into one (evidence, contract, output); `/graph why <node>` walks the dependency chain to the actual root cause of a blocked node; `/graph retry <node>` invalidates that node plus everything downstream of it, so the next `bandit graph demo --resume` re-runs exactly that slice while finished work restores instantly.

## 1.7.402

- **Experimental graph runs can now survive interruption.** Every node's result checkpoints to `.bandit/graph-demo-checkpoint.json` as it finishes; `BANDIT_GRAPH=1 bandit graph demo --resume` restores finished nodes instantly (no re-running the model) and continues only what's left. Kill a run mid-way and pick it back up.

## 1.7.401

- **Experimental: graph runs.** `BANDIT_GRAPH=1 bandit graph demo` runs a small dependency graph over your repo — two read-only scans in parallel, then a synthesized project brief — with per-node capability limits and a completion check, streaming node progress live. Early preview of multi-step parallel agent runs; off by default.

## 1.7.398

- **`/remote` is now discoverable and honest.** It shows up in `/help` and tab-completion; `/remote` on its own (and `/remote help`) explains what it does instead of silently starting. It no longer prints a made-up "continue" link — the web view that drives a session isn't live yet, so it now shows the session id and only prints a URL when you set `BANDIT_WEB_URL` to your Stealth Web host.

## 1.7.397

- **New `/remote on` — live-session remote control (foundation).** Your running Bandit session can now register with the cloud so it can be continued and driven from another surface: turns you run here mirror up, and a turn sent to the session runs here in the same conversation (read-only plan mode by default for safety). It prints a continue link and `/remote off` stops it. The web view to drive it visually is the next piece; today the session channel is live end to end.

## 1.7.396

- **The tab title now names the conversation, not "Bandit — bandit."** It shows the session's short title (from your first message), Claude-style — `✦ <title>` — and stays put after a turn ends instead of snapping back. A fresh session shows the project folder.
- **You can see your permission mode while Bandit is working.** The plan/auto/ask chip and its color used to disappear the moment a turn started; now the mid-turn composer keeps the mode chip and colored border on screen the whole time, so you always know the boundary Bandit is operating under.

## 1.7.395

- **Cleaner terminal title.** The window/tab title now leads with a subtle unicode star (`✦`) instead of the ninja emoji — it renders as crisp text in every terminal, with the Bandit name kept in the title (`✦ <task> — Bandit`). Set `BANDIT_NO_TITLE=1` to turn the title off entirely.

## 1.7.394

- **New `bandit runner` command — the start of remote control.** This is the local agent that will let you drive Bandit from Bandit Stealth Web while signed in to a cloud account: it runs tasks against the code on *your* machine and streams progress back. It works today in read-only **plan mode** — `bandit runner --dry-run "your task"` reads and investigates your project and presents a concrete plan without changing anything (edits, deletes, and state-changing commands are refused). The cloud-connected side that dispatches tasks from the web lands next; running `bandit runner` now tells you exactly what's still needed.

## 1.7.393

- **The permission mode now shows right on the chat box.** A colored mode pill sits in the composer's bottom row — blue for plan (read-only), green for auto, neutral for ask. Click it to cycle ask → auto → plan without leaving the chat, the same rotation as the CLI's shift+tab and the status-bar item. So the boundary Bandit is operating under is always visible exactly where you're typing.

## 1.7.392

- **New plan mode — read-only, so you can review before anything changes.** In plan mode Bandit reads, searches, and runs read-only shell (`git diff`, `ls`, `grep`) freely, but every edit, file write, state-changing command, delete, and network call is blocked — it presents a concrete plan (the files it would touch, the edits, the commands) and waits. Nothing runs until you leave plan mode. Great for "tell me what you'd do" before handing over the keys.
- **A permission mode you can see and switch at a glance.** The current mode is always on screen now. In the CLI, **shift+tab** cycles ask → auto → plan and the input box shows a colored mode chip (and border). In the editor, a status-bar item shows the mode and clicking it cycles the same way. `/auto plan` and `/permissions` cover it in the CLI. Full-bypass (`dangerous`) stays a deliberate settings-only choice — it's not in the cycle.

## 1.7.391

- **Responses are easier to read in the terminal.** Bandit now adds breathing room between sections of an answer — a blank line above and below headings, and space around lists and code blocks — so a dense reply no longer arrives as a wall of text. Bulleted lists and code stay tight internally; only real section breaks get the extra space. Each answer is also led by a `●` marker so it's clear where a new step begins.

## 1.7.390

- **Faster at tasks that need a Python package.** When a command fails because `pip` isn't on PATH, the Python is externally managed (PEP 668), or a shell feature like `source`/`&&` was used, Bandit now gets the exact fix back immediately — create a venv, use `.venv/bin/pip` directly, etc. A recent "make a PDF" task spent ~25 rounds rediscovering these; it should now take a handful. The `run_command` guidance also states these upfront so it often avoids the misstep entirely.
- **Fewer stray input boxes in the transcript.** The terminal no longer leaves empty composer-box fragments scattered through the chat history in turn view.

## 1.7.389

- **Bandit can now build its own skills with a dedicated tool.** Added a `create_skill` capability, so when you ask it to "make a skill" it writes a proper, ready-to-load skill file (`.bandit/skills/<name>.md`) instead of insisting it can't. Run `/skill reload` afterward and the new skill activates automatically. A skill captures a workflow — e.g. "make a PDF" becomes a reusable playbook that generates the file via a script — using the tools Bandit already has.

## 1.7.388

- **Bandit knows it can build skills again.** Asking "can you make a skill that does X" was getting a wrong "I can't create a tool for myself" — the model confused a skill (a markdown playbook it writes) with a native tool. It now understands it authors skills by writing a file, and that a skill can capture a workflow for things it has no built-in tool for (like generating a PDF via a script).

## 1.7.387

- **Quieter transcripts.** The `✦ recap:` summary line now only appears after a long answer that scrolled off — it no longer echoes a second, truncated copy of a table, code block, or any answer that already fits on your screen. Turns read as one clean response instead of feeling printed twice.

## 1.7.386

- **Fixed: connecting Google Workspace now actually works.** A connected account was never being found by the email tools because of a mismatch in how the connection was looked up — so Gmail/Drive/Calendar failed with "no connection" even right after connecting. (Requires the matching auth-service update.)
- **Clearer recovery when a connection needs setting up.** When a connected service isn't authorized yet, Bandit now points you at the in-app `/mcp google connect` command (instead of a website link) and no longer repeats the same message several times.

## 1.7.385

- **Expired-Google guidance now names the right command.** When a connected service fails on its Google sign-in (Gmail/Drive/Calendar), Bandit tells you to run `/mcp google connect` — re-authorizing Google — instead of `/login`, which only refreshes your Bandit sign-in and wouldn't have fixed it.
- **Pick the right Google account when connecting.** `/mcp blabs google connect --account=you@workspace.com` pre-selects an account, and the browser now always shows the account chooser — so if you have a personal and a work account signed in, you can connect the one you actually want. (Requires the matching auth-service update.)

## 1.7.384

- **The agent stops wasting turns on connected-service tool names.** When it calls a tool by its short name (`listMessages` instead of `burtson-labs.listMessages`), Bandit now just runs the right one — previously it retried and re-reasoned for several rounds before getting the prefix right, filling the chat with noise.
- **No more doubled "run /login" answer.** When a connection expired, the agent gave the correct reconnect instructions and then got re-prompted into repeating them. It now says it once.
- **Reasoning is collapsed by default so the answer isn't buried.** For thinking models that narrate heavily, the transcript now shows a short preview of the reasoning with the rest collapsed. `/reasoning full` shows all of it, `/reasoning off` hides it to a one-line marker, `/reasoning compact` is the default. The model still thinks fully — this only changes what's displayed.

## 1.7.383

- **The CLI recovers from crashes instead of eating your work.** If Bandit hits an unexpected error, it now restores your terminal (no more invisible cursor or wedged shell), tells you your conversation is saved, and shows the exact `bandit --resume` command to pick up where you left off — plus writes a crash log for bug reports.
- **Long agent runs are crash-safe mid-turn.** The conversation is now saved as the agent works, not just when a turn finishes, so killing Bandit during a 40-step task recovers to the last completed step instead of losing the whole thing.
- **`bandit --resume` with no id opens a picker.** Choose from your recent sessions — each shown with a preview of its first message and how long ago it ran — instead of having to look up an id.
- **Ctrl+R searches your command history** in the CLI, the same reverse-search you use in a shell.
- **`/retry` re-runs your last message** — `/retry` to try again, or `/retry <new text>` to tweak it first. It replaces the previous attempt rather than stacking on top of it.
- **The status bar shows context usage as a percentage** (e.g. `ctx 18K/128K 14%`), turning yellow then red as the window fills — the signal that tells you when to wrap up or `/compact`.

## 1.7.382

- **Fixed: `/update --apply` did nothing.** It re-printed the "update available" notice instead of installing, including the line telling you to run `/update --apply`. Every documented spelling now works (`--apply`, `-y`, `--yes`, `apply`, `now`).
- **`/update` now updates the install you're actually running.** If you installed the standalone binary via the curl script, it runs `bandit upgrade` instead of `npm i -g` — which would have added a second install while leaving `bandit` on the old version.
- **Commands using `--force` or `-f` are correctly flagged as high-impact** on the approval prompt. `git push --force` had been getting the generic risk line.
- **Expired-connection advice now names the command that actually fixes it.** For servers that authenticate with your Bandit sign-in, that's `/login` — the previous advice (`/mcp connect`) reconnected with the same expired credential and failed again.
- **No more doubled reply when a connection expires.** The agent's "you need to re-authorize" answer was being treated as a mistake and re-prompted, so it appeared twice in the transcript. It now appears once.
- **Connected-service tools resolve on the first try.** Calling a tool by its short name now gets a correction naming the full server-prefixed name, instead of a retry loop of "not registered" errors.

## 1.7.381

- **Fixed: Bandit Core 2 couldn't use tools.** Selecting it left the agent unable to read files, run commands, or reach connected services — it would answer in prose and say the tools weren't available to it, even while listing them by name. The model was fine; Bandit was sending it the wrong kind of request. Tool calling works again, and Bandit Logic 2 picked up the same fix.
- **Model details now come from the service.** Context window, tool support, and vision are read live from your Bandit account instead of a list baked into the release, so models stay correct when they're upgraded on our side — no update required. If your machine is offline or signed out, the built-in list is still used.
- **An expired connection now tells you how to reconnect.** When a connected service's sign-in lapses mid-task (Gmail, GitHub, Slack…), Bandit says so and gives you the command to fix it. Previously it could quietly reroute through a slower path and finish without mentioning the connection had stopped working, which read as success.
- **Turn logs record the model and how tools were sent**, so a "why did it stop using tools?" question is answerable from the log instead of guesswork.

## 1.7.380

- **Auto mode.** Turn it on with `/auto on` in the CLI, `bandit --auto`, or the `Bandit Stealth › Agent: Permission Mode` setting, and routine work stops interrupting you — reading files, editing files inside your project, running builds and tests. Anything destructive still asks, every time: deleting files, writing outside the project, force-push and history rewrites, global installs and publishes, touching credential files, and anything that sends data off your machine. That floor holds even when a saved allow rule would cover the call. `/permissions` shows the current mode, your active grants, and everything that ran without asking.
- **Approval prompts now show what you're actually granting.** Each choice displays the exact rule it will store, so "allow session" and "always allow" can't quietly cover more than you expected. Approving `git status` grants `git status …`, not every shell command; approving `npx create-vite my-app` grants `npx create-vite …`, not every `npx` package. Saved rules stay tied to the file or command shape you approved.
- **New "allow turn" choice in the CLI.** Covers a batch of similar calls until the agent finishes the current turn, then expires — the middle ground between approving one edit at a time and opening up the whole session.
- **Prompts are weighted by risk.** Destructive calls are visually distinct from routine ones, so a delete no longer looks identical to a file read.
- **Fixed: approvals could grant more than the prompt said.** Picking "allow session" stored the whole tool, so approving one harmless command authorized every shell command for the rest of the session. "Always for target" showed the full command but saved only the program name, permanently. Both now store exactly what the prompt displays.

## 1.7.379

- **`bandit doctor` and `bandit upgrade`.** `bandit doctor` finds every `bandit` on your PATH, shows which one actually runs, and offers to remove the extras so a single install is in charge — your memory and settings in `~/.bandit` are never touched. `bandit upgrade` updates a standalone (curl-installed) binary to the latest release in place; npm installs are pointed at the right npm command. The installer also now offers to remove a conflicting older install so the new one runs.

## 1.7.378

- **Fixed the standalone CLI binary crashing on first use.** The single-file binary installed via `curl … | sh` could fail on its first message with an internal error; it now runs correctly. Installs via npm were never affected.

## 1.7.377

- **Install the CLI without Node.** `curl -fsSL https://burtson.ai/bandit-stealth-cli/install.sh | sh` now installs a standalone, single-file binary — no Node.js required (macOS and Linux, arm64/x64). On other platforms it falls back to the npm package; `BANDIT_INSTALL_METHOD=npm` forces the npm install either way.

## 1.7.376

- **Per-model tool-loop caps.** Each model now has a sensible default for how many tool-use rounds it runs before stopping — thorough models like Bandit Logic 2 get more headroom so they don't cut a deep task short, while small local models stay tight. Bandit cloud models take their cap from the gateway (so it can be tuned without an update); local Ollama models use a built-in default. An explicit `BANDIT_MAX_ITERATIONS` (CLI) or `banditStealth.toolUse.maxIterations` (extension) still wins.

## 1.7.375

- **Bandit Logic 2 in the model picker.** The Bandit model picker now pulls the live model list from the gateway, so new models — like **Bandit Logic 2**, a Kimi K2 variant — appear automatically with availability and a short description, no update required. Agentic models also allow more tool-use rounds by default, so they don't cut a deep task short on large repos.

## 1.7.374

- **Clearer Ollama Cloud errors.** When a cloud model returns a subscription/paywall error (some models, like Kimi K2, require a paid Ollama plan), Bandit now points you at the upgrade page and a free local fallback — instead of a misleading "run `ollama signin`" hint. The hint also recognizes both cloud tag shapes (`-cloud` and `:cloud`).

## 1.7.373

- **Ollama Cloud — run frontier models with no local GPU.** Sign in with `ollama signin`, pull a cloud-tagged model, and Bandit uses it like any local one. Ships tuned profiles for the **Kimi K2 family** (native tool calling, 256K context), including the multimodal `kimi-k2.5` / `k2.6` / `k2.7-code` variants. Both cloud tag shapes (`:1t-cloud` and `:cloud`) resolve automatically, and a 401/403 now points you at `ollama signin` instead of a bare error. Apple-silicon **MLX builds** (`qwen3.6:27b-mlx`, `gemma4:26b-mlx`) resolve to their base profiles too. New **Ollama Cloud** section and a recommended-models table in the README.

## 1.7.372

- **Local models on OpenAI-compatible servers can now use native tool calling.** Point Bandit at an OpenAI-compatible endpoint (LM Studio, vLLM, llama.cpp server, OpenRouter, and the like) and tool-capable models route tools through native function-calling instead of the text fallback — more reliable agent turns. Community Ollama models outside the built-in list now get their real context window and tool support auto-detected, and vendor-prefixed model ids (e.g. `Qwen/Qwen2.5-Coder-32B`) resolve to the right tuned profile.
- **Small local models are far steadier.** Leaner per-tier system prompts and a compact tool-description format keep the default model from overflowing its context on the first turn. New recovery checks stop a model from stalling after it "thinks" without acting, claiming completion on a read-only question, fabricating tool results, or wrapping its whole answer in stray code fences.
- **Reasoning streams smoothly in the panel.** Chain-of-thought renders in place without flashing — collapsed by default, expandable while the agent works, and it stays put through tool calls instead of vanishing and reappearing. Markdown the agent includes in its reply renders inline rather than as a raw code block.
- **Writing `.tsx` / JSX files works.** Pre-write validation no longer rejects valid JSX as a syntax error.

## 1.7.371

- **Workbench gains the full IDE shell — Explorer, Source Control, Extensions + a marketplace.** Building on the 1.7.370 redesign, `apps/agent-ui-workbench` now mounts the rest of the VS Code activity-bar surface around the Bandit panel: a file-tree **Explorer**, a **Source Control** sidebar (with a pending-change badge on the activity bar), and an **Extensions** sidebar backed by a browsable **Extensions Marketplace** panel. Adds a **Tool Palette** for inspecting the agent's tool set, an **Ask-User card** that renders the agent's clarifying-question prompts inline, and a **Settings overlay**. The conversation mocks and the workbench markdown renderer were extended to exercise the new surfaces. Still a component-review / screenshot harness — `pnpm -C apps/agent-ui-workbench dev` — not bundled in the extension VSIX.

## 1.7.370

- **Memory: topic memories move to `.bandit/memory/`, and duplicate instruction files consolidate.** Bandit's auto-memory index + topic files (`MEMORY.md` + `memory/`) now live under **`.bandit/memory/`** instead of cluttering the repo root — with back-compat reads from the old location and a one-time migration, so existing projects keep working. `BANDIT.md` stays at the root as the cross-tool entry point (sibling of `CLAUDE.md` / `AGENTS.md`). And when a repo has more than one of `BANDIT.md` / `CLAUDE.md` / `AGENTS.md`, Bandit now **deduplicates overlapping content at load** (no more double-counting the same instructions into context) and can **consolidate** them into one source of truth — a symlink on macOS/Linux, an exact copy with a drift warning on Windows.

## 1.7.369

- **Built-in pre-tool security guard (opt-in).** A new safety net catches the handful of tool calls that are almost never legitimate — `rm -rf /`, a remote script piped into a shell (`curl … | sh`), raw disk writes (`dd of=/dev/sda`, `mkfs`), fork bombs, recursive `chmod`/`chown` on `/`, writes or redirects into system/credential paths (`/etc`, `~/.ssh`, `~/.aws`), and reading a credential file then shipping it over the network in one command — and blocks them before they run. Off by default; enable with `"security": { "guard": { "enabled": true } }` in `~/.bandit/settings.json` (global) or a workspace `.bandit/settings.json`, with optional `blockCommands` / `protectPaths` to extend it. It's defense-in-depth against the model footgunning — runs *before* your own hooks and the approval gate, and behaves identically in the IDE and the CLI. (14 new contract tests.)
- **Hooks, permissions, and the guard now apply globally.** `~/.bandit/settings.json` is read and merged *under* the workspace `.bandit/settings.json`, so a `PreToolUse` / `PostToolUse` / `Stop` hook, a permission rule, or the security guard you configure once now applies to every repo — with per-project files still layering overrides on top. Hooks are general-purpose, not just guardrails: only `PreToolUse` blocks (non-zero exit aborts the call); `PostToolUse` / `Stop` are fire-and-forget for formatters, version bumps, notifications, CI triggers, and the like, with `{{name}}` / `{{primary}}` / `{{duration}}` placeholders.
- **Opt-in usage telemetry (OpenTelemetry / OTLP).** Bandit can now emit one trace per turn plus usage metrics — tokens, time-to-first-token, turn duration — over standard OTLP/HTTP. **Off by default; nothing leaves your machine unless you turn it on.** Point it at any collector via `"telemetry"` in `~/.bandit/config.json` (or `BANDIT_TELEMETRY=1` + `BANDIT_OTLP_ENDPOINT`); Bandit Cloud users get a zero-config default. Prompt and response text are **never** sent — only metadata, run through secret redaction first — and `mode: "metrics-only"` drops traces entirely.
- **Open-source-readiness webview decomposition — Arc W6 complete.** `apps/bandit-stealth/webview/src/App.tsx` drops from 2,918 → 2,744 LOC (-174 this release, -62% cumulative since W1 at 7,180). Three more cohesive extractions land under `webview/src/`:
  - **W6.1 — `hooks/useProviderSettings.ts` (~180 LOC + 13 contract tests):** owns providerKind / banditModelName / ollamaModelName / modelLabel / Ollama base-URL + auth drafts / hasOllamaAuthToken / ollamaStatus / ollamaModelMissing plus the seven handlers and an `applyStateSnapshot` for the boot/state message. Default constants live with the hook: `DEFAULT_BANDIT_MODEL = "bandit-core-1"`, `DEFAULT_OLLAMA_MODEL = "gemma4:12b"` (bumped from `gemma3:12b`), `DEFAULT_OLLAMA_URL = "http://localhost:11434"`.
  - **W6.2 — `hooks/useTracePanel.ts` (~130 LOC + 8 contract tests):** owns the trace browser's full state surface — panel open/close + list + detail + loading/error + view mode — and the outbound `requestTraceList` / `requestTraceDetail` / `handleOpenTracePanel` / `handleTraceModeChange` / `handleTraceRefresh` actions. Pins three non-obvious rules: re-clicking the toolbar button closes the panel, mode-change drops the active detail before refetching, empty trace ids no-op.
  - **W6.3 — `handleStateMessage` decomposition (6 files under `state/`, +19 contract tests):** the 46-line inline body collapses to 7 named slice handoffs (`applyAccountSnapshot`, `applyHistorySnapshot`, `applyViewSnapshot`, `applyPreferencesSnapshot`, `applyVoiceSnapshot`, `applyMcpSnapshot`) alongside the existing `applyConversationStateSnapshot` / `applyProviderStateSnapshot` / `applyStateSnapshot` hook calls. The tests pin the non-obvious wire rules: `requireKey` requires BOTH `requiresApiKey` AND `!hasApiKey`; opening the plan tab always clears the unread badge; the feedback prompt is forced false regardless of the persisted value (toggle was removed from Settings in Apr 2026); `voiceProviderSettings` is preserve-on-omit so in-flight edits survive a partial state push; non-array `mcpSnapshot` collapses to `[]` because the host always emits a fresh list on change.
- **Whole-repo lint cleanup — 0 errors, 0 warnings across all 17 packages.** Three classes of change: real fixes (zero-width chars inside JSDoc that broke the parser, lazy `require()` imports now carry `eslint-disable` so the MCP-SDK CJS interop stays); dead-code drop (App.tsx + BanditStealthViewProvider + createStealthRuntime all shed unused imports, stale destructures, and orphaned helpers that accumulated through W1–W5); stylistic autofixes (curly braces, `consistent-type-imports`, `prefer-const`) across ~130 files. Two latent TS bugs surfaced and fixed in the process — `hasCachedTools` had a wrong optional-chain boundary, and `voiceService.canAutoInstall` leaned on a `Boolean(hint) && hint.manager` narrowing TS couldn't follow. Webview tests 233/233, agent-core tests 359/359; full vsix bundle gate maintained.
- **Workbench redesign — `apps/agent-ui-workbench` becomes a VS Code-faithful IDE shell.** The bare AgentRuntime demo is replaced with the real chrome the extension docks into: 28px title bar, 48px activity bar, 540px sidebar hosting the Bandit panel, editor pane with tabs + a Cursor-style welcome screen, terminal panel with Problems/Output/Debug/Terminal/Ports tabs, and a status bar. The sidebar mounts the actual extension `TopBar` component wrapped in `.stealth-shell` with the extension's stylesheet loaded — so the chat surface, composer, approval card, and the bandit-tl / bandit-reasoning fence rendering all use the shipped extension styling instead of a workbench-only lookalike. Activity-bar uses Heroicons + the real `media/bandit-stealth.png` for the Bandit tab. Use it for component reviews and screenshot capture without booting the extension host: `pnpm -C apps/agent-ui-workbench dev`.

## 1.7.368

- **Open-source-readiness webview decomposition — Arc W1 complete.** `apps/bandit-stealth/webview/src/App.tsx` drops from 7,180 → 4,096 LOC (-3,084, -43%) across 28 commits over two sessions. The mega-file's pre-App and post-App component zones — every settings tab, account card, diff/trace panel, history browser, MCP icon, plan-evaluation card, live-update feed — now live as standalone modules under `webview/src/components/`. The pure-function helpers that were tangled into the same file (storage round-trip, diff-priority sorting, plan-state mapping, agent-summary parsing, live-update extraction, etc.) split across `webview/src/state/` and `webview/src/util/`. Shared types (`BackgroundTaskRecord`, `Trace*` payloads) moved into `webview/src/types/`. Tagged in three sub-arcs:
  - **W1a — Zone A helpers:** ten modules covering `bootConfig`, `telemetry`, `keyHelpers` (subagent/diff/reasoning open-state Maps + key producers), `diffStorage` (+ `CompletedChangeEntry` hoisted out of Zone D + `DiffPreviewAction`), `diffPriority`, `agentSummary`, `planSync` (`mapStatus` + plan-activity entries + `findActivePlanRun`), `liveUpdates` (`extractLiveUpdates` + status icon/label maps), `stripTurnTokens`, `trace`.
  - **W1b — pre-App components:** `TaskSummaryCard`, `BackgroundTaskTile`, `TraceLogPanel`.
  - **W1c — post-App components:** `ApiKeyBanner`, `LiveStepMessage`, `FilesChangedSummaryCard`, `PlanEvaluationCard`, `LiveUpdatesFeed`, `CompletedChangesPanel`, `AccountProfileCard`, `AccountUsageModal` (+ `formatResetCountdown` shared with the rate-limit toast), `HistoryPanel`, `McpProviderIcon`, and the ~1,000-LOC `SettingsPanel` (over the 600-LOC orchestrator cap; flagged for an internal sub-split in Arc W5).
- **Decomposition surfaced three latent issues, fixed in-flight.** `formatIntentLabel` (22 LOC) was declared but never referenced anywhere in the monorepo → deleted. `ModeDropdown` + `ModeMenuItem` (~70 LOC of wrapped Radix DropdownMenu primitives) similarly orphaned from an older refactor → deleted along with their now-unused `@radix-ui/react-dropdown-menu` + `ChevronDownIcon` imports. `LIVE_STATUS_ICONS` (Zone D) was a byte-for-byte duplicate of `LIVE_STATUS_ICON_MAP` (Zone A) living 5,600 lines apart → consolidated to the single canonical map. No behavior change for users — strict code-motion plus three audits that fell out of the refactor.
- **CLI: idle composer no longer stacks duplicate frames across display sleep/wake or workspace switches.** ink 7 erases its previous frame by the *logical* line count captured at the *old* terminal width — but the near-full-width composer border reflows whenever the width changes, which display sleep/wake, macOS Spaces switches, and lid/monitor events all emit as `SIGWINCH` while the CLI sits idle. Idle through a few of those and ink erased the wrong number of physical rows, stranding a duplicated composer in scrollback. Fix: a prepended `resize` listener wins the race against ink's own handler, gates on actual column change (so a same-width SIGWINCH stays a no-op), unmounts the instance *before* ink's broken erase runs, then debounces 140 ms so a burst of resize events collapses into one repaint with a fresh ink instance.
- **Open-source-readiness — package publish prep.** Renamed `@bandit/core-chat` → `@burtson-labs/core-chat` so all publishable workspace packages live under a single npm scope. Each of the ten `@burtson-labs/*` packages (`core-chat`, `agent-core`, `agent-ui`, `stealth-core-runtime`, `host-kit` + five `agent-adapters-*`) now ships `LICENSE` in its tarball. `core-chat` emits ESM (was CJS) so consumer bundlers tree-shake named exports cleanly — the previous CJS dist caused rollup to choke on `sanitizeModelOutput` named imports under Vite. CI's `publish-packages` job restored against npmjs.org via the shared `Burtson-Labs/actions/build-push-pnpmjs-package` reusable, sequencing tier-1 (`core-chat`, `agent-core`) → tier-2 (the rest) via `needs:` so the registry has tier-1 versions ready when tier-2 tarballs land. No behavior change in the extension.

## 1.7.367

- **Open-source-readiness decomposition continues — Arc 3 Session 3.** `tool-use-loop.ts` drops from 2,473 → 2,322 LOC (-151, -6.1%) via two more cohesive extractions under `packages/agent-core/src/tools/loop/`:
  - **`goalAnchor.ts` (~140 LOC w/ contract tests)** — `applyGoalAnchorIfNeeded`: the per-iteration goal-anchor injector that defends against recency-bias drift on long tool-result chains and post-aggressive-compaction pivot. Carries the eligibility floor (iter >=2 AND tokens >4000), the GOAL_ANCHOR_REFIRE_GAP (4), the aggressive-compaction override that bypasses both gates, and the MCP-first capped tool list that fires on post-aggressive anchors.
  - **`finalAnswerNudges.ts` (~140 LOC)** — `tryAnnounceIntentNudge` + `tryAskUserNudge`: the two final-response detectors that fire when the model wraps a turn with "Let me X" / progress narration / a prose decision question but emits no tool call. Carries the casual-greeting fix from v1.7.364 (NARRATE_PROGRESS_RE's gerund branch requires a syntactic complement) along with the why-trace for that regression.
- **+26 agent-core contract tests** (333 → 359 across the two new files): goalAnchor pins refire-gap math + aggressive-override semantics + the MCP-first tool-list cap at 40; finalAnswerNudges pins the empty/short-circuit boundaries, the 600-char visible-length cap, the end-of-string `?` anchor for the ask-user detector, and the casual-greeting negative.
- **No behavior change for users from the decomposition.** Goal-anchor injection cadence, content of the anchor messages, and the two nudge detectors are byte-for-byte the same as 1.7.366.

## 1.7.366

- The in-progress status pill's glow no longer hardens into square corners at its brightest — the breathing halo is reined in to render fully within its own footprint.
- CLI: the input composer no longer occasionally sprouts a phantom extra line on the right at full-width terminals.
- CLI: approval prompts no longer leave stray `[` / `]` characters at the line edges.

## 1.7.365

- Reasoning panels no longer flash mid-word during streaming. When a fenced reasoning block was arriving chunk-by-chunk, the markdown renderer would briefly show a "reasoning (1 line)" disclosure with content like "I need to r" before the rest of the word landed in the next chunk. The webview now waits for a sentence/word boundary before rendering the collapsed snippet, so the disclosure either stays empty until something readable arrives or shows the completed line.
- "Let me fix X." style stall endings now get flagged as stalls. When a long refactor ends with the model saying it will do something — "Let me fix all three project cards at once." — but the turn ends without the corresponding tool call, the response now picks up the same "[Bandit announced this action but did not emit the tool call]" suffix you already see for colon-ending ("Let me revert it:") narrate stalls. Period endings get a stricter gate (intent phrase + action verb both required in the last sentence) so legit sign-offs like "Let me know if you'd like X." don't get falsely annotated.

## 1.7.364

- **Fixes a false-positive stall on casual greetings.** Asking "how are you this evening?" (or any other small-talk question) used to send Bandit into the no-tool-call recovery ladder, retrying the same conversational answer five times before bailing out with "I got stuck — emitted 5 responses in a row without successfully invoking a tool." The announce-intent detector's progress-narration branch was matching ANY "I'm [word]ing" pattern, which means `I'm doing well` looked exactly like `I'm porting the runtime` to the heuristic. Fix: the gerund branch now requires a syntactic complement after the -ing verb (a preposition / article / object pronoun like `on`, `with`, `the`, `it`), so "I'm doing well" / "I'm feeling fine" / "I'm going home" no longer trip the detector. Real progress narration ("I'm currently porting the agent runtime") still does. Three regression-pinning contract tests added.

## 1.7.363

- **Long refactor turns survive a second reasoning stall.** The recovery ladder (`empty_retry` → `thinking_off_recovery` → `prefill_recovery`) was treating prefill as a once-per-turn budget. On long turns that recovered from one stall and then hit another later — captured 2026-06-02 on a 26-iteration site build that succeeded at iter 25 and then stalled again at iter 26 — the second stretch fell through to the terminal "Bandit stalled" message even though every other detector still had budget. Now the prefill budget resets whenever a real tool call lands, so each independent stretch of failures gets the full ladder. The per-stretch hard cap (5 no-tool-call responses) still bounds the worst case.
- **Recovery-ladder events are visible in the UI.** `tool_loop:prefill_recovery` now surfaces as a status pill ("Prefilling tool envelope to break reasoning stall…") and a turn-log entry in the extension; the CLI also gains turn-log + dim-info-line renderings for `empty_retry`, `thinking_off_recovery`, and `prefill_recovery`. Previously the ladder was firing silently — users saw a multi-second pause with no indication that anything was happening between iterations.
- **Open-source-readiness decomposition continues — Arc 3 Session 2.** `tool-use-loop.ts` drops from 2,669 → 2,421 LOC (-248, -9.3%) via three medium-difficulty extractions under `packages/agent-core/src/tools/loop/`:
  - **`llmStream.ts` (236 LOC)** — `streamAndAggregate`: the chunk-by-chunk streaming loop, intra-response loop guards (HARD_MAX, line-repetition, 800-char fingerprint), and the same-channel transient-error retry ladder with the `safeToReplay` gate widening that lets native-tools turns survive one transient infra blip.
  - **`compactionTrigger.ts` (83 LOC)** — `applyCompactionIfNeeded`: the per-iteration compaction decision + execution + aggressive-flag computation (>=25% drop OR >=10k absolute). Carries the threshold-history why-trace alongside the constants it explains.
  - **`parallelExecute.ts` (98 LOC)** — `executeParallelBatch`: the output-budget gate + parallel/serial dispatch. Single-call batches skip the threshold check; multi-call batches over `outputBudgetTokens × outputBudgetRatio` run serially with `signal.aborted` checked between calls.
- **+29 agent-core contract tests pinning the extracted behaviors** (299 → 328 across the three new files): chunk emission ordering, the three loop-detector trip conditions, the same-channel/native-tools retry gates, the >=25%/>=10k aggressive thresholds, in-place message mutation, ordering preservation through `Promise.all`, and the serial-loop abort short-circuit.
- **No behavior change for users from the decomposition.** Tool loop semantics, streaming behaviour, compaction, and parallel-dispatch are byte-for-byte the same as 1.7.362.

## 1.7.362

- The in-progress status indicator now breathes instead of blinking. The pill and its glowing orb swell together on a slow, continuous cycle, a soft accent sheen drifts around the orb, and the status phrase lights up letter-by-letter in a left-to-right wave — so a working agent feels alive rather than parked behind a spinner. Honors reduced-motion.

## 1.7.361

- **Open-source-readiness decomposition arcs continue.** Three monolithic files were broken up over Arcs 1–3 (Session 1) without behavior changes:
  - **`cli.ts` 6,031 → 4,835 LOC (-1,196, -19.8%)** via Arc 1: five pure-function clusters split into `src/heuristics/yesNoDetect.ts`, `src/streaming/streamStripping.ts`, `src/terminal/{tableRender,markdownRender}.ts`, `src/input/fileCompleter.ts`, plus the `buildChat` factory into `src/agent/cliChatFn.ts`. 50 → 140 CLI tests.
  - **`tool-use-loop.ts` 2,813 → ~2,608 LOC (-7%)** via Arc 3 Session 1: three modules under `src/tools/loop/` — `toolCallNormalize` (dedup + fanout + parallel + total-cap passes), `singleToolExecute` (per-tool dispatcher factory), and `turnSetup.resolveTurnGoal` (the continuation-walkback that defeats anchoring on bare "keep going"). 254 → 298 agent-core tests, including Arc 2's 12-test golden-path safety net for `runWithMessages` (`toolUseLoopContract.test.ts`).
- **Two latent bugs fixed along the way.** (1) `streamStripping.consumeStreamChunk` used to silently drop post-close visible content when `</think>` / `</tool_call>` split across chunk boundaries — the comment claimed it held back the close-tag prefix; the implementation just discarded the whole buffer. Now actually holds the prefix; regression tests added. (2) `ansi.osc8` dropped the URL entirely under `NO_COLOR` / non-TTY for `[label](url)` markdown links because `c.link` returned the label only. Now emits `label (url)` when label !== url; bare URLs unchanged.
- **No behavior change for users.** Tool loop, streaming pipeline, REPL keybindings, slash commands, permission prompts, and the extension surface are byte-for-byte the same as 1.7.360. The refactor is bisectable across small commits; Arc 2's contract tests pin the load-bearing `runWithMessages` shapes so future decomposition can move faster without re-introducing the regressions the audit identified during planning.

## 1.7.360

- Recovers a class of turns that previously bailed out with "I got stuck — emitted N responses in a row without invoking a tool." When the model finishes reasoning but stops at the fence close without emitting an action, Bandit now prefills the start of a tool-call envelope on its next attempt so the model has to continue from inside the envelope rather than ending the response. Most common on long CSS / multi-file refactor turns with bandit-logic.

## 1.7.359

- Stalled LLM streams now recover in about 90 seconds instead of dragging on for up to 5 minutes. If the connection or upstream hangs mid-response, the retry kicks in quickly and you see "Upstream hiccup — retrying…" rather than a silent spinner.

## 1.7.358

- **No behavior change — Phase E continued: `applyAgentEnvironmentMessage` collapsed against `ConversationService`.** `BanditStealthViewProvider.ts` drops from 4,060 LOC to **3,849 LOC** (-211, -5.2% this release). The 167-LOC `applyAgentEnvironmentMessage` body (the agent-runtime telemetry bridge) collapses to a 1-line delegate. The four `agent:*` branches move into `src/agent/agentEnvironmentBridge.ts` (215 LOC) as `dispatchAgentEnvironmentMessage(ctx, deps, message)` — the only provider-bound dep is `arePlanArtifactsEnabled`, which reads `banditStealth.debug.emitPlanJson`. Everything else flows through `ProviderContext.conversations`.
- **The plan-state cluster was already on `ConversationService`.** The original session-5 prompt assumed `activePlan` / `activePlanRunId` / `planStates` lived on the provider and recommended a parallel `PlanStateService` extraction. Audit found the provider's plan methods (`syncPlanStateFromConversation`, `resetPlanState`, `getActivePlanRun`, `getPlanSnapshot`, `serializePlanRuns`, `updatePlanRunStep`, `arePlanArtifactsEnabled`) were either no-ops or one-line delegates to `ConversationService`, and the field-getter/setter shims (`activePlan`, `activePlanRunId`, `planStates`) were already pointing at `this.conversations.*`. Building a separate `PlanStateService` would have shadowed state that's already encapsulated — so the cleaner move was to extend `ConversationService` with the three helpers the bridge needs (`startPlanRun`, `recordFinalEvaluation`, public `getActivePlanRun`, public `clearActivePlan`) and delete the dead provider shells.
- **`ConversationService` plan helpers.** `startPlanRun({ plan, artifactsEnabled })` centralizes the 10-run cap and the `planStates` clear that previously lived inline in `applyAgentEnvironmentMessage`. The cap is now a single source of truth (was duplicated between the inline branch and `normalizeRecord`'s `slice(-10)`). `getActivePlanRun` is public so the bridge can read the active run without going through the snapshot wrapper; `recordFinalEvaluation` writes the agent:final result onto the active run and returns it so the bridge can decide whether to rebroadcast `agentPlanHistory`. `clearActivePlan` is the public alias for the no-plan branch. The unused `recordPlanRun` (callers built runs inline) is removed.
- **Load-bearing behaviors preserved verbatim.** `planStates` clears BEFORE a new run lands (now inside `startPlanRun` / `clearActivePlan`). `planRuns` capped at 10. `environmentService.setRunContext` fires in BOTH branches (no-plan sets `runId: undefined` so stale run-context doesn't leak into the next plan-emitting turn). `agent:telemetry` without `stepId` skips the step merge but STILL emits `agentTelemetry` (the webview overlay relies on this). `agent:final` only writes to the active run when one exists. The `AWAITING_GUIDANCE_PREFIX` composition is kept verbatim (silent today; preserved as the canonical place for a future "agent run paused / completed / failed" surface).
- **Test count: 140 → 150 (+10).** Four new contract tests pin the `ConversationService` plan helpers (10-run cap eviction, latest-by-`createdAt` adoption, evaluation writeback, step-merge semantics). Six new contract tests pin the bridge dispatcher across all four `agent:*` types plus the non-agent-prefix and falsy-payload paths — the tests run a real `ConversationService` over an in-memory storage mock so the cap + clear + merge semantics get exercised end-to-end. `pnpm -C apps/bandit-stealth test` green; `tsc --noEmit` clean; `pnpm run build:vsix` produces a working `.vsix`. `agent-core` test count unchanged at 240.
- **All 7 in-class `this.slowStateCache.invalidate()` sites preserved** — invariant unchanged across the extraction.
- **What's deferred.** `flushState`'s `WebviewState` assembly (~57 LOC) is the cleanest leftover but reads ~20 provider fields directly; the prompt's own analysis called the ~25-callback deps surface not yet worth the gain, and that math is unchanged this release. `interpretIntent` + `requestIntentViaCompletions` (~128 LOC combined) remain coupled to `runBanditCompletion` — lower priority. `performToolUseCompletion`'s 469-LOC residual is mostly plumbing (turn-setup destructure, deps building for the event handlers) — further reduction needs either field-cluster work on `OllamaStatusService` or a broader rethink of where the loop's setup-vs-run boundary should sit. Provider trajectory across five-plus decomposition sessions: 7,320 → 5,941 → 5,151 → 4,978 → 4,060 → **3,849**.

## 1.7.357

- bandit-core and other compact local models now use native tool calling (where the model supports it) instead of parsing tool calls out of prose — so the agent emits real tool calls and acts on multi-step tasks rather than narrating what it's about to do. Fewer stalls, cleaner edits.

## 1.7.356

- **No behavior change — Phase E provider decomposition.** `BanditStealthViewProvider.ts` drops from 4,978 LOC to **4,060 LOC** (-918, -18.4% this release). Six structural extractions move cohesive cuts of the provider class into focused modules under `src/agent/` and `src/helpers/`. The biggest single win: `performToolUseCompletion` shrinks from 846 LOC to 469 LOC (-44.5%) as the per-call permission gate, the final-response composition, the diff-flush closure, the Ollama context-warning probe, and the system-prompt assembly all leave the method body. `handleMessage` collapses from 339 LOC to 119 LOC by swapping a 30+ `if (message.type === X)` chain for seven topic-dispatcher calls that own their cluster's switch internally.
- **New module layout.**
  - `src/agent/beforeToolExecute.ts` (350 LOC) + `src/agent/permissionAskPreview.ts` (125 LOC) — `buildBeforeToolExecute(deps)` owns the per-call hook-and-policy gate (PreToolUse hooks → permission policy → `ask` card → choice handling) that runs for every tool call from both the main loop and the Task subagent tool. The card payload shaping (compact diff preview, edit-vs-create warning, command + paramsPreview blocks) splits into the smaller helper so the main module stays under cap. Ten contract tests at `test/agent/beforeToolExecute.test.ts` pin the load-bearing behaviors: hook denial reason wiring, policy `deny` short-circuit, the four card-resolution branches (once / session / save / deny), turn-local auto-grant skip, inflight promise sharing for parallel duplicate calls, `agent.autoApproveEdits` config bypass, and the `state.toolStartedAt` mark on every allow path.
  - `src/agent/turnFinalize.ts` gains `composeFinalAssistantEntry` — the tool-activity-transcript merge + pure-Q&A short-circuit + animation gate that ran between `loop.runWithMessages` and `finalizeTurnSuccess`. The TAIL_MARKERS_RE strip and the `stripReasoningAlreadyInTranscript` wiring all live in the helper now.
  - `src/helpers/workspaceFileSearch.ts` (201 LOC) — the 169-LOC `@`-mention autocomplete (browse-mode + fuzzy-search + BFS folder enumeration + ranked merge) was a self-contained service that didn't need a `this` reference. `handleWorkspaceFileSearch` in the provider is now 4 LOC of post-message wrapping.
  - `src/agent/ocrFallback.ts` (89 LOC) — per-image OCR loop from `handlePrompt` (decode data URLs to tempfiles, run `extractImageText`, accumulate useful results, tempfile cleanup). `handlePrompt`: 191 LOC → 143 LOC.
  - `src/agent/diffFlush.ts` (94 LOC) — `buildFlushPendingEditDiffs(deps)` for the iteration-boundary diff-card flusher.
  - `src/agent/ollamaContextWarning.ts` (71 LOC) — `buildMaybeShowOllamaContextWarning(deps)` for the once-per-provider-instance underweight-context probe. The `ollamaContextWarned` flag stays on the provider; the helper reads/writes it via `isAlreadyShown` / `markShown` callbacks.
  - `src/agent/legacyDirectStream.ts` (200 LOC) — the `enableToolUse: false` fallback in `performCompletion` (a complete chat-stream loop parallel to `performToolUseCompletion`) moves out as `runLegacyDirectStream(deps)`. `performCompletion`: 151 LOC → 44 LOC.
  - `src/agent/agentSystemPrompt.ts` (96 LOC) — `composeAgentSystemPrompt(deps)` for the three-layer system-prompt assembly (baseSystemPrompt + memoryBlock + skillInstructions) the tool-use loop AND subagents read.
- **`handleMessage` collapses to topic dispatchers.** Each of the seven existing message-handler files gains a `dispatchTopicMessage(ctx, deps, message): Promise<boolean>` export that owns its cluster's switch. The provider's `handleMessage` chains seven dispatch calls plus a small inline section for the remaining provider-bound message types (credentials, `setProvider`, `cancelResponse`, `sendPrompt`, voice/mic delegates). Topic dispatchers added: `dispatchApiKeyMessage`, `dispatchMcpMessage`, `dispatchConversationMessage`, `dispatchBridgeMessage`, `dispatchPlanMessage`, `dispatchTraceMessage`, `dispatchConfigMessage`. Type narrowing through `Extract<IncomingMessage, ...>` on the per-handler signatures is preserved.
- **All 7 in-class `this.slowStateCache.invalidate()` sites still funnel through `SlowStateCache.invalidate()`** — invariant unchanged across the Phase E extractions.
- **Test count: 130 → 140 (+10).** The Phase E #1 contract tests for `buildBeforeToolExecute` are the new ones; everything else preserves behavior verbatim. `pnpm -C apps/bandit-stealth test` green; `tsc --noEmit` clean; `pnpm run build:vsix` produces a working `.vsix`. `agent-core` test count unchanged at 240.
- **What's deferred.** `applyAgentEnvironmentMessage` (169 LOC) is the largest remaining method outside `performToolUseCompletion`. Its coupling to ten provider-class plan-state methods makes the deps surface large enough that a clean extraction needs either a PlanStateService or a lot of deps callbacks — explicitly held for a follow-up release. `flushState`'s `WebviewState` assembly (~57 LOC) is the cleanest leftover but reads ~20 provider fields directly; same trade-off. Provider trajectory across the five decomposition sessions: 7,320 → 5,941 → 5,151 → 4,978 → 4,060.

## 1.7.355

- Steadier agent turns with compact local models: the agent keeps working instead of stalling after "I'm on it…"-style status updates, asks you decisions through the interactive prompt instead of plain prose, and recovers from blocked shell-wrapper commands rather than repeating them.

## 1.7.354

- CLI: syntax highlighting (diffs and code blocks) now works on macOS Terminal and other 256-color terminals, not just truecolor ones — and a stray-bracket glitch in the terminal tab title on macOS Terminal is fixed.

## 1.7.353

- Web search now reliably uses your Tavily key from `~/.bandit/config.json` — a key set in the IDE (or via the CLI's `/tavily` command) is shared across both surfaces, and updates apply without restarting the CLI.

## 1.7.352

- Ask-user prompts: when Bandit needs a decision from you mid-task, it shows an interactive question card with selectable options — plus a type-your-own field — then continues with your answer. When one option is the clear best choice, it's marked and pre-selected.
- Code examples containing function calls like `print(...)` are no longer mistaken for tool calls.

## 1.7.351

- **The turn-view is now the default CLI experience.** The composer stays pinned at the bottom for the whole turn, so you can type a follow-up while the agent works — Enter queues it for after the turn, `/btw <message>` nudges the running turn before its next step — with a live, in-place plan/todo tree and status above it. Opt out with `BANDIT_TURN_VIEW=0`.
- **Edits now show a diff.** After every successful write/edit the CLI prints the change with a line-number gutter and full-width green/red highlight bands — a durable record of what landed, including on auto-approved edits. The pre-approval permission card shows the same diff with line numbers.
- **Clearer permission menu.** Every approval option shows its number (`1 allow once · 2 allow session · 3 always · 4 deny · 5 deny + note`) so nothing reads as skipped.
- **macOS Terminal color fixes.** Terminal.app (no 24-bit color) no longer renders a distracting magenta background shimmer; the logo downsamples to a clean 256-color blue and the spinner uses a 16-color pulse. iTerm2 and the VS Code terminal keep the full truecolor glow.
- **`@`-mention + shell-mode polish.** The `@path` list scrolls to keep the selection in view and drops the cursor at the end of the inserted path; the `!` shell-mode indicator is height-stable and no longer strands an empty composer in the scrollback.
- **Extension: continued internal decomposition** of the provider class into focused services (provider context, tool-detail, permission-gate, MCP, voice, intent, account, background-task, diff-preview). No behavior change.

## 1.7.350

- **No behavior change — community-maintainability refactor (continued).** The 7,320-line provider class `BanditStealthViewProvider.ts` introduced in v1.7.349 is now **5,151 lines** (-29.6% net, -782 lines this release alone). The biggest concrete unlock: the ~700-line `emitEvent` callback inside `performToolUseCompletion` — 25+ event types touching 16 closure-captured variables — is decomposed into a per-turn `TurnState` container plus five focused event-family files. A new contributor can now answer "where does the `tool_loop:tool_execute` handler live?" without grepping a 6k god file. Provider trajectory across the three decomposition sessions: 7,320 → 5,941 → 5,151. The original v1.7.349 plan's "provider ≤ 5,000 LOC" target is within 151 lines; the deferred `chatFn` extraction (Phase D #4) closes the gap.
- **New module layout.** `src/agent/turnState.ts` (91 LOC) owns every previously-inline mutable closure variable from `performToolUseCompletion` as named fields with public accessors (`pendingTimelineIds`, `pendingWriteBefore/After/Tool`, `pendingRunCommand`, `pendingEditPath`, `subagentBuffers`, `streamedCharsByIteration`, `iterationsWithToolCalls`, `currentIteration`, `currentIterationStartLength`, `ignoreIterationChunks`, `inReasoningFence`, `lastAnnouncedSkillId`, plus `bufferKeyFor` as a method and `SYNC_KEY`/`REPEAT_WINDOW` as static constants). Field shapes preserved byte-for-byte from the inline declarations. `src/agent/eventBridge/` holds five family files: `chatEvents.ts` (296 LOC — `llm_start`, `llm_chunk`, `llm_response`, `parse_retry`, `llm_retry`, `native_tool_fallback`, `stream_abort`); `toolEvents.ts` (394 LOC — `tool_execute`, `tool_result`, `tool_error`, `tool_blocked`, `tool_not_found`, including the bandit-tl timeline-row markup, bandit-run IN/OUT card, Plan block, and sync-task bandit-subagent card); `iterationEvents.ts` (110 LOC — 9 heuristic-trip signals); `subagentEvents.ts` (238 LOC — 9 events from the parent's task tool `onEvent`); `metaEvents.ts` (93 LOC — `tool_calls` + 6 trace-only types). All five family files are under the 400-LOC hard cap; each takes a narrow `*EventDeps` interface so the extracted code never reaches into the provider class.
- **Three real UX bugs surfaced + fixed during the live-test pass on the eventBridge decomposition.** All three were either microtask races introduced by the refactor or pre-existing bugs that the refactor's testing pass uncovered.
  - **Sync family dispatch (`aaac2ba`).** The initial extracted emit-callback `await`ed each family handler. agent-core's `createToolUseLoop` fires `emit('tool_calls'); emit('tool_execute');` synchronously back-to-back, so microtask interleaving ran `tool_execute`'s bandit-tl marker append BEFORE `tool_calls`'s truncate-back-to-`currentIterationStartLength`, and the truncation wiped the marker. User-visible: timeline rows disappeared from the chat panel for native-tools turns. Fix: every family handler returns `void` (sync), and the emit callback dispatches all five in one synchronous pass. The static type guard in `test/agent/eventBridge/dispatch.test.ts` catches a regression at the type boundary.
  - **`llm_start` iteration-boundary flush (`fa72542`).** Pre-existing bug from v1.7.349. The `flushPendingEditDiffs()` call inside `llm_chunk` was guarded by `if (iteration !== state.currentIteration)`, but `llm_start` already updated `currentIteration` to the new value — so the check was always false and the flush never fired inline. Diff cards all dumped at turn-end via the final flush in `performToolUseCompletion`'s success path. Fix: `llm_start` now flushes BEFORE reassigning `currentIteration` (the flush closure reads `state.currentIteration + 1` for the checkpoint iteration, so it needs the OLD value at flush time). Diff cards now render inline with the iteration that produced the edits.
  - **Reasoning-fence ticker pill-soup (`f8ffb75`).** Pre-existing in v1.7.349. `STATUS_MARKER_RE` (the regex `statusIndicators` uses to strip the stale `⟳ generating tool call · Ns` pill before re-appending) ends in `\s*(?=\n|$)` — it only matches markers followed by newline or EOF. When a reasoning chunk appended directly after the ticker marker (no newline between), the regex stopped matching, the next 1s tick couldn't strip the stranded marker, and it appended another. Net result: reasoning-fence content rendered with `⟳ generating tool call · 68s` between every word. Fix: in `llm_chunk`, after determining a chunk will append visibly (reasoning fence or iter-0 prose), call `indicators.stopToolCallGen()` before mutating content. Idempotent when the ticker isn't running.
- **`tool_loop:tool_calls` truncation moves to `metaEvents.ts`; `tool_execute`'s bandit-tl append moves to `toolEvents.ts`; both still fire in the same order with the same content semantics.** The truncation back to `currentIterationStartLength` is what cleans up small-model prose preambles ("Okay, I'll search…") before the tool call markup arrives; the bandit-tl marker append is what gives the chat panel its Claude-Code-style timeline rail. These two events have always been ordering-dependent (tool_calls fires first in agent-core's `tool-use-loop.ts:2074`; tool_execute fires per-tool at line 2370), and the sync-dispatch fix above is the contract that preserves the ordering.
- **All 7 in-class slowStateCache invalidation sites still funnel through `SlowStateCache.invalidate()`** — unchanged across the eventBridge refactor (the cache is provider-level, not turn-level).
- **Retry ladder unchanged.** The v1.7.343/344/346 retry ladder (3 native → channel switch → 3 text → outer retry → 3 text → final-anchor → throw) lives inside `@burtson-labs/agent-core`'s `createToolUseLoop` — not in the extension. The `tool_loop:llm_retry`, `tool_loop:parse_retry`, `tool_loop:empty_retry`, `tool_loop:native_tool_fallback` event handlers in the new `chatEvents.ts` and `iterationEvents.ts` translate those agent-core retries to the user-visible status line; observation only, no behavior change.
- **Test count: 95 → 124 (+29).** The Phase D #3 decomposition added 26 contract tests across the five family files plus the dispatch contract; the three bug fixes added 3 regression tests pinned to the exact failure modes (microtask race, iteration-boundary flush, ticker pill-soup). `agent-core` test count unchanged at 240; `pnpm -C apps/bandit-stealth test` green; `tsc --noEmit` clean; `pnpm run build:vsix` produces a working `.vsix`.
- **What's deferred.** Phase D #4 — `chatFn` (~400-500 LOC closure extraction). With `TurnState` now in place this is straightforward; the streaming reasoning-fence state machine inside the chat closure (`reasoningFenceOpen`, `closeReasoningFence()`, the whitespace-vs-content distinction) is the load-bearing part that needs byte-for-byte preservation. Targeting v1.7.351. Phase E — final pass on the remaining ~5,150-line provider for any cluster > 100 lines that could form a service.

## 1.7.349

- **No behavior change — community-maintainability refactor.** `apps/bandit-stealth/src/extension.ts` is decomposed from one 8,734-line file (pre-v1.7.349; 8,374 after Phase 1 landed in-session) into focused modules. `extension.ts` itself is now 294 lines — activation glue, status bar wiring, the `onDidChangeConfiguration → invalidateSlowStateCacheExternal` listener, the Ollama health probe, and the `context.subscriptions` registration. Everything else moved out without changing semantics. All 38 tests pass; `tsc --noEmit` clean; `pnpm run build:vsix` produces a working `.vsix`.
- **New module layout.** The webview provider class moved to `src/provider/BanditStealthViewProvider.ts` (registered `viewType` unchanged). New helpers and handlers under `src/provider/`: `slowStateCache.ts` (the v1.7.347 cache as a first-class object — all 8 mutation sites still funnel through one `invalidate()`) and `messageHandlers/configMessages.ts` (`setConfig` / `updatePreference` / `setOllamaBaseUrl` / `editOllamaUrl` / `editModel` / `openSettings`). New `src/commands/` directory hosts the VS Code command bodies — `registerCommands.ts` does the wiring; `switchModel.ts`, `agentCommands.ts`, `testConnection.ts`, `linkWorkspace.ts`, `indexRepo.ts`, `insights.ts`, `terminal.ts`, and `revealWithSelection.ts` hold the per-command implementations. New `src/agent/` additions: `statusIndicators.ts` (the v1.7.341 spinner pill — `STATUS_MARKER_RE`, `THINKING_VERBS`, and the `createStatusIndicators(deps)` factory; the `looksLikeAnswer = elapsedSec >= 5 && toolCallGenBytes >= 1024` threshold is byte-identical to the prior in-closure logic) and `modelBehaviorProfiles.ts` (the `.bandit/model-profiles.json` loader). Shared `src/storageKeys.ts` centralizes the secret/storage key constants so command files can import them without reaching back into the provider class.
- **Retry ladder preserved exactly.** The v1.7.343/344/346 retry ladder (3 native → channel switch → 3 text → outer retry → 3 text → final-anchor → throw) lives inside `@burtson-labs/agent-core`'s `createToolUseLoop` — NOT in `extension.ts`. The `chat: ChatFn` closure in the provider only adapts `ToolLoopMessage[]` → provider streaming; it contains zero retry logic. The retry sequence is observed via the `tool_loop:native_tool_fallback`, `tool_loop:llm_retry`, `tool_loop:parse_retry`, and `tool_loop:empty_retry` event handlers, none of which were touched. Therefore retry behavior is preserved by virtue of being in another package.
- **Slow-state cache invariant preserved.** All 8 invalidation sites — `promptForApiKey`, `clearApiKey`, `setOllamaAuthToken`, `clearOllamaAuthToken`, `setTavilyKey`, `handleMessage('setApiKey')`, `handleMessage('signInWithBurtson')`, and `vscode.workspace.onDidChangeConfiguration` (via `provider.invalidateSlowStateCacheExternal()`) — now funnel through `SlowStateCache.invalidate()` in `src/provider/slowStateCache.ts`. Drop a `console.warn` inside that method to audit live; every mutation surface should fire it once.
- **Pre-v1.7.349 file sizes:** extension.ts 8,374 lines (post-Phase-1). **Post-v1.7.349:** extension.ts 294, BanditStealthViewProvider.ts ~7,320, plus ~16 new focused modules under `src/agent/`, `src/commands/`, `src/provider/`, and `src/storageKeys.ts`. Total tree is roughly the same — code moved, not deleted.

## 1.7.348

- **Git authorship trailer text now lives in a single shared module — first step toward unifying the extension and CLI prompt builders.** Pre-v1.7.348 the `## Git Authorship` block (the rules about appending `Co-authored-by: Bandit <bandit@burtson.ai>` with literal angle brackets so the GitHub avatar resolves) was inlined verbatim in `packages/stealth-core-runtime/src/extensionSystemPrompt.ts` and `apps/bandit-cli/src/systemPrompt.ts`. Drift between them was a question of WHEN, not IF. Extracted to `packages/stealth-core-runtime/src/sharedPromptSections.ts` with two helpers: `buildGitAuthorshipBlock(coauthor)` for the extension's heading-per-rule layout and `buildGitAuthorshipBullet(coauthor, surfaceHint?)` for the CLI's bulleted `## How to work` list. CLI passes its `/coauthor off` discovery hint as the surface-specific suffix; extension renders without it (the extension surface doesn't have a `/coauthor` command). Five contract tests pin the shape and the LITERAL-angle-brackets requirement, so the next "while I'm here" edit to either surface trips a regression instead of silently diverging.
- **What did NOT move (intentional drift, deferred to follow-up):** `WORKING_STYLE` bullets, `SKILL_AUTHORING` text, the small-model compensation rules. The CLI runs small/medium Ollama models locally and its `WORKING_STYLE_SMALL_MID` carries 12 verbose safety bullets; the extension's `SMALL_MODEL_QUIRKS` is 3 tight bullets that fit its medium-tier defaults. The CLI's `SKILL_AUTHORING` shows a full GitHub-CLI example skill; the extension's uses a tighter Karpathy shape. These divergences are intentional and reflect real per-surface failure modes — collapsing them would require behavior testing on each side, not a mechanical rewrite. Documented in `sharedPromptSections.ts` so future contributors know which sections are deliberately separate.

## 1.7.347

- **`PortfolioProvider.flushState` no longer awaits secrets + MCP snapshot on every 16 ms streaming tick.** This is the closer for the IDE-vs-CLI perceived performance gap users have been flagging since 1.7.340. The gap was never prompt-eval bound (the runtime fix already dropped the IDE prompt to 5.6 KB while the CLI still used ~21 KB and felt faster) — it was host-rendering bound: at sustained 30–60 tok/s during streaming, `flushState` ran 60×/sec and on every tick it did 2× `await context.secrets.get(...)` + `await buildMcpSnapshot(...)` + `resolveTavilyKey(config)`, even though none of those values change during a single turn. Added a `slowStateCache` that holds `hasApiKey`, `hasStoredApiKey`, `apiKeyTrimmed` (for the MCP pool's sync resolveAuthToken callback), `hasOllamaAuthToken`, `hasTavilyKey`, and `mcpSnapshot`. Cache populates on the first flush of a turn, reuses for every subsequent flush WHILE `isBusy` is true, refreshes outside streaming so external mutations (CLI's `/tavily`, another window setting a key, MCP server reconnect) reflect promptly between turns. Explicit invalidation hooks wired at every mutation site: `promptForApiKey`, `clearApiKey`, message-channel API-key set, OAuth sign-in completion, `setOllamaAuthToken`, `clearOllamaAuthToken`, `setTavilyKey`, and `vscode.workspace.onDidChangeConfiguration` for any `banditStealth.*` setting change. Net effect: during streaming `flushState` now does zero async waits for the slow-changing fields — the secrets reads and MCP snapshot only fire when something has actually changed.
- **The terminal CLI shows a live plan checklist.** When the agent updates its todo list mid-task, a styled `● plan · N/M done` block (✓ done · ▪ active · ☐ pending) is committed to the scrollback as it evolves, so you can watch the plan progress instead of it living only in the model's context.
- **Send a message while the agent is working (CLI).** Type during a turn and press Enter — your message echoes by the spinner, confirms `✓ queued`, and runs as the next turn. The mid-turn type-ahead that the input-frame refactor had dropped is back.
- **CLI turn timer shows the turn, not the whole session.** The status line's time now reflects the current (or last) turn's duration instead of total time since launch, so a quick answer reads "3s" rather than the whole session's elapsed.
- **CLI live tokens/sec reflects real generation speed.** The streaming rate now clocks only active-streaming time, so it no longer reads artificially low on tool-heavy turns where most of the wall-clock is spent waiting on tools or the network.
- **Cleaner terminal tab title.** The window/tab reads `bandit — <project>` at the prompt and the active prompt during a turn, instead of the host's generic `node …/bin/bandit` path.
- **New CLI spinner — "shifty eyes" with a breathing glow.** The braille spinner is now a pair of mask-slit eyes that dart and blink; on truecolor terminals the loader glyph smoothly breathes in the accent color.

## 1.7.346

- **Final-anchor re-prompt slot — the last-resort recovery before terminal throw.** Closes the resilience trilogy that started with v1.7.343's gate widening and continued with v1.7.344's outer-layer text retry. After every prior retry slot is spent (3 native attempts → channel switch → 3 text attempts → outer-text-fallback retry → 3 more text attempts → previously terminal throw), the loop now pushes a clean re-anchor message that restates the original user goal verbatim and retries one more time. Rationale: by that point in the failure cascade, the conversation may carry partial tool_call deltas or half-emitted reasoning blocks that the model keeps anchoring on; a fresh goal restatement with explicit "Recovery attempt — discarding partial state" framing breaks that lock. The full ladder before terminal throw is now 12 chat invocations (vs 9 pre-v1.7.346, 6 pre-v1.7.344, 3 pre-v1.7.343). Verified by two contract tests: recovery-via-final-anchor (succeeds on the 7th text-channel call after 6 sustained failures) and exhausted-everything (terminal throw fires correctly after the final-anchor slot is spent). Emits `tool_loop:final_anchor_retry` for telemetry — the same event surface used by `tool_loop:text_fallback_retry` and `tool_loop:llm_retry` so dashboards can graph all three.

## 1.7.345

- **CLI prompt builder now tier-gates sections the same way the extension's builder has since v1.7.340.** Pre-1.7.345 the captured CLI system prompt on a fresh `bandit-logic` invocation sat at ~21 KB — every model, frontier or compact, got the full rulebook including the small-model compensation bullets ("CRITICAL RULE: never claim to have written code unless…", "Be environment-aware: verify what's installed BEFORE coding against it", "Verification results are authoritative — pivot, do NOT retry"), the full slash-command table, the filesystem-scope primer, and the skill-authoring guide. Refactored `apps/bandit-cli/src/systemPrompt.ts` to split sections into named constants and compose them per `getModelCapabilities(modelId).tier`: large-tier models get identity + core working-style bullets + file formats + git authorship + a one-line slash-command hint (~10 KB total); small/mid-tier models still get the full safety net (~19 KB) because their failure modes warrant the prose. Skill-authoring is gated on the user goal matching `/\bskills?\b/i` so it doesn't burn ~2 KB on a plain Q&A turn. The two new option fields (`modelId`, `userGoal`) are backwards-compatible — the eval harness and any external caller that omits them defaults to the conservative 'small' tier, so safety bullets never accidentally get cut. Verified savings: `bandit-logic` drops from ~21 KB to **9,909 chars** (53% reduction), matching the extension's 5.6 KB direction of travel. Pinned by `apps/bandit-cli/test/systemPrompt.test.ts` (10 scenarios across tiers + skill-gating + coauthor branching + backwards-compat).

## 1.7.344

- **Double-failure path is no longer terminal — text channel gets one outer-layer retry after the native fallback before throwing.** v1.7.343's gate-widening fix made the common-case transient blip recoverable on the native channel, but a transient blip on the text channel right after the native→text switch still hard-threw `Upstream model request failed` straight at the user — the worst UX moment of the whole turn. Added a one-shot `textFallbackRetryUsed` slot in the outer catch (after `nativeFallbackUsed` already fired) that re-enters `streamAndAggregate` on the text channel after a 2.4s backoff. Sustained failure after that outer retry slot is genuinely terminal — by then we've spent 30+ s and a clean error is more helpful than another silent retry. Two contract tests cover the new path: recovery-via-outer-retry (no terminal throw), and exhausted-everything (terminal throw fires correctly after the slot is spent). Total chat invocations on a sustained-failure turn: 3 native + 3 text inner + 3 text outer-retry = 9 attempts before terminal throw, vs 3 + 3 = 6 pre-fix.

## 1.7.343

CLI changes shipped alongside the runtime work in this release:

- **CLI: live plan dock, mid-turn send, per-turn timer, active tok/s, clean title.** Plan checklist commits to scrollback on each `todo_write` (visible + evolving); spinner gains a mid-turn composer row — type+Enter while a turn runs and the message queues to run after it. Status time is now per-turn (was session-since-boot, which read as if one turn took the whole session); live tok/s clocks active-streaming only so it matches the post-stream rate; terminal title is `bandit — <dir>` / the prompt instead of the node path. Adds `docs/ink-turn-view-plan.md` for the persistent-composer + `/btw-nudge` follow-up.

Extension + runtime changes:

- **Widened the inner same-channel retry gate so native-tools turns get the same backoff ladder text-only turns have always had.** `tool-use-loop.ts:2581` gated transient-error replay on `!tools || tools.length === 0` — meaning any native-tools turn (the typical case after 1.7.340) hit a single 500 and immediately triggered the disruptive native→text envelope switch, with a second blip on text hard-failing the whole turn. The gate exists to prevent re-emitting tool_call deltas after partial output, but that risk is already covered by `safeToReplay = text.length === 0`. The widened gate (`!tools || tools.length === 0 || safeToReplay`) catches transient gateway/load-balancer blips on the native channel without risking duplicated deltas. Pure-text turns still get the full backoff ladder they had. Sustained native-channel failure still falls back to text correctly. Two contract tests cover both paths: (a) the recovery-from-single-blip happy path where no fallback fires, and (b) the eventual fallback after `MAX_TRANSIENT_RETRIES` exhausts.
- **Added `packages/stealth-core-runtime/test/nativeToolsGating.test.ts`** — the test that would have caught 1.7.339. Asserts the combined gating chain (cache + built-in profile + behavior profile preference + provider kind) resolves `nativeTools = true` for every model where both capability AND behavior agree, even when an auto-detected stale cache entry says otherwise. Covers `bandit-logic`, `bandit-logic:latest`, `qwen3.6:27b/35b`, `qwen2.5-coder:32b/14b` on both `ollama` and `bandit` providers, with an extra suite for the cache-pollution scenario. Also asserts text-tools models (gemma3, gemma4, llama3 base) do NOT flip to native-tools regardless of provider — guard against the inverse regression.
- **Added `packages/stealth-core-runtime/test/promptBudget.test.ts`** — the CI gate that would have caught the 1.7.339 prompt bloat. Per-tier budgets (`SYSTEM_PROMPT_BUDGETS = { small: 8 KB, medium: 10 KB, large: 14 KB }`) chosen at roughly 2× current composed size so honest additions still fit while a regression like the slash-command-table getting un-gated or `SMALL_MODEL_QUIRKS` mistakenly firing on a large-tier model fires the assert. Scenarios cover every tier × every gated path (default, user-goal-triggered `SKILL_AUTHORING`, `coauthor=false`, `customBasePrompt` prepended). `SYSTEM_PROMPT_BUDGETS` and `getSystemPromptBudget` are now exported from `@burtson-labs/stealth-core-runtime` so `/config` can render them inline in a future patch.

## 1.7.342

- **Two new `WORKING_STYLE` rules to cut redundant per-iteration reasoning.** Turn audits of the Portfolio repo (`turn-2026-05-30T04-38-17-841Z-lg3d.jsonl` on a "tell me what this repo does at a high level but dive deep" prompt) showed `bandit-logic` opening every iteration's reasoning block with "The user wants X. Let me do Y" — iter 0, 1, 2, 3, 4, 5, 6 all re-stated the goal in slightly different prose before getting to the next decision. On a 27B local model at ~30s/iter that's a multi-minute tax on every multi-turn prompt and is the source of the "agent looks stuck answering its own questions" feel — each iteration's reasoning block looks like a fresh re-anchor instead of forward motion. Added two prompt rules to attack it: (1) **Stay on goal — do not re-state it.** The conversation already contains the request; reasoning tokens belong on the NEXT decision, not on re-anchoring on a goal that was clear three iterations ago. (2) **Commit when you have enough.** Once the gathered evidence answers the question, ANSWER — don't pad with one more probe. Pure prompt-side intervention, no harness change, so it lands the moment the runtime ships. Goal-anchor refire telemetry will show whether iteration counts on multi-turn prompts compress.
- **Investigation note (no code change yet): IDE vs CLI perceived perf gap.** Confirmed that the runtime fix in 1.7.340 dropped the IDE system prompt to 5,564 chars; the CLI is still building its prompt via `apps/bandit-cli/src/systemPrompt.ts` (~21 KB) on the same model, yet the CLI feels faster to the user. That means the gap is NOT prompt-eval bound on the server — it's host-rendering bound on the client. `PortfolioProvider.flushState` runs on a 16 ms debounce during streaming and does two `context.secrets.get()` awaits per flush plus a full `WebviewState` rebuild including the entire conversation array. At sustained 30–60 tok/s that's ~60 secret reads/sec, ~60 full-state serializations/sec, ~60 webview re-renders/sec. The CLI's stdout path costs effectively zero per token. Fix is a non-trivial perf refactor (cache the slow-changing parts of `flushState`, send incremental message-delta updates during streaming instead of full state) — leaving as a follow-up task instead of guessing without measurement.

## 1.7.341

- **Spinner stops lying about "generating tool call" when the model is actually streaming the final answer.** On any non-initial agent iteration, the harness suppresses LLM prose from the UI by default (small-model preamble like "Okay, I've read the file. Now I'll…" is junk between tool calls and would clutter the transcript). The suppression set a status marker `⟳ generating tool call · 28s` so the user knew tokens were arriving. But on the LAST iteration the suppressed stream is the model's FINAL prose answer — not preamble — and the marker kept reading "generating tool call" for the full 30–60s it took a 2,000-token deep-dive answer to stream. `buildStatusText` now flips the label to `⟳ streaming response · …` once elapsed > 5s AND streamed bytes > 1 KB; at that scale it's no longer plausibly a JSON tool_call header. `TAIL_MARKERS_RE` and `TOOL_CALL_GEN_MARKER_RE` were extended to strip both label variants.
- **Chat feed stops yanking you back to the bottom when you scroll up mid-answer.** Auto-scroll used a 10 px "near bottom" threshold + a one-shot programmatic-scroll-ignore ref. During long streaming answers the threshold was so tight that any tiny scroll back into the bottom 10 px (or any scroll event eaten by the ref-eating race) re-enabled auto-scroll, and the next streaming chunk's scroll-to-bottom effect ripped you out of whatever you were reading. Replaced with direction-aware tracking: a `lastScrollTopRef` records position on every scroll, and an UPWARD user scroll outside the bottom band (200 px now, instead of 10 px) disengages auto-scroll immediately and stays disengaged until the user themselves scrolls back into the bottom band. Programmatic scrolls re-prime the tracking position but never change the auto-scroll state.

## 1.7.340

- **Native tool calling restored for `bandit-logic` and every other model with a built-in capability profile.** The Ollama auto-detector (`queryOllamaModelCapabilities`) hard-coded `supportsToolCalling: false` for any model it queried via `/api/show` at boot, then wrote that into `runtimeCapabilitiesCache`. `getModelCapabilities` consulted the cache BEFORE `BUILT_IN_PROFILES`, so the cached entry silently masked the hand-tuned profile — `bandit-logic`'s `supportsToolCalling: true` got overridden with `false`, the `nativeTools` gate at `extension.ts:3981` evaluated false, `tools[]` was never sent in `/api/chat`, the model emitted `<think>...</think>` then halted because it had no native tool schema to fill in, ollama's qwen3.5 parser EOF'd waiting for tool markup, and the `nativeToolFailureFallback` couldn't recover because the SAME `RENDERER qwen3.5` parser kept EOF'ing on the text-envelope retries. Symptoms: 3 consecutive `bandit-reasoning` blocks per "deep dive" prompt with zero tool calls, then `500 EOF` from `/api/chat`. Two fixes: (1) `getModelCapabilities` now checks built-in profiles FIRST, with cache as fallback for unknown models — explicit profiles always win; (2) the auto-detector now reads Ollama's `capabilities[]` array (`"completion","vision","tools","thinking"`) instead of hard-coding false, so even models without a built-in profile report tool support accurately. Verified: tap capture before fix showed `tools: 0` + 30 KB system prompt + reasoning-only loop; after fix `tools: 29` + 5.5 KB system prompt + real `list_files`/`read_file`/`git_log` calls. The 25 KB prompt reduction is a side effect — the layered prompt's tier gates (`SMALL_MODEL_QUIRKS` and friends) were firing because the cached `tier: 'medium'` masked the built-in `tier: 'large'`; restoring the correct tier dropped a lot of small-model compensation boilerplate the model never needed.
- **Added `packages/stealth-core-runtime/test/modelCapabilities.test.ts`** — regression suite asserting built-in profile precedence for `bandit-logic`, `qwen3.6`, `qwen2.5-coder`, `qwen2.5`, `llama3.1` even when a stale cache entry says `supportsToolCalling: false`. This test would have caught the bug at PR time.

## 1.7.339

- **MCP tools stay registered after `/mcp reload`.** Reloading re-read your `mcp-servers.json` but dropped each server's cached tool list, so the very next prompt — unless it happened to mention the server by name or a trigger word like "email" — registered zero tools, and the agent reported `<server>.<tool> not registered` and fell back to shell. `/mcp reload` now re-primes the tool cache from disk exactly like a fresh launch does, so a reloaded server's tools are available immediately on the next turn regardless of how you phrase the prompt.

## 1.7.338

- **Stop / Esc cancellation now cascades to background subagents.** Before: hitting Stop in the IDE (or Esc in the CLI) aborted the parent agent's loop, but spawned background subagents kept running their own loops because they had no reference to the parent's `AbortSignal`. The backgroundStore stayed "N running," the UI showed activity that wouldn't quit, and the only recovery was killing the whole process. `buildTaskTool` now accepts a `getParentSignal` callback resolved at each subagent spawn; the CLI passes `opts.signal` (per-turn AbortController), the IDE passes the active `turnAbortController.signal`. When the parent aborts, every in-flight subagent sees the signal on its next loop check and exits cleanly; the task is marked `cancelled` in the store (not `failed` — the run was interrupted, not a real error) and the panel clears.

## 1.7.337

- **Spinner tok/s no longer jumps up at iteration boundaries.** The displayed rate was being computed against the per-iteration spinner `startedAt`, which resets between tool calls — so the divisor shrunk while the cumulative token count stayed the same and you'd see "619 tok @ 10 tok/s" turn into "619 tok @ 206 tok/s" at the next iteration with no new tokens actually arriving. Rate now anchors against a TURN-level `firstTokenAt` timestamp that survives spinner restarts within the turn, so the displayed rate matches what you actually see streaming.
- **Memory migration wizard is much louder.** First-run feedback was "couldn't see the confirm text for each file" and "couldn't see the commit message." Per-file headers are now bordered with `━` accent rules + bold `FILE N of M` step counter; the `[a/e/s/q]` picker line is bold-accented with a clear `>` cue; and the apply-complete summary lands inside a `═` accent border so it jumps out of scrollback instead of disappearing inline.

## 1.7.336

- **Background subagent completions arrive mid-turn instead of forcing the parent agent to poll.** With a 3-concurrent background-task cap, the parent agent would spawn 3, hit the cap, then burn 5+ minutes of LLM wall-clock calling `check_task` once per iteration waiting for one to free up before spawning the next. Real run audit found 15 LLM iterations with 38 `check_task` calls and 0 productive moves in the middle of a single turn. The fix: `ToolUseLoop` now accepts a `drainExternalMessages` callback that the host wires to its `backgroundStore`. When a subagent completes (or fails / is cancelled) during the parent's run, the synopsis is queued; at the start of the parent's next iteration the loop drains the queue and appends each synopsis as a system-style user message before the next LLM call. The parent sees completions AS THEY HAPPEN, can spawn the next subagent immediately, and the poll loop vanishes. Both the CLI and the IDE wire their backgroundStores into this path, so the fix lands on both surfaces.

## 1.7.335

- **Hallucinated `bandit-*` envelopes no longer render as fake panels.** Gemma 4 / Qwen 3.6 sometimes parrot host-emitted log fences (`bandit-tl`, `bandit-reasoning`, `bandit-subagent`, and mangled variants like `bandit-reasoni`) in their prose because they've seen them in training transcripts. Three structured renderers already exist for the legitimate fences; anything `bandit-*` falling through to the generic code-block renderer is by definition a model invention. The fallback now drops it silently instead of painting it as a labeled "BANDIT-…" panel with a COPY button, which made the hallucination look like real Bandit output.
- **Background subagent narration uses the task title, not the raw id.** `check_task` and `list_tasks` output now lead with the task's short goal-derived title in quotes ("the security review is still running…"). System-prompt instruction reinforces it: when the agent reports on a background task it refers to "the security review" instead of pasting `task-mpr7i4jb-hths` into prose. Title formatter strips common imperative openers ("Do a", "Investigate") so it reads as a noun phrase inside a sentence.
- **System prompt tightens the rule that plan items must be marked `completed` immediately.** The most common drop on multi-step turns was agents creating a plan, doing the work, but never flipping `pending` → `completed` — so users saw an all-open list while subagents ran and tools fired. New rule: after every tool result that finishes a planned step, the very NEXT action is `todo_write` with the matching item flipped. One plan item per tool result is the rule of thumb.

## 1.7.334

- **Hotfix: URL-based MCP servers actually load now.** v1.7.333's loader still required `cfg.command` to be a string, so URL-only entries (the whole point of v1.7.333) were silently dropped at parse time and you'd see "no servers configured" even with a correctly-written config. The loader now accepts an entry as valid when EITHER `command` (stdio) OR `url` (Streamable HTTP) is set. The env-block BANDIT_API_KEY auto-inject also skips URL entries — they auth via the pool's `resolveAuthToken` callback, not a child-process env var.

## 1.7.333

- **Remote MCP servers (Streamable HTTP transport).** `McpServerConfig` now accepts a `url` + `auth` instead of (or alongside) `command`/`args`/`env`. URL-based entries connect via `@modelcontextprotocol/sdk`'s `StreamableHTTPClientTransport` — the same shape Cloudflare's MCP Workers, Vercel's MCP Adapter, and Claude.ai's custom connectors use. The trust gate adapts: for URL servers it shows the URL + auth method instead of the spawn command. Verified end-to-end against `mcp.burtson.ai` — the server's Streamable HTTP endpoint accepted `X-API-Key: <BANDIT_API_KEY>` and returned a clean `initialize` response.
- **Bandit Cloud key flows through to remote MCP servers.** `auth: 'bandit'` (or `{ type: 'bandit-api-key' }`) on a server entry tells Bandit to attach `X-API-Key: <key>` on every request. The key resolves from env `BANDIT_API_KEY` → `~/.bandit/config.json` `bandit.apiKey` in the CLI, and from VS Code SecretStorage in the IDE. Sample config:
  ```json
  "burtson-labs": {
    "url": "https://mcp.burtson.ai/mcp",
    "auth": "bandit",
    "activation": "always"
  }
  ```

## 1.7.332

- **Tavily key now syncs between the CLI and the IDE.** Set it in one place, the other sees it on the next turn. The IDE writes to `~/.bandit/config.json` (the same file the CLI's `/tavily` command writes to) AND keeps the VS Code setting mirror for Settings Sync + backward compat. Both surfaces resolve through the same order: env `TAVILY_API_KEY` wins → `~/.bandit/config.json` → VS Code setting fallback.
- **Spinner token count now reflects reasoning, not just visible content.** For reasoning models (`bandit-logic`, Qwen 3.6, DeepSeek-R1) the count used to freeze at whatever it was when the last content chunk landed — so during a long thinking-only phase the left side stayed at e.g. `204 tok` while the right side rate (`tok / elapsed_secs`) kept recomputing against an ever-growing elapsed and appeared to drift. Thinking deltas now bump the same counter content deltas do, so `1.2K tok @ 145 tok/s` keeps moving the whole turn.

## 1.7.331

- **`/memory migrate` works in the IDE chat too.** Typing it in the Bandit Stealth chat input now opens an integrated VS Code terminal and runs `bandit /memory migrate` in your workspace root — same wizard, same UX, just hosted in the terminal pane instead of the chat composer. The wizard's interactive picker + editor spawn need terminal stdin, so terminal-first is the cleanest one-time-setup story. `/memory migrate apply` launches the per-file accept/edit/skip wizard the same way.

## 1.7.330

- **`/memory migrate` — built-in wizard to refactor an existing BANDIT.md / CLAUDE.md / AGENTS.md into the lazy-load topic memory shape.** Two-step flow: `/memory migrate` queues an agent prompt that reads your existing memory, drafts topic splits + a fresh Karpathy-shape BANDIT.md, and writes everything to `.bandit/migration-preview/` along with a `plan.json` manifest. Then `/memory migrate apply` launches an interactive picker that walks you through every proposed file with `[a]ccept` / `[e]dit` / `[s]kip` / `[q]uit` — `[e]` opens the file in `$VISUAL` → `$EDITOR` → `code --wait` (when running inside a VS Code terminal) → `nano` (macOS/Linux) → `notepad` (Windows), whichever resolves first. `[q]` at any point leaves your workspace untouched. On apply the original BANDIT.md is preserved as `BANDIT.md.before-migration`. Custom template: drop a `~/.bandit/bandit-template.md` and the agent uses it as the BANDIT.md skeleton instead of the Karpathy default.

## 1.7.328

- **Dismiss completed background subagents in the chat panel.** Running tasks already had a `×` cancel button; completed / failed / cancelled tasks now have a `×` dismiss button that clears them from the tile WITHOUT stuffing the synopsis into your next prompt. Optimistic local UI so the dismiss feels instant; the extension flips the consumed flag, which both removes the task from the tile and skips it in the auto-injection drain. Same path the agent uses internally when it acknowledges a result — we're just letting the human ack manually too.

## 1.7.327

- **Live narrator block for background subagents.** When the agent spawns subagents via `task(run_in_background: true)`, a compact `▸ background tasks` block now paints above the composer showing each running task's goal, iteration count, tool call count, last tool, and elapsed time. The block updates on every store event (`start` / `progress` / `complete` / `failed` / `cancelled`) AND on a 2-second wallclock tick for elapsed-time refresh; empties to nothing when no tasks are running. Pure rendering — no second model, no extra inference, no GPU contention — so it works identically on Ollama, OpenAI-compatible, and Bandit Cloud. The point: you can see real progress instead of silence (or the model hallucinating fake progress fences to fill the void).

## 1.7.326

- **Paste really stops leaking 'v' now.** v1.7.324 added a Ctrl+V suppression flag that didn't actually work — ink-text-input's `useInput` subscribes to ink's input event during its mount effect, which fires BEFORE InkInputFrame's `useInput` (React child-first effect order), so by the time we set the suppression flag the 'v' was already in the store and the post-paste strip's baseline (`store.getSnapshot().value`) included it — off by one, so the equality check missed and the 'v' survived. The strip now uses the pre-event `props.value` snapshot passed in from InkInputFrame as its baseline, which still reflects the last RENDERED buffer (no re-render has happened during the keystroke yet), so the subtraction lines up and `v@.bandit/pastes/...png` becomes `@.bandit/pastes/...png`. The mention regex matches, the image bytes attach, vision works.

## 1.7.325

- **Tavily web-search BYOK lives in the chat panel now.** Settings → Connections has a new "Tavily web search (BYOK)" card right under the MCP servers section, with a password input + Save / Clear buttons that mirror the Ollama auth-token card. The key is stored as the global `banditStealth.webSearch.tavilyApiKey` setting; only a presence flag crosses the postMessage boundary, so the key bytes never reach the renderer. The Command Palette entry still works (and uses the same persistence path).

## 1.7.324

- **Bandit can see pasted images again.** Pasting a clipboard image was producing a buffer like `v@.bandit/pastes/paste-…png` because the main composer's Ctrl+V branch wasn't arming the spurious-'v' suppressor (only the @-mention overlay branch was). The mention regex requires whitespace before `@`, so the leaked 'v' broke detection — the model never saw the image and Bandit would say "I don't have a tool to read local image files". The suppressor is now armed in both branches, so the buffer becomes `@.bandit/pastes/paste-…png` and the image bytes attach to the chat payload as intended.
- **Cursor jumps to the end of the path after a paste.** ink-text-input only repositions the cursor when the new value SHRINKS past the old offset — going from `""` to `"@xyz"` left the cursor stranded at column 0, so the next thing you typed landed in front of the path. The composer now bumps a `cursorBumpKey` on every programmatic value change (paste, history recall, type-ahead replay, external `rl.write`), which forces a fresh TextInput mount with `cursorOffset = value.length`.
- **Shift+Backspace and Ctrl+U clear the input.** Shift+Backspace is the natural binding; Ctrl+U is the POSIX "kill line" fallback for terminals (macOS Terminal, default gnome-terminal) that flatten Shift+Backspace into a plain Backspace.

## 1.7.323

- **Live token rate in the spinner.** The during-turn status line now shows generation speed alongside the count — `1.2K tok @ 145 tok/s · 7s` instead of just `~1.2K tokens · 7s`. A glance tells you whether the model is moving at speed or chugging. Rate kicks in once we have ≥3s of elapsed time so the divisor is statistically meaningful. End-of-turn recap line uses the same shape so live and final readouts share vocabulary.
- **Spinner breathes.** Every third frame of the braille rotation now renders bold, layering a gentle two-beat pulse over the 10-frame spin. Pure SGR (no truecolor required, respects the active theme on any terminal that supports basic bold).

## 1.7.322

- **Pasting a clipboard image no longer leaves a duplicate composer box in scrollback.** The post-paste "✓ image pasted (NN KB) → path" confirmation was going out via `process.stdout.write`, which ink 7 doesn't patch — only `console.*` calls go through ink's frame-aware writer that re-renders the composer below the new output. The raw `stdout.write` broke ink's render tracking, so the next composer frame landed below the now-wrong cursor position and the previous frame got stranded above as scrollback. Switched to `console.log`; ink handles the rest.

## 1.7.321

- **`!ls`-style shell escapes no longer hang on the first-use y/N gate.** Pressing `y` did nothing because the user's original submission had set `submitting=true` on the ink store (which unmounts the InkInputFrame), so there was no composer to type the answer into and `replGetLine` waited forever on a line event that could never arrive. `replGetLine` now calls `rl.prompt()` before going to sleep — the ink interface clears the submitting flag, re-mounts the composer, and the answer arrives normally. Fixes the same shape of hang for every other mid-turn y/N gate (plan-preview, future inline prompts, etc.).
- **Bring-your-own Tavily web-search key (CLI + extension).** The `web_search` tool has always supported a key, but setting it required editing a config file or exporting `TAVILY_API_KEY` in every shell. New paths: in the CLI, `/tavily <key>` saves to `~/.bandit/config.json` under `tools.tavily.apiKey` (and `/tavily status` / `/tavily clear`); in the extension, **Bandit Stealth: Set Tavily Web Search Key (BYOK)** in the command palette opens a password input that writes the global `banditStealth.webSearch.tavilyApiKey` setting. Env still wins, so `TAVILY_API_KEY` in your shell beats the persisted value when both are set.

## 1.7.320

- **MCP trust check renders cleanly above the composer with a clear y/a/n picker.** The trust gate used to resume the ink input frame to read the user's choice, which painted a fresh composer that snapshotted into scrollback the moment we re-paused for the rest of the turn — leaving stray empty composer boxes littered through the conversation. And the y/a/n prompt itself was getting clobbered by the spinner ticking 12 times a second on the same line. Now the trust gate stays paused with ink, pauses the spinner for the duration, prints the check info directly above where the composer will re-mount, shows a one-line `[y] allow once    [a] always allow    [n] deny` picker, and reads a single keystroke. Esc cancels. No more extra composer boxes; no more invisible prompt line.

## 1.7.319

- **Critical fix: /help and other slash commands no longer exit the CLI.** Every submit set a `submitting` flag that hid the input frame so ink's unmount (during a turn) wouldn't snapshot a half-typed composer into scrollback. For agent turns the post-turn cleanup cleared that flag, but slash commands and other non-pause paths never went through cleanup — the input frame stayed unmounted, ink's own bookkeeping unref'd stdin, and the process exited cleanly the moment the worker finished. `rl.prompt()` now clears the flag so the input frame re-mounts on every line path, not just agent turns.
- **Permission picker no longer cancels the turn when you navigate with arrow keys.** The Esc-cancel watcher added in v1.7.318 fired on the leading `\x1b` byte of every arrow-key sequence (`\x1b[A`/`\x1b[B`/etc.), aborting the turn the moment the user moved the picker selection. The watcher now skips escape sequences (CSI / SS3 prefixes) and only fires on a standalone Esc; it also stays out of the way entirely while a sub-flow owns stdin.

## 1.7.318

- **Critical fix: CLI no longer exits to the shell after the first turn.** Every turn paused (unmounted) ink while the agent ran, but the matching resume in the post-turn cleanup was missing — a stale comment hid the gap. Because the ink path holds the event loop open through ink itself, the unmount left Node with nothing to do and the process exited cleanly to the shell. The post-turn cleanup now re-mounts ink before re-prompting, so the input frame is always back when the agent finishes.
- **Esc cancels an in-flight turn again under ink.** Previously Esc only worked when the input frame was mounted — during a turn ink was unmounted and the InkInputFrame's escape handler couldn't fire, so Esc was silently dead. The ink interface now keeps stdin in raw mode through the turn and watches for the Esc byte itself, routing it to the same turn-abort path. Matches the behavior that worked before the ink switch.
- **Tab completes slash commands again.** ink-text-input doesn't consult the readline completer, so `/he<Tab>` did nothing under the ink input. The InkInputFrame now intercepts Tab outside the @-mention overlay, runs the existing completer, and auto-completes single matches (and extends to the longest common prefix when several share one).
- **Type-ahead during a turn surfaces cleanly.** Plain-text bytes typed while ink is paused are kept in a small buffer and seeded into the input frame on resume — matches the readline path's buffered-during-turn behavior. Cursor keys and other control sequences are dropped (re-inserting them as text would corrupt the prompt).

## 1.7.317

- **Critical fix: permission picker no longer crashes the CLI on every prompt.** v1.7.315's permission-picker refactor introduced an infinite-recursion bug — the `restoreRl` helper recursively called itself instead of `rl.resume()` because of an over-eager `replace_all` during the refactor. Any tool that triggered the picker (every `write_file`, `apply_edit`, `replace_range`, `run_command` against an untrusted target) hit `RangeError: Maximum call stack size exceeded` and exited to the shell. Now a one-character fix in the helper body.
- **Reverted v1.7.316's "trust patchConsole" experiment.** Removing the pause-during-turn looked clean on paper — ink 7's `patchConsole: true` is supposed to route `process.stdout.write` through ink's frame-aware writer. In practice the spinner's 80ms `\r\x1b[2K` ticks plus the model token stream overwhelmed that path: trust-gate `[y/a/n]` prompts got clobbered by the spinner redraw, and the empty composer still snapshotted into scrollback. Back to v1.7.314's pattern (pause during turn + submitting flag + microtask defer) so the live frame is gone BEFORE pause/unmount fires — no leaked composer between turns.

### Known limitation (now scoped to a follow-up)
- **No live typing feedback during a turn.** ink is unmounted while the agent runs; characters are still captured by Node's stdin buffer and surface on resume but aren't echoed in real-time. The proper fix routes the agent's per-event output through ink's `<Static>` (committed lines) + a `<Live>` region (streaming tokens + spinner) so ink can stay mounted without fighting raw stdout writes. That's the next architectural pass — scoped, not a band-aid.

## 1.7.316

- **Live composer stays visible while the agent is working — and no more frame-snapshot bloat.** Stopped pausing/unmounting the ink input layer for the duration of each turn. ink 7's default `patchConsole: true` routes `process.stdout.write` through ink's own frame-aware writer — every agent write clears the live frame in place, writes above it, and re-renders the frame underneath — so the composer stays interactive and visible the whole turn AND no stale snapshots leak into scrollback. The trust gate and permission picker still pause locally for their own raw-stdin needs, but normal turns no longer touch the mount/unmount lifecycle.
- **MCP trust prompt no longer shows a duplicate empty composer.** Was a downstream effect of the pause/unmount cycle — the gate's "temporarily resume ink for input" path remounted a fresh empty frame above the prompt. With ink staying mounted, the gate's `isPaused()` check returns false and the dupe never appears.
- **Ctrl+V paste no longer flashes a one-character `> v` frame before the mention lands.** Previously the strip-v heuristic cleaned the buffer state after the async clipboard read returned, but the intermediate frame render (showing just `v`) had already leaked into scrollback as a phantom composer box. The onChange wrapper now suppresses the spurious `v` BEFORE TextInput commits it, so the first render after Ctrl+V already shows the mention path — no intermediate frame.

### Recovered
- **Live typing feedback during turns is back** (was the known limitation in 1.7.315 — fixed here by keeping ink mounted).

## 1.7.315

- **Final stray horizontal rule between turns is gone on the ink path.** `renderStatusBar` printed a divider underneath the right-aligned `bandit-logic · N turns · …` label to bracket the readline prompt — but the ink box already has its own rounded border, so the extra rule was redundant noise that the user kept seeing as "a line break after each user message." Skipped for ink; readline path keeps it.
- **Permission picker no longer crashes Bandit mid-turn under ink.** The interactive picker (the `▸ allow once / session / always / deny / deny+note` overlay) unconditionally called `rl.resume()` in its cleanup paths. With ink already paused for the duration of the turn, that resume mounted a FRESH ink instance into the middle of the agent's ongoing stdout writes (spinner ticks, model tokens, tool banners) — and the process exited. The picker now snapshots whether rl was paused before it ran and only resumes if IT did the pausing. The "deny + note" follow-up temporarily resumes ink so you can see the note as you type it, then re-pauses.
- **`use mcp` / `via mcp` / "model context protocol" prompts now activate every configured server.** v1.7.313's first-time-spawn gate required the user's prompt to mention the server by name or one of its derived triggers (`slack` / `email` / `repo`), which meant generic phrasing like "grab the last email with mcp" against a custom-named server (e.g. `burtson-labs`) skipped enumeration entirely — and the agent then claimed "I don't have MCP tools configured." `isServerMentioned` now treats the literal keywords `mcp` and `model context protocol` as universal triggers across all servers.

### Known limitation (will address in a follow-up)
- **No live composer feedback while the agent is working.** v1.7.314's pause-during-turn fix means the ink frame is unmounted for the turn duration, so typing during a run isn't echoed in real-time. Characters are still captured by Node's stdin buffer and surface in the input box when the turn finishes — nothing is lost — but the lack of visual feedback during long runs is confusing. The proper fix routes the agent's output through ink's `<Static>` so ink can stay mounted, which is a real refactor; queued for the next pass.

## 1.7.314

- **Composer outline no longer leaks into scrollback between turns.** Submitting a prompt now hides the live frame BEFORE ink unmounts and defers the line emit to the next microtask so React flushes the empty-frame render first — the prior render (with the just-typed text inside its border) never makes it into scrollback as a snapshot. Each turn now shows: your `❯ <text>` line, the agent's response, your next `❯ <text>` line. No stale composer boxes, no dashed separator that was actually the leaked frame's bottom border.
- **`@`-overlay no longer hijacks backspace.** TextInput stays focused while the overlay is open, so backspace removes characters from the buffer normally and the overlay search re-runs against the smaller query — instead of forcing the previous Esc → backspace → Esc → backspace dance. Enter still finalizes the highlighted entry when the overlay is showing matches (handled via a wrapped onSubmit, so there's no double-fire); Tab still descends into directories; Up/Down navigate; Esc dismisses.
- **Ctrl+V paste no longer leaves a stray `v` in the buffer.** ink's useInput catches Ctrl+V, but TextInput sees the same keystroke and inserts a literal `v` at the cursor — so the buffer used to end up as `v@.bandit/pastes/paste-….png`. We now snapshot the buffer length at Ctrl+V time and strip the spurious `v` from the tail before appending the @-mention. Subsequent typing the user does between Ctrl+V and the clipboard read returning is preserved.

## 1.7.313

- **MCP trust prompt no longer fires on prompts that don't mention an MCP server, even on a fresh install.** v1.7.311 cached the tool list across sessions, but the very first session still spawned every configured server just to enumerate (since there was no cache yet) — which fired the trust gate on "hi". The enumeration call now defers the first-time spawn until the user's prompt either mentions the server by name or one of its derived triggers (slack/email/repo/etc.). Subsequent prompts hit the cache and stay silent.
- **MCP trust prompt now reads input correctly when fired mid-turn.** With ink paused for the duration of the agent's turn, the prompt's `replGetLine()` was waiting for a frame that no longer existed — the user's `y/a/n` answer went to their shell instead of bandit (and bandit hung). The gate now temporarily resumes ink for the question, then re-pauses, so the answer lands where the user typed it.

## 1.7.312

- **Ink input frame no longer leaves a snapshot of the previous composer in scrollback after every turn.** Each turn now pauses ink before the agent runs (clearing the dynamic frame), lets the spinner / tool calls / model tokens stream to stdout cleanly, then remounts a fresh empty frame at the bottom. The stack of half-empty composer boxes climbing up the screen is gone — committed prompts show as a single `❯ <text>` line followed by the agent's response, nothing else.
- **Rich tip line pinned under the input box.** The minimal `? for shortcuts` hint expanded back to the full `? shortcuts · /doctor setup · /review changes · @path pin · Ctrl+V image` so the common entry points are visible without pressing `?` first. ink redraws this in-place per render so there's no scrollback cost to keeping it rich.
- **Stray dashed divider above the input box is gone.** The inter-turn `─────` rule is suppressed on the ink path — the box border already provides the visual separation, and the extra horizontal rule jammed right above it read as a stray dash, not as a separator. Readline path keeps the divider.

## 1.7.311

- **MCP trust prompt no longer fires on every first message — it now fires only when the agent actually wants to use an MCP tool.** The per-turn tool registry build calls `discoverTools` on each configured MCP server; previously that always spawned the child process (just to introspect its tool list), which is what tripped the trust gate even on a plain "hi". The pool now caches each server's tool list at `~/.bandit/mcp-tool-cache.json` keyed by config fingerprint. On boot Bandit primes the cache and `discoverTools` short-circuits without spawning. The first session after a fresh install (or after rotating env / changing args) still spawns once to populate the cache; every session after that is silent until the agent invokes a tool. Cache is automatically pruned of stale fingerprints on boot.

## 1.7.310

- **Ink input frame is now the default — `--ink` is no longer required.** Run `bandit` and you land in a single rounded-border input box with a minimal `? for shortcuts` hint underneath. Submitted prompts commit through ink's own scrollback layer, so the prior frame no longer leaves a divider+input+footer strip behind every time (the stacked empty boxes climbing up the screen and the stray right-edge bracket characters are gone). The legacy readline path is still available behind `--no-ink` or `BANDIT_INK_INPUT=0` for environments where ink misbehaves.
- **`@`-mention overlay: Tab now descends into directories.** Hit Tab on a directory entry (one ending in `/`) and the overlay stays open scoped to that directory — `@apps/` → keep typing → `@apps/bandit-cli/` → Tab again to drill deeper. Tab on a file entry, or Enter on anything, inserts the path and closes the overlay. Up/Down still navigate, Esc dismisses.

## 1.7.309

- **`AGENTS.md` joins `BANDIT.md` and `CLAUDE.md` as an auto-loaded project memory file.** Drop an `AGENTS.md` at the workspace root and the agent loads it into the system prompt every turn, alongside any other memory files present. This matches the OpenAI Codex / GitHub Copilot convention so existing AGENTS.md-shaped repos work without renaming.
- **New `MEMORY.md` + `memory/` lazy-load pattern for topic memory.** For facts that only matter on some tasks (migration playbooks, area-specific quirks, deprecated-module history), drop a `MEMORY.md` index at the repo root with entries like `- [Title](memory/<slug>.md) — when this topic is relevant`. The 4 KB index loads into every system prompt; the linked files do not. When a hook matches the current task, the agent calls the new `read_memory(name="<slug>")` tool to pull in the full file on demand. The repo's own `MEMORY.md` + `memory/` directory ships as the reference implementation.
- **`/init` now scaffolds the Karpathy two-section shape — Behavior + Project facts — instead of the prior 10-line Notes stub.** The README documents this shape as the format that works best; `/init` now writes it directly so a fresh BANDIT.md matches what the docs describe. The repo's own BANDIT.md was rewritten to the same shape.

## 1.7.308

- **`bandit --ink` no longer leaves a stack of empty input frames in scrollback.** Each submitted prompt now writes as a single `❯ <text>` line above the active input — only the *current* input has the divider+footer frame around it, matching what most coding-agent CLIs do. The previous behavior froze the whole framed input box into scrollback on every submit, so a few turns later the screen was wallpapered with hollow boxes.
- **`@path` now opens an inline suggestion overlay above the input.** Type `@` (at the start of a line or after whitespace) and a fuzzy-matched list of workspace files appears above the divider; arrow keys navigate, Tab or Enter inserts the picked path, Esc dismisses. Replaces the readline-path's external picker that fought ink for raw stdin and never opened. Same `fuzzyMatchWorkspaceFiles` matcher powers both paths so ranking matches the Tab completer.
- **Up/Down recall in ink mode now walks an in-session history ring** (last 200 unique submitted prompts) instead of calling unwired placeholders. Empty input + Up = most recent prompt; Down past the newest = clear to a fresh empty line.

## 1.7.307

- **Opt-in ink input layer fixes the wrap/resize/multi-line-paste failure modes of the v1.7.306 frame.** Run `bandit --ink` (or set `BANDIT_INK_INPUT=1`) to swap the readline + ANSI cursor-dance footer for an ink-rendered persistent frame. Long inputs that wrap to a second line stay inside the frame, window resize redraws the dividers at the new width, multi-line paste preserves newlines without splitting into N queued turns, and the cursor stays where you typed. Readline is still the default — pass the flag when you want the preview, leave it off for the existing path.

## 1.7.306

- **CLI input area now has a persistent bottom frame on every prompt cycle, not just at boot.** The v1.7.300 framed-prompt commit shipped the top divider on every cycle but only painted the bottom divider+tip ONCE at boot — so after the first turn's output rendered, the bottom edge of the frame scrolled out of view forever and the input area looked half-open. A new ANSI-anchored footer renders below the active prompt on every cycle using save/restore cursor codes (with a 2-row pre-allocation so the layout survives even when the prompt would otherwise land on the terminal's last row). Known fragility of this ANSI approach: long inputs that wrap to a second line overlap the divider; multi-line paste shifts the layout; window-resize between prompt and submit leaves stale geometry. A full ink-based rewrite of the input layer is queued as the next CLI change (v1.7.307+) — that's the durable fix.

## 1.7.305

- **Bandit Agent Framework is now licensed under the Apache License 2.0** (was MIT). Apache 2.0 adds an explicit patent grant from contributors to downstream users, an explicit trademark protection clause, and a NOTICE-file convention — all the things you want when a coding agent gains broader contribution from companies whose IP teams care about patent indemnity. Permissive in every other way that mattered under MIT: anyone can still use, modify, distribute, sell, or build closed-source products on top of it. The repo now ships a top-level NOTICE file alongside the LICENSE; downstream redistributors should preserve both. Affects all 13 packages in the monorepo (CLI, extension, runtime, agent-core, host-kit, agent-adapters, etc.) plus the README and CONTRIBUTING.md license sections. No code changes — the user-facing behavior is identical.

## 1.7.304

- **`BANDIT_AUTH_URL` env var lets self-hosters point the sign-in flow at their own OIDC issuer.** The CLI and extension OAuth flows previously hardcoded `https://auth.burtson.ai` as the device-key issuer, with the only override path being the internal `authBaseUrl` option that callers had to wire up. Setting `BANDIT_AUTH_URL=https://auth.example.com` in the environment now overrides it directly — useful for self-hosted Bandit deployments and the open-source release path. The legacy `AUTH_API_URL` env (used by the Google MCP launcher) keeps working alongside the new name. Resolution order: explicit option → `BANDIT_AUTH_URL` → `AUTH_API_URL` (mcpGoogleConnect only) → Burtson Labs default. README env table updated with both `BANDIT_API_URL` and `BANDIT_AUTH_URL` and their default values.

## 1.7.303

- **`/insights` now finds recent wins across repos instead of only the current workspace.** The report reads both the nearest workspace `.bandit/turns` and global `~/.bandit/turns`, infers each turn's repo from paths/tool output, and adds a deterministic **Recent wins** story that works even when the optional AI summary is disabled. The work reconstruction now carries outcome snippets and external MCP/Gmail-style action counts into Bigger arcs, Largest work highlights, `/insights --text`, and the AI-summary payload. This is what makes multi-turn arcs — a feature build, CLI polish, cross-repo work — show up as recognizable accomplishments instead of chopped-up turn-log fragments.
- **`/trace` is now a real turn browser across CLI and extension.** Both hosts opt into the shared host-kit reader's workspace + global trace view, so `/trace list` shows recent turns across `.bandit/turns` and `~/.bandit/turns` with scope/workspace metadata, `/trace failed` filters blocked/failed/cancelled runs for debugging, and `/trace <id>` can resolve IDs from either store. Full timelines now show source/workspace in the header so users can examine what happened without hunting through JSONL files.
- **IDE trace logs now have a first-class viewer.** The side panel gets a Trace Logs toolbar button plus Command Palette command (`Bandit Stealth: Trace Logs — Open Viewer`). `/trace`, `/trace failed`, and `/trace <id>` open a dense browser with all/needs-attention filters, workspace/global source labels, prompt/final previews, metrics, permission/retry/fallback counts, a timeline, and an Open JSONL action for raw debugging.

## 1.7.301

- **Secret redaction now catches camelCase JSON config values and `Authorization: Bearer` headers.** The redactor's last-resort pattern only matched SHOUTY_CASE env-style names (`GITHUB_TOKEN=...`, `*_KEY=...`), so values inside JSON config files — including the `apiKey` field of `~/.bandit/config.json` — could surface in tool output, terminal scrollback, and session logs without ever being redacted. Two new patterns cover the gap: one for camelCase identifiers ending in `Key`, `Token`, `Secret`, `Password`, or `Credentials` (matches `"apiKey"`, `"accessToken"`, `"clientSecret"`, `"privateKey"`, etc., and standalone `"password"` / `"secret"`); the other for HTTP `Authorization: Bearer <token>` shapes. Both preserve the field name / header / scheme so the model still knows what kind of credential was hidden — only the value is replaced with a typed `<REDACTED:...>` placeholder.
- **`web_fetch` refuses private, loopback, and link-local addresses unless explicitly enabled.** Previously the tool would GET any URL the model produced, including `http://169.254.169.254/latest/meta-data/` (cloud metadata), `http://localhost:6443` (local kube API), or any RFC1918 internal endpoint. The tool now resolves the hostname before fetch and blocks IPv4 `10.*`, `172.16-31.*`, `192.168.*`, `127.*`, `169.254.*`, `100.64-127.*` (CGNAT), `0.0.0.0/8`, plus IPv6 `::1`, `::`, `::ffff:<private-v4>`, `fc00::/7` (ULA), `fe80::/10` (link-local). Set `BANDIT_ALLOW_PRIVATE_WEB_FETCH=1` to opt back in when you genuinely want the agent reaching an internal endpoint.
- **Custom skill `command:` substitution preserves each parameter as a single argv entry.** Templates used to substitute `{{param}}` and THEN split on whitespace, so a parameter value containing spaces or shell metacharacters fragmented into multiple argv slots (`git {{op}}` with `op="log; touch /tmp/x"` became `['git', 'log;', 'touch', '/tmp/x']`). `runCommand` doesn't shell out so no shell interpretation occurred — but the extra tokens still reached the binary as separate args, which is a privilege-escalation vector for commands taking `--exec` / `--upload-pack` style flags. Templates now split first, then substitute per-token, so each parameter value stays exactly one argv element regardless of contents.
- **`PreToolUse` hook output and the `/memory` preview now pass through the secret redactor.** Blocking-hook stdout/stderr was shown in plaintext and written to `.bandit/turns/*.jsonl` without redaction — if a validation hook echoed a credential, it leaked. `/memory` displayed BANDIT.md / CLAUDE.md content directly, so a user who pasted a config example into their memory file would see the secret echoed on every invocation. Both paths now wrap their output in the same redactor pipeline as tool output.
- **README** — project-memory section now shows a recommended BANDIT.md scaffold (behavior section + project-facts section); models table reflects the gemma4 family + `bandit-logic` as the actively tested targets; env-var table adds `TAVILY_API_KEY` (for `web_search`), `BANDIT_ALLOW_PRIVATE_WEB_FETCH`, and `BANDIT_NO_SECRET_REDACTION`.

## 1.7.300

- **CLI prompt is now bracketed by dividers so the loading indicator sits in a consistent place above the input.** Turn output and the spinner stream render above a top divider; the `>` input prompt sits between dividers; the footer tip closes the frame underneath. Spinner ticks now have a stable position above the top divider instead of fighting the prompt for the same line.
- **"Deny + note" no longer consumes a stale queued message as the denial reason.** `GetLineFn` now accepts an `{ bypassQueue?: boolean }` option, and the permission picker's `deny + follow-up` reader passes `bypassQueue: true`. Previously: user types "fix the test" mid-turn while the agent is running, agent later hits a write that needs permission, user picks `deny + note`, and the stale "fix the test" got consumed as the denial reason — their actual typed note then landed in the queue as a new prompt. Now the follow-up always waits for fresh input.

## 1.7.299

- **Mid-turn native→text tool-channel fallback now tells the model explicitly.** Right-way fix #4, final in the series. When the upstream model returns a retryable error (500, transient gateway timeout, etc.) during native-tools mode, the loop swaps to the text-based tool-call channel and rebuilds the system prompt. Prior behavior: just retried — the model often anchored on the previous native-tools envelope shape it had been generating, and emitted native-style payloads into the void for 2-4 iterations before the new system-prompt instructions sank in. Now a synthetic user message goes into the message stack before the retry, calling out: provider error summary, channel switched, native payloads from the prior attempt were discarded, re-emit the pending action using `<tool_call>` markup outside of any reasoning block. Existing fallback test extended to pin the synthetic message shape.

## 1.7.298

- **`apply_patch` applies hunks independently with whitespace-tolerant fallback — one bad hunk no longer poisons a multi-file patch.** Right-way fix #3. Prior behavior: a 5-file unified diff with 12 hunks would abort the ENTIRE patch on the first hunk whose context line had drifted (e.g. from a previous edit in the same session shifting whitespace by one character). Model then had to regenerate the whole patch. New behavior: each hunk attempts independently and is reported per-hunk; the file is written with whatever applied, and partial success returns `isError:false` so the model can rebuild just the failing hunks instead of starting over. When exact match misses, a whitespace-tolerant fallback collapses runs of spaces/tabs and retries — if it produces a unique match, the hunk lands at the correct byte range; if it's still missing or ambiguous, just that hunk is reported failed with a content preview. Same per-action recovery for the multi-action case: a failed Update on `a.txt` no longer prevents a clean Update on `b.txt` later in the same envelope. 4 new contract tests pin partial-success, whitespace tolerance, all-fail isError, and cross-action recovery.

## 1.7.297

- **Hard cap on no-tool-call responses per turn — model can't spin on reasoning-only output anymore.** Right-way fix #2. The individual stall detectors (`empty_retry`, `narratedButNoAction`, `thinking_off_recovery`, `parse_retry`, `prose_loop`) each had their own caps, but they chained. `thinking_off_recovery` resets the consecutive-empty counter to zero, and the model could move between failure modes faster than any one detector could give up. Mark's Portfolio session captured 6 sequential reasoning-only responses inside iteration 4 before the loop terminated silently with a useless final answer (`"I need to stop wrapping tool calls in reasoning blocks"`). New turn-level counter increments on EVERY response without a `<tool_call>` and **never resets**; at 4 attempts the loop force-terminates with a clear final answer that quotes the latest reasoning, echoes the original goal, and lists concrete recovery actions for the user (narrower scope, `/new` for a fresh context, paste back the last tool error). Existing detector nudges still fire once each below the cap; this is the stop-the-bleeding gate.

## 1.7.296

- **`replace_range` no longer loops on `expected_hash` mismatches — the warning is logged but the edit proceeds.** Prior behavior: model copies `shown_hash` from a wider `read_file` (e.g. lines 40-54), passes it to `replace_range` on a narrower range (lines 43-50), hashes diverge (different byte ranges), edit rejected. Model re-reads, picks up another wider hash, retries, fails again. The framework's `hasFileBeenRead` guard is the actual safety mechanism — in Bandit's single-process / single-turn model, the file only changes between read and write if the agent itself wrote it. The hash check was secondary safety that turned into a primary trap. `expected_hash` is now advisory: if passed and divergent, a one-line warning lands in the tool result so the model can notice on its next turn, but the edit goes through. `expected_old` stays strict — that's an opt-in surgical-edit guard the model uses intentionally, and mismatch there really does mean "the line I thought I was editing isn't here." First in a four-part "right-way" series addressing recurring tool-loop snags (see roadmap notes for v1.7.297-299).

## 1.7.295

- **Burtson Labs MCP connector no longer fails to load with `Cannot find module 'zod/v3'`.** The MCP SDK's CommonJS `zod-compat.js` does `require('zod/v3')` against the zod package installed alongside it. pnpm placed `zod` next to the SDK inside `node_modules/.pnpm/@modelcontextprotocol+sdk@.../node_modules/zod` (as a symlink), but the VSIX build's `cp --dereference` follows the SDK symlink and copies the SDK files — it never traverses the SDK's pnpm-store sibling directory, so the bundled VSIX shipped the SDK with zero zod installed anywhere in `extension/node_modules`. Adding `zod` as a direct dependency of `bandit-stealth` hoists it to `extension/node_modules/zod`, where Node's CommonJS upward search finds it from the SDK's `zod-compat.js`. Reload the extension after upgrading and `/mcp` should show `burtson-labs` connecting cleanly instead of the module-resolution error.

## 1.7.294

- **`replace_range` hash-mismatch error now gives the model a one-step recovery path instead of looping on re-reads.** The most common failure mode: model passes the `shown_hash` from a WIDER `read_file` (e.g. lines 40-54) as `expected_hash` for a NARROWER `replace_range` (lines 43-50). The hashes are over different byte ranges and never match. The old error said "re-read the exact range and retry," and small models repeatedly emitted reasoning ("let me re-read…") without actually retrying — Mark caught a session with 4 consecutive reasoning blocks and zero progress. The error now surfaces (a) the **actual current hash** for the requested range, (b) a **snippet of the current content** so the model can sanity-check the target, and (c) two explicit one-step options: retry with the new hash, OR drop `expected_hash` entirely (the read-tracking guard still protects against editing unread files).

## 1.7.293

- **Plan block in the IDE no longer renders raw JSON.** `todo_write` declared its `items` parameter as a plain string with no JSON schema, so the agent-core tool-call parser stringified each `{content, status}` object on the way into the store. `TodoStore.upsert()` then treated those JSON-shaped strings as bare-text todos and the Plan disclosure rendered lines like `○ {"content":"Install TypeScript","status":"done"}` instead of `○ Install TypeScript`. Two coordinated fixes: (1) the tool now declares a proper `array<{content, status}>` schema so native-tools providers send a real array end-to-end; (2) `TodoStore.upsert()` defensively re-parses array entries that look like JSON objects, so legacy callers (and the text-tool-loop parser) recover the right shape. New regression test pins the failure case.

## 1.7.292

- **Hallucinated `bandit-tl` cards no longer leak into the reasoning disclosure.** The existing fake-tool-log detector scans the model's response text for fabricated `bandit-tl` / `bandit-run` / `bandit-subagent` JSON fences (small models hallucinate these because they've seen the host emit them in training conversations). It missed the case where the model emits them inside its `<think>` channel — those bypass the response-text check and land verbatim in the rendered reasoning disclosure as raw JSON, often duplicating an action that ALSO rendered properly as a tool-timeline row below. The webview's `bandit-reasoning` fence renderer now strips embedded `bandit-(tl|run|subagent)` fences from the reasoning content before display; if a reasoning block was ONLY hallucinated card markup it renders as nothing.

## 1.7.291

- **CLI recap wraps to 2 lines instead of getting hard-truncated mid-word.** Prior shape was `✻ recap: "<prompt>" → <outcome>` packed into one line and hard-cut at `cols - 5` with an `…`. On real-world prompts the outcome (the more useful half) was the part that got lopped — e.g. `→ The Google MCP server only supports one active connection at a time — I can't switch between account` chopped at "account". New shape is two lines with independent ellipsis budgets per side, so the outcome stays readable regardless of how long the prompt summary was.
- **Opt-in stdout diagnostic for tracking stray bytes between prompts.** Set `BANDIT_DEBUG_STDOUT=1` to wrap `process.stdout.write` and log every call (timestamp, length, first 80 chars, call-site stack frame) to `.bandit/stdout-trace.log`. Off by default — no overhead. Added to triage a reproducible-but-non-deterministic single-character leak (stray `s` appearing in the prompt area between commands with no agent response). Capture once with the env var set, share the trace, fix the offending writer.

## 1.7.290

- **Queued messages now carry their attachments AND can be cancelled individually.** Two paired fixes for the IDE composer queue:
  - When a user submitted a message while the agent was already streaming, the composer cleared the text but **kept attached images and context files in the composer** — those attachments never reached the queued send, so users had to manually re-attach when the queue drained. The queue is now typed `{ id, text, images, files, autoContext }` and the immediate-send branch's clear (`setImageAttachments([])`, `setContextFiles([])`) also fires on the queue branch. The drain effect forwards images / files / autoContext on each dispatched message.
  - The single "N queued · sends after this turn" pill is replaced with one cancellable pill per queued message: text preview (truncated at 60 chars), an `img` / `file` attachment count, and an ✕ button that drops just that message. Tab-focusable, accent-hover ring. `queuedItems` + `onCancelQueued` are new optional ChatComposer props; older callers that pass only `queuedCount` still get the original single-pill rendering.

## 1.7.289

- **Webview directory rename — `webview-v2/` → `webview/`, `media/v2/` → `media/webview/`.** The v1/v2 split disappeared two refactors ago but the directory names lingered, making the repo look mid-rewrite to anyone landing on it cold. Pure rename: `webview/vite.config.ts` outDir, `helpers/webviewHtml.ts` asset paths, the `build:webview:v2` package script (now `build:webview`), the `scripts/build-vsix.cjs` invocation, and the planner-test path fixtures all updated in lockstep. Two unreferenced placeholder shims (`src/webview/services/chatService.js` / `runtimeBridge.js`) deleted along with the empty `services/` directory. No behavior change.

## 1.7.288

- **CLI pasted text lands as ONE message, not N queued turns.** readline fires a separate `line` event for every newline, so a 30-line paste used to enqueue 30 separate turns (with the "queued (30) — sends after current turn" spam to match). The line handler now buffers submissions and flushes on a 50ms debounce: typed input feels identical (50ms is imperceptible), but a paste — whose lines all arrive within a few ms — coalesces into one submission. Sub-flow paths (permission prompt, @-mention picker, `?` overlay) bypass the buffer so single-keypress answers stay instant.

## 1.7.287

- **Large-file edits get a line-range fast path.** New shared `replace_range` tool replaces an inclusive line range using the line numbers from `read_file`, with an optional `expected_hash` guard copied from the `shown_hash` header. This gives open models a lower-friction path for 400+ line files: no full-file rewrite, no giant exact `find` string, and the same permission/diff/checkpoint/read-cache behavior in both the CLI and extension.
- **Long IDE chats now render a bounded message window by default.** The side panel keeps the full transcript in state/history, but React only mounts the latest 80 messages unless the user expands earlier messages. This trims DOM work during multi-hour sessions while preserving the complete conversation and backend context.
- **Duplicate reasoning cards are collapsed in the IDE transcript.** Tool-using turns stream `bandit-reasoning` fences live, but the final model response can still contain the same reasoning fence; appending that final response produced two identical reasoning cards above the actual answer. The extension now de-dupes exact reasoning fences and strips final-response reasoning that already streamed into the activity transcript.

## 1.7.286

- **Extension feels snappier — sync debounce dropped from 60 ms (~16 fps) to 16 ms (one 60 fps frame).** The CLI writes to stdout per chunk with no debounce, which is why it always felt more responsive even though both share the same runtime. 16 ms still batches multiple chunks that arrive within one paint frame; the webview re-render budget is the real ceiling.
- **Reasoning streams inline with the iteration that produced it.** The `suppressStreamPreamble` filter was nuking `bandit-reasoning` fence chunks on every non-initial iteration along with prose preambles. The reasoning then re-surfaced via `finalResponse` at turn-end, so users saw chain-of-thought cards appear AFTER the tool cards they described. Fence state is now tracked across chunks and reasoning is always allowed through; prose preambles ("Okay, I read the file. Now I'll…") stay suppressed.
- **Diff card and reasoning card expand/collapse state survives stream re-renders.** Every chunk re-rendered the markdown via `dangerouslySetInnerHTML` and reset `<details>` to its default state — short diffs popped open, long diffs popped closed, reasoning popped back open after the user collapsed it. New `diffOpenState` / `reasoningOpenState` maps mirror the existing `subagentOpenState` pattern, keyed by content hash so the toggle survives chunks of the same card.
- **Narrate-no-action detector now catches "rewrite" / "redesign" / "fix" / "edit" / "modify" / "polish" / "wire" / "style" and 30+ other intent verbs.** Failure mode that motivated the patch: model ran 4 `read_file` calls, then emitted "I'll redesign the portfolio… Let me rewrite both files." with NO tool_call. The turn closed as a "final answer" because neither `redesign` nor `rewrite` was on the verb list — the detector is the safety net for narrate-then-stall and missing a verb means a silent stall costs the user the whole turn. List rebalanced to cover the common intent-to-write verbs.

## 1.7.285

- **Agent no longer gaslights itself about which tools exist.** Three coordinated fixes for the failure mode where the model claims a tool isn't available — or silently abandons a request after a tool error — and the only "fix" was for the user to restart Bandit.
  - **False-tool-absence detector.** When the model's no-tool-call response contains an absence phrase ("I don't have access to X", "X is not available", "there is no X tool", "I cannot find a X tool") AND a registered tool's bare name (or its camelCase-spaced form) appears in the response, the loop pushes a corrective user message listing the actually-registered names and tells the model to retry. Capped at one correction per turn so a model that legitimately lacks a capability can still close out honestly.
  - **Tool-error recovery nudge.** When the prior iteration's tool call returned `isError: true` and THIS iteration emits no tool_call, the loop pushes a one-shot nudge: retry with corrected params OR explicitly state the precondition you lack. Stops the agent from quietly dropping the request when one MCP call rejects.
  - **Tool list re-injected on aggressive compaction.** When compaction collapses >25% / >10k tokens of conversation history (the same threshold that already triggers a goal re-anchor), the anchor block now also includes a "## TOOLS CURRENTLY AVAILABLE THIS TURN" list — MCP-namespaced tools surface first, capped at 40 names. Defends against the case where an earlier error message survived the compaction while the success path didn't, leaving the model trusting prose over schema.

## 1.7.284

- **Permission picker now gates MCP mutating tools.** Before today, the default-ask gate only covered four in-tree tools (`write_file`, `apply_edit`, `apply_patch`, `run_command`); every MCP-bridged tool defaulted to `'allow'` and ran with no prompt. So `createFilter` / `modifyMessageLabels` / `trashMessage` / `archiveMessage` / `sendEmail` could silently mutate the user's inbox, calendar, drive, etc. while the in-tree `write_file` correctly asked first. The evaluator now also defaults to `'ask'` for any tool whose name starts with a mutating verb (`create*` / `update*` / `modify*` / `delete*` / `remove*` / `trash*` / `archive*` / `move*` / `send*` / `post*` / `add*` / `insert*` / `replace*` / `rename*` / `duplicate*` / `batch*` / `write*` / `append*` / `clear*` / `copy*` / `upload*` / `revoke*` / `grant*` / `triage*` / `apply*` / `set*` / `protect*` / `group*` / `ungroup*` / `freeze*` / `autoResize*` / `reply*` / `cancel*` / `quickAdd*`). MCP namespace prefixes (`burtson-labs.createFilter` or `mcp__server__createFilter`) are stripped before the test runs. Read-only patterns (`list*` / `get*` / `search*` / `read*`) are deliberately excluded — the agent can still browse without prompt-spam. Workspace `permissions.allow` entries (e.g. `burtson-labs.createFilter`) still skip the prompt for tools the user has pre-approved.

## 1.7.283

- **Burtson Labs MCP commands now namespaced.** `/mcp google connect` reads like "connect to Google's MCP" — which becomes increasingly wrong as more MCP servers ship Google integrations. Canonical form is now `/mcp blabs google connect|list|disconnect`. Accepted aliases for the namespace prefix: `blabs`, `burtson-labs` (matches the mcp-servers.json server key), `burtson` (matches the brand prefix). The legacy `/mcp google …` form still works for muscle memory but emits a one-line deprecation hint pointing at the new shape. Extension pattern: when other Burtson Labs providers ship (Office 365, Slack, GitHub via the same OAuth broker), they slot in as `/mcp blabs <provider> connect` without naming collisions.

## 1.7.282

- **MCP tools with nested-object params actually work end-to-end now.** v1.7.281 fixed the schema the model sees (object/array types preserved), but a separate regex bug in the MCP adapter was silently undoing the round-trip: when the model emitted `<tool_call>{"name":"createFilter","params":{"criteria":{"from":"npm"},...}}</tool_call>` the tool-call parser stringified the nested values (`params.criteria = '{"from":"npm"}'`) and the adapter was *supposed* to JSON.parse them back into objects before invoking the MCP tool. The check `if (/^...|\[|\{|"..."$/.test(trimmed))` only matched a SINGLE literal `[` or `{` character — not a full JSON object — so the parse never ran. createFilter / modifyMessageLabels / any structured-param tool received raw strings and got rejected by the MCP server's zod validator with "Expected object, received string." Adapter now checks `trimmed.startsWith('{')` / `startsWith('[')` for the JSON-object/array path. New regression test pins the exact case.

## 1.7.281

- **MCP tools with object/array parameters now actually work.** `AgentToolParameter` carries an optional JSON-Schema `schema` field end-to-end: the MCP→AgentTool adapter populates it from the source `inputSchema`, the native-tools provider schema renders the full shape (object with properties / array of typed items / enums / required), and the XML system-prompt block adds inline type hints like `(object — pass JSON like {"from": …, "to": …})`. Pre-fix, every MCP param was flattened to `type: "string"` regardless of its real shape, so calls like `createFilter` and `modifyMessageLabels` failed with "Expected object, received string" from the MCP server's zod validator before ever reaching the Google API. 4 new schema-passthrough tests pin the contract (object preservation, array-of-string, legacy fallback, prompt-block hint rendering).

## 1.7.280

- **Noticing-prompt pivot detector.** User messages that match a noticing/clarifying question pattern (`"are we using these?"`, `"did you remember X?"`, `"isn't this missing Y?"`, `"where's the…?"`, `"shouldn't we…?"`, `"what about Z?"`, etc) now inject a one-time synthetic guidance message at the START of the turn instructing the model to identify the implicit gap and address it directly, rather than continuing any prior plan. Covers the failure mode where a user spots a gap from a prior turn (e.g. "the data files aren't being used") and the agent reads the prompt as a generic "keep going" signal and scaffolds more new artifacts instead of wiring up the existing ones. 14 new unit tests pin the matched stems + the not-matched cases (long requests, mid-sentence "are we", contracted "where's").
- **Session-scoped read cache eliminates redundant file reads across turns.** The CLI now tracks each successful `read_file` (path + mtime + size + timestamp) in an in-memory session map and surfaces them to the model as a `## Already read this session` block in the system prompt on every subsequent turn. The model sees what it already has and can skip the re-read — saving a full LLM round-trip (~30-90s per iteration on bandit-logic-class models) whenever multi-turn work touches the same files. Stat-checked each render: entries auto-drop when the file changes on disk, when it's deleted, or when the agent writes to it via `write_file` / `apply_edit` / `apply_patch`. Cache caps at 12 most-recent entries to keep the prompt block bounded.

## 1.7.279

- **`/mcp google connect` now auto-reloads the MCP pool on success.** The OAuth flow writes the burtson-labs server entry to `~/.bandit/mcp-servers.json`, but the running session's pool was initialised at startup and wouldn't see the new entry without an explicit `/mcp reload` — meaning users went through the consent screen, then watched the agent still report "I don't have a Google MCP" because the in-memory pool was stale. The slash command now calls the host's reload hook immediately after a successful connect and shows `↳ auto-reloaded MCP pool — N servers now active.` so the very next prompt can use the new Google tools without restart.
- **Cleared all 44 transitive npm advisories** (9 high / 31 moderate / 4 low) across direct deps (axios, dompurify, react-router-dom, markdown-it, yaml — bumped to latest patches) and transitive deps reachable through `@modelcontextprotocol/sdk` (hono, fast-uri, qs, ip-address, diff — pinned via `pnpm.overrides` in the root package.json since the SDK transitively imports older versions). Final `pnpm audit --prod` reports zero vulnerabilities.

## 1.7.278

- **`/mcp google connect` now finishes the job — registers the MCP server too.** Earlier versions of the OAuth handshake landed credentials in AuthApi but never wrote the matching `burtson-labs` server entry to `~/.bandit/mcp-servers.json`, so the agent's tool registry never received Gmail/Drive/Sheets/Calendar tools and asking "get the last email" failed silently with "I don't have a Google MCP." The connect command now calls `addMcpServerToConfig` on success, auto-detecting a local build or falling back to `npx -y @burtson-labs/mcp-server`. Idempotent — re-running on an already-registered server is a no-op. Output now includes a "↳ registered MCP server" line and a "restart Bandit or run `/mcp reload`" hint.
- **CLI session start surfaces "0 MCP servers configured" instead of going silent.** When `registerMcpServersFromDisk` finds nothing on disk, the boot line now reads `[mcp] no servers configured — /mcp google connect to register the Burtson MCP server, or paste a config at ~/.bandit/mcp-servers.json`. Self-diagnosing instead of a silent registry miss the user has to chase down.
- **New "subject-not-modified" detector catches the half-done refactor failure.** When the user's goal contains a refactor verb (`refactor` / `break out` / `split` / `extract` / `move` / `reorganize` / `restructure` / `consolidate`) AND the model READS files for context AND WRITES different files but never modifies the source files it read, the loop now nudges the model: *"You read X for context, wrote N new files, but you never modified X — the refactor is incomplete."* One-shot per turn. Covers the failure mode where the agent scaffolds new component files for a "break this out" request but never updates the original file to consume them.
- **Narrate-no-action detector now recognizes planning verbs.** The verb-list used to determine "model announced intent but emitted no tool_call" was missing common planning/creation verbs (`plan`, `start`, `begin`, `create`, `write`, `build`, `update`, `implement`, `refactor`, `generate`, `scaffold`, `tackle`, `draft`, `outline`, `organize`, `structure`, `kick off`, etc). Symptom: a turn ends with iter=0 after a response like *"Let me plan this out…"* and the detector doesn't fire because `plan` wasn't on the list, so the loop terminates believing the response was a final answer. The list now covers the planning-verb cluster too.

## 1.7.277

- **IDE `/doctor` reaches parity with the CLI.** The side-panel composer now accepts `/doctor` and renders a no-model-call diagnostic covering workspace/git state, project memory, permission settings, workspace skills, provider health/API key state, active model behavior profile, watchdog configuration, recent turn traces, and next best actions. The CLI docs now list the existing `/doctor` command too.
- **Repository metadata is closer to open-source ready.** Public packages now advertise the repo, GitHub issue tracker, and MIT license consistently; the web app uses `.env.example` instead of tracked operator `.env` files; root docs no longer claim notifications/background work are missing; and GitHub issue/PR templates give outside contributors a clear intake path.
- **Repo-overview prompts stop over-fanning into blocking subagents.** "Tell me about this repo" / "deep dive this repo" now instructs both hosts to do a bounded parent-agent survey first instead of immediately spawning `task` subagents. The tool loop also caps multiple foreground `task` calls in one model response to the first subagent and tells the model to use `run_in_background="true"` for true parallel audits, preventing the side panel from looking stuck behind several synchronous investigations.

## 1.7.276

- **Extension model-stall handling now matches the CLI.** The side-panel chat adapter reuses the provider for the whole turn, races first-token waits against Stop, and tags no-token stalls as `WATCHDOG` errors with the same prompt-size/peer-aware timeout formula as the CLI. Text-tool calls retry when no tokens were emitted, while native tool-call stalls or 5xx parser failures degrade to Bandit's text protocol for the current step instead of killing the turn.
- **Model behavior profiles now enforce loop guardrails in both hosts.** `.bandit/model-profiles.json` is no longer just descriptive for output budget and parallelism: `context.outputBudgetTokens` drives heavy edit-batch serialization, `reliability.maxParallelTools` caps per-iteration fanout, and `protocol.nativeToolFailureFallback` controls whether native failures can fall back to text tools. `/trace` records batch-serialization events so model-specific guardrails are visible after the run.

## 1.7.275

- **Notifications now cover the moments users actually miss.** The CLI gets opt-in desktop notifications via `/notify on` and optional terminal bell via `/notify sound on` for approval prompts, turn failures, background-task completion, and long-running turn completion. The extension now uses VS Code notifications when the panel is hidden and Bandit needs approval, when background tasks complete/fail, when a turn fails, and when long turns complete; settings `banditStealth.notifications.enabled` and `banditStealth.notifications.minTurnMs` control the behavior.
- **Permission UX is now easier to audit after the fact.** Both hosts append explicit `permission-request`, `permission-decision`, and `permission-denied` events to `.bandit/turns`, and `/trace` summarizes approval prompts, decisions, and denials instead of burying them as generic blocked tools. The CLI prompt now spells out scope choices in plain language, while the extension card receives the same risk summary and clearer CTAs (`Allow once`, `Allow session`, `Always for target`, `Deny`).

## 1.7.274

- **Trace/profile debugging is now shared across the CLI and extension.** Every turn log under `.bandit/turns` can be inspected with `/trace`, including prompt preview, tool calls, retries, native-tool fallback, blocked calls, errors, and final output. `/trace list` gives a compact recent-run index, and `/trace <id>` opens the full timeline. Both hosts use the same host-kit parser so the debugging surface stays in parity.
- **Model behavior profiles separate harness strategy from raw model capability detection.** `/profile [model]` now explains the active model's tool protocol, native-to-text fallback policy, safe context/output budgets, compaction mode, thinking default, max tool parallelism, and known failure modes. Qwen/Bandit Logic keep the native-tool-first path with text fallback, Gemma-family models default to compact text tools, and unknown models stay conservative.
- **Custom local models can be supported with schema data instead of per-model hacks.** Both hosts load `.bandit/model-profiles.json`; the extension also watches it and reloads on change. Profiles match model-name prefixes and can override protocol, context, prompting, and reliability fields, including explicit `thinking: "off"` mapping to Ollama `think:false`.

## 1.7.273

- **CLI: native tool-call failures now degrade instead of killing the turn.** Bandit still starts each turn with native tool calling for models that support it, but retryable upstream failures like the Ollama/Qwen tool-parser `500 Upstream model request failed` path now fall back for that in-flight step to Bandit's text tool protocol and continue the turn. Text-tool requests also get short no-token retry/backoff for transient 5xx/network failures. Permission prompts are easier to scan too: large diffs now compact around changed hunks, scope choices split across readable lines, and retry/fallback status messages are visible in the terminal instead of looking like a dead task.

## 1.7.272

- **Release metadata now catches up to the Helm chart deployment.** The Bandit Stealth web chart was bumped to `0.4.9` after the `v1.7.271` CLI/insights release; this patch release gives that chart bump its own app/CLI version and tag so `main`, package metadata, Helm metadata, and the GitHub release line up cleanly.

## 1.7.271

- **`/insights` now opens with a real journal-entry narrative of what you did.** A new "Your story" headline section sits above the counters and bullet lists — 2 to 4 paragraphs of second-person prose written by your active model, grounded in your actual prompt history. It catches the specifics: the SpaceX outreach email, the deep self-evaluation sweep, the LandingPage scroll bug, the Open VSX vs npm debate. Different every run because it reads the real story from the data, not a template. Works in both the HTML report (`/insights`) and the terminal text view (`/insights --text`). To make this possible the AI input now carries verbatim prompt excerpts (~280 chars × 25) and per-highlight file paths instead of 120-char title prefixes — anyone who previously consented to the AI summary is re-prompted with updated consent copy so the new payload shape is explicit. Standalone `bandit insights` subcommand wires the same narrative pipeline; local Ollama auto-consents (no network egress), Bandit Cloud requires explicit per-machine opt-in.

## 1.7.270

- **`/insights` now tells you what you actually accomplished, not just counts.** A deterministic work-reconstruction layer mines turn logs for the real story — concrete prompts, edited files, commands run, tests, git activity — and surfaces it in two new sections: **Bigger arcs** (per-area workstreams aggregated across the period) and **Largest work highlights** (the actual accomplishments, with file/language/category context). The same data feeds the optional AI summary so it has real evidence to work with instead of guessing from raw counters. Repeated multi-area efforts (canonical sweeps like "deep self-evaluation of Bandit agent capabilities") collapse into ONE highlight card spanning all areas touched, so a month of self-eval runs across 5 areas reads as one big accomplishment instead of 5 noisy duplicates. Free-form prompt titles still stay per-area so unrelated "fix the bug" prompts don't false-merge. Works in both the HTML report (`/insights`) and the terminal text view (`/insights --text`).

## 1.7.269

- **`/mcp google connect` no longer crashes the CLI on timeout.** The 5-minute callback timeout's `.finally(() => clearTimeout(...))` chain created a dangling promise that re-emitted the rejection on a path nothing was awaiting — `awaitCallback` already surfaced the friendly "OAuth callback never landed" message to the user, but Node's default `unhandledRejection` behavior then crashed the CLI process a moment later. The chain now terminates with a no-op `.catch` so the consumer is the sole owner of surfacing the rejection. Same defensive `.catch` added to the bare callback promise so a server-bind failure before `awaitCallback` is consumed can't crash the process either.

## 1.7.268

- **`/mcp google connect` now hits the right service.** The validate step was reading `cfg.apiUrl` (the user's Bandit cloud LLM endpoint at `api.burtson.ai`) as the AuthApi root, then calling `https://api.burtson.ai/api/keys/validate` — a route that doesn't exist on the LLM gateway. Every connect attempt 404'd before the OAuth flow could start. AuthApi lives at `auth.burtson.ai` and is a separate service on a separate ingress; the fallback chain now goes `AUTH_API_URL` env → hardcoded `https://auth.burtson.ai` only, with `cfg.apiUrl` explicitly NOT considered. Two adjacent bugs landed in the same fix: the request body was sending `apiKey` / `audience` / `tokenLifetimeMinutes` (none of which bind to AuthApi's `ApiKeyValidationRequest.Key`, so the controller saw a null key), and the success-path was reading `data.token` when AuthApi returns `gatewayToken`. Now sends `{ key }` and reads `data.gatewayToken`.

## 1.7.267

- **Vision-capable models now actually look at your images.** bandit-logic, bandit-core-1, Gemma 3/4, Qwen 2.5 VL, Qwen 3.6, Llama 3.2 Vision — all advertise `supportsVision: true` and the @-mention pipeline has been forwarding base64 image bytes on `request.images` for months — but the system prompt's file-format section still told every model "Images / video / archives / executables: not readable as text." Small/mid models follow the system prompt verbatim even when the image is sitting right there in the payload, so pasting a screenshot and asking "can you see this?" produced a polite "I cannot view images" refusal. The prompt now branches on the active model's vision capability: vision-capable models get explicit guidance to describe what they see, transcribe visible text, and identify UI elements; text-only models keep the original refusal-and-ask-what-they-want guidance. Symptom captured 2026-05-23: bandit-logic refused a Ctrl+V paste despite the bytes reaching the API call.

## 1.7.266

- **CLI: characters you type mid-turn now actually appear on screen.** The v1.7.258 fix made the spinner stop repainting during a typing pause window, but missed the second half of the problem: readline echoes a typed character as a single raw byte at its tracked cursor position — it doesn't repaint the prompt on its own. So `pauseFor()`'s line-clear (needed to wipe the spinner's last frame) was also wiping the character readline just echoed, leaving the user staring at a blank line while their buffer silently accumulated. The keypress handler now schedules a `_refreshLine()` on the next tick, which lands after pauseFor's clear and writes `<prompt><buffer>` cleanly. Every keystroke extends the pause window AND refreshes the visible prompt, so typing a follow-up mid-turn now reads exactly like typing one at the idle prompt. Symptom captured 2026-05-23: user typed a full follow-up question during a long Qwen 3.5 27B prefill, saw nothing on screen, retyped the same message (visible as a duplicate echo in the recap transcript after the turn completed).

## 1.7.265

- **MCP servers auto-inherit your Bandit cloud API key.** host-kit's `loadMcpServersConfig` now reads `~/.bandit/config.json` and backfills `BANDIT_API_KEY` into every MCP server entry's env block whenever the entry doesn't already pin one. Means a user who's already signed into Bandit cloud with `/connect` doesn't have to paste the same key a second time into `mcp-servers.json` to use the Burtson MCP server. Explicit env entries still win, so multi-key setups stay supported.
- **CLI-native Google Workspace connection flow.** New `/mcp google connect [--workspace=<label>] [--scopes=<csv>]` slash command opens the user's default browser to AuthApi's OAuth flow with the same one-time-ticket pattern the website uses, binds a localhost listener for the callback, and renders success in the terminal — no manual key copy-paste at any step. Users without web access (CI runner, headless dev box, future self-hosted AuthApi deploys) can now authorize workspaces without leaving Bandit. Companion subcommands `/mcp google list` and `/mcp google disconnect <id>` mirror the rest of the burtson.ai/mcp page.

## 1.7.264

- **CLI: markdown tables with inline-code cells now align correctly.** The table parser runs BEFORE the markdown-to-ANSI pipeline (`consumeTablesInChunk` → `consumeMarkdownInChunk`), so a cell containing `` `"3"` `` reached `visibleLength()` as 5 raw characters. The downstream pass then replaced the backticks with ANSI color codes — actual visible width 3 — but the column padding was already locked in at 5. Real symptom captured 2026-05-23: a row with two inline-code cells over-padded ~2 chars each, drifting the right column divider into the wrong position. `visibleLength()` now strips `` `text` ``, `**bold**`, `*italic*`, and `_italic_` markup before measuring, matching what the renderer will actually emit.
- **Co-author trailer no longer leaks `<` / `>` escapes.** Some models JSON-escape angle brackets defensively when building shell-arg strings, so the `Co-authored-by: Bandit <bandit@burtson.ai>` trailer was landing in commit messages as `Co-authored-by: Bandit <bandit@burtson.ai>`. GitHub's trailer parser only resolves the avatar when the brackets are unescaped ASCII, so the masked form fails silently — committers see no Bandit icon on their PR view. Two-part fix: (1) the `run_command` tool now un-escapes `<` / `>` in any `git commit` invocation's args before exec, regardless of which arg carries the message (`-m <msg>` vs `-m=<msg>`); (2) the system-prompt directive now explicitly forbids the escape, calling out both `<` and `&lt;` HTML-entity forms.

## 1.7.263

- **Secret-leak protection across the agent runtime.** Tool output (file reads, command stdout, search results) routinely surfaces API keys, OAuth tokens, and private keys when the agent inspects dotfiles or environment variables. Without redaction, those tokens land in the model's context (where the model may echo them, embed them in a tool call, or hallucinate prose that quotes them verbatim), the user's terminal scrollback (visible to over-shoulder readers and any screen-sharing flow), and the on-disk session log (`~/.bandit/sessions/*.jsonl` persists raw secrets indefinitely). The new redactor in `@burtson-labs/agent-core` clamps this at the single canonical chokepoint — `formatToolResult` in the tool-use parser — so every tool result going to the model is masked, and the matching `tool_loop:tool_result` event payload (which feeds tool cards in the host UI) gets the same treatment. `@-mention` file inlining also runs through the redactor so dropping `@.env` or `@~/.aws/credentials` into the composer no longer ships every key in there to context. Detects high-confidence patterns: GitHub PATs (classic + fine-grained + OAuth + server/user), Slack `xoxb/xoxp/xoxa`, GitLab `glpat-`, AWS `AKIA/ASIA/AROA`, Anthropic `sk-ant-`, OpenAI `sk-`, Bandit `bai_`, Google API keys + OAuth refresh tokens, Stripe `sk_live_/sk_test_`, JWTs, PEM private key blocks (RSA/EC/OpenSSH/generic), and a generic `*_TOKEN/*_KEY/*_SECRET/*_PASSWORD=value` last-resort pattern that preserves the variable name and masks only the value. Each match becomes a typed placeholder like `<REDACTED:github-pat>` so the model can still reason about the surrounding text without seeing the value. Opt-out via `BANDIT_NO_SECRET_REDACTION=1` env var (per-shell, for debugging the redactor itself). 24 unit tests cover every pattern + the regex-state-isolation guarantee so consecutive calls produce identical output.

## 1.7.262

- **CLI: watchdog is now a first-class config setting + slash command.** Until now the only way to override the no-token watchdog was the `BANDIT_NO_TOKEN_WATCHDOG_MS` env var, which is per-shell and forgets itself the moment you open a new terminal. The new `watchdogMs` field in `~/.bandit/config.json` persists your preference across sessions. The `/watchdog` slash command manages it: `/watchdog status` shows the current value + source (env / config / auto-scale), `/watchdog off` persists `watchdogMs: 0` so the first-token timeout never fires, `/watchdog auto` clears the override and restores the v1.7.261 formula, and `/watchdog 120s` (also `5m`, `90000ms`, or raw `90000`) pins a specific window. Precedence: env var > config setting > auto-scale, so a per-shell `BANDIT_NO_TOKEN_WATCHDOG_MS` for diagnostic runs still wins without rewriting your config. Setting under 5 seconds is rejected — those values fire before any model could respond.

## 1.7.261

- **CLI: watchdog sized for real model prefill, not optimistic-cold-load.** Captured 2026-05-23 from the live Ollama pod logs: bandit-logic (Qwen 3.5 27B Q4_K_M on an RTX 5090) was completing `/api/chat` calls in 69-91s with zero chunks flowing for the first 60-80s — that's PREFILL, the time the model spends ingesting the prompt before yielding the first token. Old watchdog (75s floor + 1ms/char + 240s cap) sat directly in the prefill window for typical 25-80K-char Bandit turns and near-missed every time. New formula: 120s floor + 2ms/char + 300s cap, giving ~2x headroom over 27B Q4 prefill rates (~200-300 tok/s on the 5090). Real-world impact: a 30K-char turn now gets 120s instead of 75s; a 50K-char turn gets 120s instead of 75s; an 80K-char turn gets 160s instead of 80s. Peer-headroom (+25s per concurrent stream) is unchanged. `BANDIT_NO_TOKEN_WATCHDOG_MS=N` env override still wins for power users.
- **CLI: `[y/n]` shortcut no longer misfires on open questions.** "What would you like to do next?" / "Where would you like the file?" / "What do you want me to focus on?" all matched the existing yes/no patterns (the `would you like` / `want me to` verb phrase was there), but the leading wh-word makes them open questions, not binary ones. The detector now requires the tail of the response to NOT start with `what`/`which`/`where`/`when`/`how`/`why`/`who` before showing the `[y] yes · [n] no` hint. Captured 2026-05-23: the agent answered "Yes, I'm here and ready to go. … What would you like to do next?" and the y/n shortcut rendered underneath, falsely implying the response was a binary question awaiting confirmation.

## 1.7.260

- **CLI: parallel-tool permission prompts now queue cleanly.** When the model emitted 2+ tool calls in one iteration, `beforeToolExecute` fired concurrently for each — both pickers rendered their headers and registered keypress listeners, but stdin events only flowed to the last listener registered. Earlier pickers became ghost menus the user couldn't answer. The picker path now holds a turn-scoped mutex; concurrent calls chain onto it so only one picker is on screen at a time and the others wait their turn. After acquiring the lock each waiter also re-checks the policy — if a prior picker granted `allow session` (tool-broad since v1.7.256), the queued ones auto-pass without prompting again. Symptom captured 2026-05-23: two `run_command` permission cards stacked on screen, only the bottom one was interactive.

## 1.7.259

- **CLI: Esc now actually kills first-token hangs.** Before today, pressing Esc while the model was stuck waiting for its first token (cold cloud Ollama load, gateway blip, dead endpoint) did nothing visible — the abort signal only got checked between chunks inside `streamAndAggregate`, so a call with zero chunks flowing was uncancellable until the watchdog timed out (75-240s depending on prompt size). The chat closure now races `iter.next()` against the active turn's `AbortController` directly, so Esc unblocks the call within a single event-loop tick. Aborts render as a yellow `↷ cancelled — agent stopped (cleared N queued messages)` line, the queue clears, and the dead-server circuit breaker resets — distinct from a real watchdog failure. Tagged errors (`code: 'USER_ABORT'`) keep the breaker honest: user-initiated cancels don't accumulate as server failures.

## 1.7.258

- **CLI: spinner now actually pauses while you're typing a follow-up.** The `pauseFor()` mechanism existed but was half-wired — `render()` never checked the pause window, so the 80ms repaint timer kept firing through the pause and wiped any character readline had echoed to the screen. Symptom: you'd start typing a follow-up mid-turn, see the first char land, and then watch every subsequent keystroke vanish into the spinner. Now the render loop honors `pauseUntil`: while in the window it skips the repaint entirely so readline's prompt + buffer stay visible, and only resumes the animation once the 1.5s typing-idle window elapses. Every keystroke extends the window, so a steady stream of typing keeps the prompt continuously readable. The queue counter ("queued (N) — sends after current turn") works as before; this fix only restores the visible-cursor / visible-input experience that was supposed to accompany it.

## 1.7.257

- **CLI: tables with paragraph-length cells fall back to a definition-list rendering.** The original renderer computed column widths from the widest cell with no upper bound — so a 200-char cell produced a row that vastly exceeded the terminal columns, the terminal wrapped mid-cell, and the table read worse than the raw markdown. When the computed table width would exceed `process.stdout.columns`, each body row now renders as labeled fields (`Issue: …` / `What needs to happen: …`) separated by a blank line. Reads cleanly at any width with no fake alignment. The box-drawing renderer is unchanged for tables that actually fit.
- **CLI: iteration cap extends when the model is making clear progress.** The 20-iteration hard ceiling was too strict for turns doing real mechanical work (the captured 2026-05-22 linter-fix run had 17 errors to patch, ran out of iterations with 5 still outstanding, even though every iteration was succeeding and no loop-detection nudges had fired). The cap is now soft: at the limit, the loop checks whether the last 5 iterations all produced tool calls AND no loop-detection nudges have fired this turn (todo-churn, apply_edit-batch, prose-loop, fake-tool-result, parse-retry). When all healthy, the cap grows by 10 and the loop continues with a one-shot "budget extended, tighten up" nudge to the model. Up to 2 extensions per turn — past that, the wrap-up always fires. The extension surfaces inline as a dim "⚡ iteration cap extended (20 → 30, 1/2 extensions) — model is making progress, letting it continue" line so users see why the turn kept going.

## 1.7.256

- **CLI: "allow session" is finally tool-broad, not path-narrow.** Captured 2026-05-22 from a real session where the agent was patching 17 implicit-any errors across 6 files; user hit "allow session" on the first `apply_edit`, then re-prompted on every subsequent file because the session grant had keyed on `apply_edit:path-A` and the next call was `apply_edit:path-B`. The intent was always "stop asking me about this kind of call this session," and now it is — "allow session" stores just the tool name. "Always (save)" still persists `tool:path` to disk for the narrow case.
- **Goal-anchor block ignores continuation prompts.** When the most recent user message is a bare "keep going" / "continue" / "good lets keep going" / "yes" / similar, the anchor block previously recalled it verbatim ("the user wants you to keep going"), which gave the model zero steering at iteration 20 of a long turn. The loop now detects continuation-only prompts and walks back through history to anchor on the most recent substantive user goal instead.
- **Iteration-cap wrap-up demands an honest build state.** The wrap-up template now requires a "Build state" section that either (a) cites a verified-clean run from this turn (with the command + exit code 0 quoted), or (b) explicitly says "I did not run the build / typecheck this turn — caller should verify." Items can no longer be claimed as Done if the build is failing — they get downgraded to Partway with the remaining errors named. Closes the failure mode where a turn hit the iteration cap mid-linter-fix and the model wrote "Shipped" with seven bullets while `tsc --noEmit` still had five errors outstanding.
- **Nudge toward batched fixes after 4 consecutive apply_edit-only iterations.** Same captured trace was burning the entire iteration budget patching one type-annotation per call. The new detector watches for 4+ consecutive iterations where every tool slot was `apply_edit`; it then injects a one-shot nudge pointing the model at three faster tactics in order of preference: `apply_patch` with multiple hunks, a broader-context `apply_edit` covering several adjacent fixes, or — for 5+ fixes in one file — re-read once and `write_file` the corrected version. The nudge fires at most once per turn; mixed iterations (read + edit, run + edit) reset the counter so normal investigative work doesn't trip it.
- **`apply_patch` lets you patch a file you haven't read yet, as long as the hunk context matches.** The upfront "you have not read this file" rejection is gone for `apply_patch`. The hunk context lines (3+ surrounding lines + `@@` line numbers) are themselves self-validating — if your memory of the file is stale, `applyParsedPatch` catches it at match time with a clearer error. When that match fails AND the file genuinely hasn't been read in conversation, the failure message includes the "did you call read_file first?" hint. Multi-file patches where some files were already in context no longer have to be split. `apply_edit` keeps the read-check (its `find` strings are short enough to coincidentally match unintended content, so the guard still has real value there).

## 1.7.255

- **Bandit co-author trailer on commits.** When you have Bandit make a commit on your behalf, it now appends `Co-authored-by: Bandit <bandit@burtson.ai>` to the commit message by default. GitHub resolves that email to its owning user account and renders the Bandit ninja avatar on the commit, the PR contributors list, and the blame view — so you can see at a glance which lines Bandit helped shape across your repos. The directive lives in the shared system prompt, so it applies in the VS Code / Cursor extension and the terminal CLI from the same source of truth. Opt-out in three ways: `/coauthor off` in the CLI (persists to `~/.bandit/config.json`), the `banditStealth.coauthor` setting in VS Code, or `BANDIT_NO_COAUTHOR=1` in your shell / editor process environment. The slash command also has `/coauthor status` if you want to check the current state and `/coauthor on` to re-enable. Bonus: the trailer is harmless even before the `bandit-stealth` GitHub user account exists — once the account is created with the matching email, GitHub backfills the avatar across every historical commit retroactively.

## 1.7.254

- **CLI: dead-server circuit breaker on the queue worker.** A real 2026-05-22 trace captured the REPL grinding for over an hour through 7+ queued messages, each dying at the same 93-second watchdog because the upstream model endpoint was unreachable. The watchdog kept doing its job — kill the call, surface the error, advance to the next — but with the model server actually down, that just meant draining the entire queue into the same wall. Now watchdog errors are tagged with `code: 'WATCHDOG'` and the queue worker tracks consecutive tagged failures. After two in a row the worker drops the remaining queued messages, surfaces a yellow ⚡ "model server has failed N times in a row — dropped K queued messages" notice, and asks the user to act. The queued lines are typed commands, not load-bearing state, so clearing is the right move once the server is dead. Counter resets on any successful turn or on a non-watchdog error class (parse error, tool error, etc.), so a single cold-load fluke doesn't trip the breaker.

## 1.7.253

- **Gmail connector wizard.** Both the CLI (`/mcp add gmail <path-to-credentials.json>`) and the extension's Connections tab now ship a one-shot Gmail setup. Paste the OAuth credentials JSON you downloaded from Google Cloud Console, and Bandit copies it into the canonical `~/.gmail-mcp/gcp-oauth.keys.json` location, writes the server config, pre-approves its trust fingerprint, and starts the Gmail MCP server on-mention. First call opens a browser tab for Google's consent screen; after that the refresh token caches and the server runs unattended. Closes the Gmail gap in the Phase 3 connector list (GitHub / Slack / GitLab were already done).

## 1.7.252

- **CLI: deny-with-follow-up is now a first-class menu option.** The Tab-on-deny shortcut already existed but was undiscoverable — the hint advertising it only rendered when deny was highlighted, and the spinner often covered it. There's now an explicit 5th item, `deny + note`, that opens the follow-up prompt directly when picked. Type the note, hit Enter, and it rides back to the model as actionable guidance ("User denied X and asked you to revise: …"). The Tab-on-deny shortcut still works for muscle memory. Hint line rewritten to advertise both paths regardless of which option is highlighted.

## 1.7.251

- **CLI: watchdog now accounts for concurrent peers + cold-load reality.** Even with v1.7.250's prompt-size auto-scale, a 22 KB subagent call could still die in 45s when the cloud gateway was cold-loading or queueing concurrent streams. Three refinements: (1) floor raised from 45s to 75s — cloud Ollama legitimately takes 50-70s on a cold model load; (2) +25s per concurrent in-flight stream, since peer queueing compounds first-token latency; (3) error message rewritten — leads with "the model server didn't respond, retrying usually works" and explains the env override; the diagnostic stack now hides behind `BANDIT_VERBOSE=1`. Pre-flight info line tightened: only fires for genuinely heavy contexts or 2+ concurrent peers.

## 1.7.250

- **CLI: no-token watchdog now auto-scales with prompt size.** The 45s default was killing legitimate first-token latency on heavy contexts (a 91 KB multi-subagent synthesis observed 2026-05-22 hit the watchdog with zero chunks before recovering). New formula: 1ms per prompt char, floor 45s, cap 240s. A 91 KB prompt now gets ~91s; a 200 KB prompt gets the 200s ceiling. `BANDIT_NO_TOKEN_WATCHDOG_MS` env var still wins when set. Pre-flight warning rewritten to a calmer info line that just announces the auto-scaled value.

## 1.7.249

- **Tool-call cards now survive a VS Code reload.** The full input/output snapshot for each tool call is written to `.bandit/tool-details/<runId>.json` at capture time, and the click handler falls back to disk when the in-memory cache misses. On-disk store is bounded at 5000 entries with FIFO eviction. Cards from any prior session in the workspace are now clickable; the "expired" toast only fires for genuinely-deleted-from-disk cards (very old or evicted).
- **CLI: large-prompt pre-flight warning.** When a chat call's prompt exceeds ~80 KB (typical when multiple subagent synopses pile up in context), the CLI prints a one-time hint with the exact commands to extend or disable the no-token watchdog. Pre-fix: a 91 KB context hit the 45s watchdog before first token, dropped the user with no clear path forward.
- **Bandit now actually uses subagents for deep audits.** Added a `WORKING_STYLE` rule explicitly directing the agent to dispatch 3-6 parallel `task` subagents when the user asks for a "deep evaluation" / "audit" / "review the architecture." Pre-fix on Gemma 4 / bandit-core-1: a "deep self-evaluation" prompt produced six bare `ls` calls and a synthesized response with no real investigation. The new prompt rule calls out the exact verbs that should trigger fan-out.

## 1.7.248

- **CLI: agent auto-resumes when background subagents finish.** Previously the CLI sat idle after spawning background tasks — the user had to type something (literally "you there?" in one captured transcript) to wake the agent and get the synopses processed. Now when the LAST outstanding background task settles AND no turn is active AND no user input is queued, the CLI auto-pushes a continuation prompt so the drained synopses flow into the next turn automatically.
- **CLI: permission prompts no longer look like work is already happening.** The "running <tool>…" spinner kept ticking while the gate waited for user approval, making it impossible to tell whether to do something. The spinner now pauses when a permission prompt opens, and the prompt header gets an explicit yellow ⚡ ACTION NEEDED prefix so it can't be missed when subagent tool calls are streaming alongside.

## 1.7.247

- **Subagent reports are now treated as the answer, not raw text the model can ignore.** Caught on 2026-05-22: bandit-core-1 dispatched a subagent to audit its own capabilities, the subagent returned 2.2 KB of concrete findings (Underutilized Git tools, missing LSP integration, semantic-search gap, real technical debt in `resolveRepoPath`) — but the parent's response cloned its iter-0 hypothesis verbatim, in present tense ("while it digs into…"), as if the subagent were still running. Findings discarded. The `task` tool now wraps the subagent's synopsis with a structural directive header (`=== SUBAGENT REPORT — this is the answer to your delegation ===`) plus explicit "don't restate, don't speak in present tense, do cite specific findings" rules. Background-task path gets the same wrap when its result auto-injects on the next turn. Pinned by a contract test so the header can't be silently stripped.

## 1.7.246

- **Three chat-panel UX fixes from a real session report.**
  - **Thinking ticker now stays alive while a subagent is running.** Previously the parent thread went silent for 30–180 seconds after firing a `task` call — the spinner stopped on `tool_loop:tool_execute` like it does for any other tool, but `task` is the only tool whose await takes minutes. Now the ticker restarts after a `task` dispatch and shows the cycling phrases ("doing the thing", "loading the brain cells", etc.) until the parent's next iteration starts streaming.
  - **`BANDIT.md` (and any workspace-relative link) opens in the IDE, not the system browser.** Markdown anchors with a non-scheme href now get tagged `data-workspace-link` during render and a delegated click handler routes them through the extension's `openContextFile` bridge to open in a VS Code tab. URLs with a real scheme (`http`, `mailto`, etc.) are unaffected.
  - **Tool-call detail cache bumped from 200 to 1000 entries.** The "tool-call detail has expired from session cache" toast was firing too eagerly — a long agent session would push first-turn cards out of the cap before the conversation finished. 1000 holds a multi-turn investigation worth of history (~64 MB ceiling). Cross-session persistence (so cards survive a VS Code reload) needs stable runIds and is queued as a separate refactor.

## 1.7.245

- **Closed the prose escape hatch after a fake-tool-result detection.** v1.7.242's detector blocked the fake ` ```bandit-tl` cards Gemma 4 was emitting, but the model adapted: after getting nudged, it would respond in pure prose claiming "I have successfully eliminated all critical errors" / "the project is now in a healthy state" with zero real tool calls. The false-completion pattern set didn't cover those verbs (eliminated / resolved / cleaned / verified). Added eight patterns for the new shapes plus a regression-matrix test, and tightened the bandit-tl detector's corrective nudge to explicitly forbid "I did the work" prose — it now gives only two options: emit a real `<tool_call>` or honestly say "I have not done [action] yet." Observed cleanly on a 2026-05-12 turn where the model emitted five fake apply_patch cards, got blocked, then wrote a multi-step "Verified via Linter" report with no edits behind it.

## 1.7.244

- **Task-queue safety fix — `cancelPending` no longer rejects the running task, `prepend` no longer drops on the floor.** Two latent bugs in `createTaskQueue`, both stemming from the same root: the running task lived inside the queue with the runner holding `queue[0]`. (1) `cancelPending` rejected the running task's caller-facing promise even though its work still wrote side effects — caller saw "Task cancelled" while the file was already written. (2) `prepend` during an in-flight task raced with the runner's `queue.shift()` — the prepend got `unshift`'d to the head, then the shift removed it instead of the running task, leaving the prepended caller's promise to hang forever. Fix: track the running task in a separate slot; `cancelPending` only touches queued work, `prepend` is now safe to call mid-run. `getSize()` semantics tightened to "queued count, excluding running" — what callers were already assuming.

## 1.7.242

- **The agent can no longer fake having done work.** Caught on Gemma 4 / `bandit-core-1`: the model had learned the shape of the host-emitted ` ```bandit-tl` tool-log fences from conversation history and was emitting them in its own prose to pretend it had run tools — full fake "apply_patch · status: done" cards with no actual edit. The chat rendered them as real tool logs; user thought the change had landed; nothing was written. The loop's existing `<tool_result>` hallucination detector didn't match this shape. Added a second arm that catches ` ```bandit-tl` / `bandit-run` / `bandit-subagent` fences when no real `<tool_call>` is present in the same response, scrubs them, and nudges the model with a corrective message. Plus an explicit "never emit these fences" rule in the system prompt. Pinned by four new detector tests.

## 1.7.240

- **Expanded git toolset — branches, stash, pull, push.** Bandit previously had only `git_status` / `git_diff` / `git_log` / `git_commit` — anything else required a raw `run_command` shell-out that bypassed parsed output and per-tool gating. Five new tools land in this release: `git_branch` (list, or create + optionally check out, with optional `from` ref), `git_checkout` (switch to an existing branch — uses `git switch` under the hood, the safer modern form), `git_stash` (push / pop / list — drop intentionally excluded as a destructive op), `git_pull` (`--ff-only --no-rebase` by default so no surprise merge commits), and `git_push` (with `set_upstream` and `tags` flags; **never** force-pushes — force is a `run_command` path with explicit user consent only). 23 new contract tests pin the safety invariants, including a negative test that asserts `--force` / `-f` / `--force-with-lease` are never passed to `git push` from this tool.

## 1.7.238

- **New `test_run` tool — Bandit can verify its own work.** After editing code, the agent calls `test_run` and gets a tight parsed summary: framework + cwd + `N passed, M failed` + the first few failing test names. Auto-detects vitest, jest, pytest, go test, cargo test, dotnet test, and falls back to your `package.json` `test` script. Optional `pattern` to scope to specific tests when iterating on a fix, optional `cwd` for monorepo packages. Replaces the previous "guess the test command, shell out, fish through 5000 lines of output" round-trip — and crucially keeps the tool-result size bounded so big suites don't flood the context.

## 1.7.237

- **Bandit Core models now actually use tools.** The model-capabilities table flagged `bandit-core-1` and the local `bandit-core:12b` / `:27b` / `:31b` variants as not supporting tool calling, which gated the loop's native-tools path off — so the model got only the system prompt's XML instructions, which Gemma 3 doesn't reliably emit (it's a Qwen-flavored convention). Result was pure prose responses with zero tool calls on a self-eval. Flag flipped to true for those four; modern Ollama serves Gemma 3 ≥12B with a tool-calling chat template and the gateway path already forwards `tools` upstream. `bandit-core:4b` stays off — small Gemmas remain unreliable on tool calls.

## 1.7.236

- **Composer button switches from stop to send when there's text.** When the agent is running and you start typing a follow-up, the button now shows the send glyph and clicking it queues the message — same thing Enter already did, just visible. Empty composer keeps the stop affordance.
- **No more false "ALREADY RUN" tags on subagent dispatches.** The repeat detector compares tool name + primary display, but `task`'s primary slot was empty (the formatter only checked `path` / `pattern` / `cmd` / `url` / `query`, never `goal`). So every back-to-back `task` call after the first looked identical and got stamped as a repeat. Goals are now first-class in the timeline row, truncated at 80 chars to keep things tidy.
- **Subagent synopsis stays where you left it.** Long synopses live in a `max-height` scroll region inside the card; previously every stream chunk's markdown re-render mounted a fresh `<pre>` and snapped you back to the top mid-read. Scroll position is now persisted across re-renders the same way the open/closed state already was.

## 1.7.235

- **Background subagent panel now shows real iteration counts.** Previously every entry read "0 iter" forever — even after a six-minute multi-fan-out run. The progress emitter was listening for an event name (`iteration:start`) the agent loop has never emitted; the canonical per-iteration marker is `tool_loop:llm_start`. Wired correctly, plus a regression test that pins the event name so this can't sneak back.
- **Subagent narrative line renders cleanly.** v1.7.233's `◉ Investigating: ...` line was wrapped in markdown italic underscores, but markdown-it's flanking rules refuse to open italic when an underscore is followed by a non-word glyph (`◉`) — so the `_` characters rendered literally at the start and end of the line. Dropped the italic wrap; the glyph alone is enough visual signal and the line now reads as plain prose.

## 1.7.234

- **Identity prompt now matches what Bandit can actually do.** Previous wording promised "debug, refactor, in any language." There's no debugger integration, no symbol-aware refactor primitive, and the workspace indexer only scans JS/TS. Pitch is now read / write / edit / search / shell / git basics — true and shorter.
- **`apply_patch` deletes are now real deletes.** Previously a `Delete File:` patch wrote an empty string and left a 0-byte file ghost on disk. The runtime now has a `deleteFile` primitive on the host context (extension and CLI), wired to `fs.unlink` with a workspace-containment guard. `apply_patch` calls it; hosts that don't supply the primitive (older builds) fall back to the old blank-and-tell-the-model behaviour with a clear "run rm via run_command" follow-up message so it can't silently drop work on the floor.

## 1.7.233

- **Subagent cards stay open while you read them, and the agent tells you when it's dispatching one.** Two related fixes to chat-panel UX during multi-task fan-out: (1) when you expand a subagent card mid-run, it no longer auto-collapses on the next stream chunk — open state is now captured on click (synchronously) instead of on the browser's async toggle event, so re-renders from incoming chunks can't beat the user's intent to the persistence map. (2) When the parent agent dispatches a subagent, the chat now shows an `◉ Investigating: <goal>` line immediately, instead of going silent for the 2–3 minutes the subagent runs. Stacks one line per task call so multi-fan-out dispatches read as a list.

## 1.7.232

- **Auto-context, but cheap.** When `banditStealth.autoContextEnabled` is on, Bandit now drops a tiny block at the top of the system prompt — the file you have open in the editor and your `git status` list, names only. No file *contents*, no embedding round-trips, no Qdrant or `nomic-embed-text` calls. The agent uses its own `read_file` / `grep` / `list_dir` tools to actually look at things if it cares. The previous pipeline added 500 ms–2 s of latency per turn and put up to 12.8 KB of full-file content in every system prompt; the slim version is bounded under 1 KB and runs as fast as `git status`. Default stays off in this release for soak; the heavy code path will be removed in a follow-up.

## 1.7.231

- **Background subagent concurrency cap (default 3).** Without one, the model could fan out unboundedly — seven concurrent background tasks all hitting local Ollama at once stalled the chat card on `0 iter / 0 tools` because the host's token budget was starving every spawn. The fourth (and beyond) `task(run_in_background)` call now returns a calm flow-control message telling the model to wait, call `check_task` on a running id, or re-issue the task inline. Foreground (synchronous) subagents are unaffected — they're already serial.

## 1.7.215

- **Auto-context setting now actually controls auto-context.** `banditStealth.autoContextEnabled` (default off) was supposed to gate the workspace-context block injected into every system prompt — but the gate was wired around the file-attachment path only, while embeddings-ranked file chunks kept flowing into the system prompt regardless. Result on a typical agent turn was a 111 KB system prompt and 30+ second LLM round trips. With the setting back to off-by-default and actually honored, system prompts shrink to a few KB and turn latency drops to typical cached-prompt range. Subagents that inherit the parent's prompt benefit by the same factor — first-token latency on background tasks is now seconds, not half a minute.

## 1.7.213

- **Subagents now call tools reliably on bandit-logic / Qwen.** Spawned subagents inherit the parent's native-tools mode, message-token budget, and output-token budget, and the loop's subagent-aware recovery path now actually fires when a subagent stalls on iter 0. Self-eval runs that previously stalled with `0 iter / 0 tools` across every spawned subagent now complete with real tool calls.

## 1.7.211

- **Hotfix for v1.7.209 regression — upstream 500s on subagent runs.** The redesigned system prompt put the `<tool_call>` format example on its own line surrounded by whitespace; Ollama's qwen parser then matched it as a real tool call, tried to xml.Unmarshal the JSON inside, hit EOF, and the upstream returned 500. The original prompt sidestepped this by inlining the example after a colon on a single line. v1.7.211 restores the inline form and adds a comment in the source telling future-me not to reformat it. The "never write the literal markup outside an actual invocation" warning is back too, since I removed it in the redesign.

## 1.7.210

- **New `web_search` tool — agent can now research independently.** Backed by Tavily (purpose-built for LLM agents, free tier at https://tavily.com). The agent calls it for natural-language queries ("how to configure typescript paths", "deno KV API") and gets back a list of ranked snippets with title, URL, and content excerpt. Pair with `web_fetch` when you want the full page. Configure via Settings → Bandit → Web Search → Tavily API Key, or set the `TAVILY_API_KEY` environment variable. When unconfigured, the tool returns a clear "not configured" error so the agent falls back to `web_fetch` instead of guessing. Closes the biggest gap bandit identified in its own self-evaluation: "I can't independently research anything."

## 1.7.209

- **System prompt redesigned: layered, not patched.** Bandit's own self-evaluation called the previous prompt a "scar tissue archive" — 214 lines of bullets, each traceable to a specific model failure on a specific date. Most of those rules duplicated work the tool-use loop already does (false-completion patterns, narrate-no-action detector, repeated-todo breaker, code-fence-as-final-answer, prose-loop). Prose can't make a model behave; detectors can. The redesign cuts to ~30 core lines plus a small-model quirks section (Ollama tier ≤ medium only) and a skills-authoring section (only when the user prompt mentions skills). Behavior surface is unchanged — the loop's detectors still catch what the bullets used to warn about. Side effect: extension and eval harness now share the same prompt builder, so eval results actually reflect what ships.

## 1.7.208

- **Subagents now inherit the parent's system prompt instead of rolling their own.** The previous SUBAGENT_PROMPT forbade `<tool_call>` markup in prose but never showed the format example anywhere — confirmed via 2026-05-08 diagnostic traces where every subagent response emitted `hasToolCallMarkup: false` across dozens of retries. The model would close its reasoning fence and stop, never knowing what a real tool call looks like. Subagents now receive the parent's full system prompt verbatim plus a thin scope wrapper (goal + rules), eliminating the dual-prompt drift class of bug.

## 1.7.194

- **Subagents stop dying in a `think:false` retry loop.** v1.7.188's stall-recovery hard-disabled thinking on the retry, but bandit-logic routes tool calls through its reasoning channel — so disabling thinking ALSO disables tool calls, and the subagent could only emit prose. Self-eval traces showed 6+ consecutive retries producing reasoning-only responses with no tool call ever escaping. Now the retry keeps the model's natural think setting and instead gives it a concrete `<tool_call>` envelope to copy verbatim. Subagents that stall on iter 0 now actually recover instead of compounding the stall.

## 1.7.189

- **TypeScript edits get an automatic post-edit type check.** After `apply_edit` or `write_file` succeeds on a `.ts/.tsx/.cts/.mts` file, the loop runs `tsc --noEmit -p <tsconfig> --incremental` against the project and reports any errors this edit introduced. Pre-existing project errors are ignored — same invariant as the file-level validator (only the delta blocks). First edit per project per session pays for the baseline; subsequent edits use the incremental tsbuildinfo cache so the round-trip stays in the 2-5s range. Skips silently when the project has no `tsconfig.json` or no `typescript` in `node_modules`. Disable per-session with `BANDIT_DISABLE_POST_EDIT_CHECKS=1`.

## 1.7.188

- **Subagents that stall in reasoning now retry with thinking off.** The 0-iteration subagent failures were bandit-logic emitting a `bandit-reasoning` fence and nothing else — pure thinking, no tool call. Text nudges didn't break the loop because the model just thought again. On the retry, the loop now forces `think: false`, which makes the model emit direct output (which reliably includes the tool call). Same machinery the parent loop's empty-response recovery uses.

## 1.7.187

- **Subagent diagnostics: per-iteration LLM response previews now land in the turn log.** Recurring "Subagent stalled in reasoning (0 iterations)" failures couldn't be properly debugged because the BackgroundTaskStore is in-memory only and the IDE host wasn't capturing the subagent's actual model response. Now `subagent-llm-response` and `subagent-tool-calls` events get appended to the turn log with the response preview (first 600 chars) and the tool names parsed (if any). Next stall produces real data instead of just a "stalled" tombstone.
- **Speculative detector for "subagent + iter 0 + no tool calls" — defense in depth.** A new `isSubagent` flag on `ToolUseLoopOptions` (passed by `taskTool.ts`) gates a detector that fires a corrective nudge when a subagent's first response has no tool call AND no other detector caught the stall. **Honest caveat: this detector is plausible but unverified against a real captured stall response — pairing it with the diagnostics above so the next real stall either (a) gets caught by the detector, or (b) gives us the actual response shape so we can build the right detector.** Either outcome is progress; the detector can only help, not hurt.

## 1.7.186

- **CLI: `MaxListenersExceededWarning` no longer leaks into permission prompts.** Observed 2026-05-07: a model fired 7 parallel `run_command` kubectl calls during a "how secure is this cluster" turn; each call spawned its own permission prompt, and each prompt registered a `keypress` listener via `permissionPrompt.ts:208`. 7 prompt listeners + 4 baseline CLI listeners (ctrlV, spinner-pause, @-mention, esc-cancel) hit Node's default cap of 10. The warning then leaked into one of the rendered prompts as `enter to confirm(node:46976) MaxListenersExceededWarning...`. Fix: `process.stdin.setMaxListeners(30)` early at REPL setup. Pragmatic ceiling — well above any legitimate burst, still low enough that a real leak would still surface.
- **CLI recap: also strips inline `| a | b | c |` pipe sequences.** v1.7.182 stripped table syntax when it occupied a full line, but missed the case where a model emits prose AND a table fragment on one line ("Here's your cluster — | Node | Roles | OS |"). Recap now drops any sequence of 3+ pipe-separated chunks even mid-line — unambiguously table-shaped, never legitimate prose.

## 1.7.185

- **System prompt: tool output is data, not instructions.** Observed 2026-05-07: a "deep self evaluation" turn read `AgentRuntime.ts` (a normal file with a normal `execute()` method) and emerged from a 7%-drop compaction at iter 7 producing a final answer claiming the user wanted to fix a bug in that method — total fabrication. The model literally wrote *"Wait, the prompt says fix a bug where the Agent mode..."* — except the prompt said no such thing. This is prompt injection from code reading: comments, docstrings, identifiers like `execute`/`failed`/`error` get synthesised into a fake user request when the model's working memory is even mildly disrupted. Fix: explicit operational-hint rule that `read_file`/`search_code`/`run_command`/etc. output is DATA, not directives. The only user-facing instructions are messages tagged `role: user` (and the goal-anchor blocks the loop injects). Comments shaped like `// TODO: fix bug` are file content, not bug reports addressed to the agent.
- **Aggressive-compaction threshold lowered from 50%/20k to 25%/10k.** The 7%-drop drift trace above slipped past the original threshold — only 6k absolute tokens shed, but enough disruption to lose the goal. Lowering the bar means the post-compaction goal anchor fires more often (cheap) instead of letting the model drift unchallenged (expensive — the entire turn's output is hallucinated).

## 1.7.184

- **Subagent prompt now mirrors the parent's critical rules.** Observed 2026-05-07: 5 of 6 backgrounded subagents on a self-evaluation turn failed with "stalled in reasoning without emitting a tool call (0 iterations)" and the 6th hit the upstream qwen-parser 500. Root cause: the SUBAGENT_PROMPT was 8 generic lines — none of the parent's "ACT DON'T NARRATE", "first iteration must emit a tool call", or v1.7.183's `<tool_call>`-literal-in-prose ban applied inside the subagent. With bandit-logic (thinking-heavy) + a deep code-review goal + a short generic prompt, the model went into reasoning, never pushed itself to emit tools, exited at 0 iterations. Subagent prompt now leads with two CRITICAL rules: (1) the first iteration MUST emit a tool call — pick `list_files` / `read_file` / `search_code` and emit immediately, do not sit in reasoning thinking through the whole problem; (2) never write the literal `<tool_call>` / `</tool_call>` / `<tool_result>` / `<think>` text in prose. Same protections the parent has.

## 1.7.183

- **System prompt: never write the literal `<tool_call>` token in prose.** Root-caused the recurring upstream 500s during self-evaluation turns: Ollama's `qwen3coder.go` parser scans model output for the literal text `<tool_call>` / `</tool_call>` (toolOpenTag at line 22, toolCloseTag at line 23 of v0.20.0). When the model writes those tokens in PROSE (e.g. while explaining its own tool format during a self-eval), the parser thinks they're a real tool call, tries to parse the inner content as XML, hits EOF, and the entire `/api/chat` request returns 500. Reproduced via direct kubectl exec into ollama-k8s — simple tool requests succeed, prose containing `<tool_call>` triggers EOF. Fix: explicit prompt rule banning the literal markup outside structural use. Same rule covers `<tool_result>`, `<think>`, and other protocol angle-bracket tokens.

## 1.7.182

- **CLI: y/n picker no longer fires on multi-choice questions.** "Want me to dig into anything specific — resource usage, pods, etc.?" matches the y/n trigger phrases AND ends with `?`, but it's a multi-option question, not a yes/no. The hint now skips when the tail contains `etc.`, an em-dash followed by 2+ comma-separated items, or 2+ commas (typical of a list). Single-comma "Want me to fix that, [name]?" still fires as y/n.
- **CLI: recap line no longer leaks raw markdown table syntax.** Observed 2026-05-06 on a "get my k8s nodes" turn — the recap printed `Here's your cluster — **15 nodes**, all **Ready**: | Node | Roles | OS | Version | Age | |---|---|--` because the first-sentence extractor walked past `:` straight into the markdown table source. Recap now drops table rows + separator lines, strips bold/italic/inline-code markers, and removes heading/list markers before extracting the first sentence.
- **Investigated upstream gateway 500s.** Ollama logs show recurrent `qwen tool call parsing failed error=EOF` from `qwen3coder.go:64` and `qwen35.go:96` — same family as v1.7.168's CLI native-tools fix but on the upstream side. Tracking separately; not a framework code fix.

## 1.7.181

- **`introducedNewErrors` no longer false-positives on shifted error positions.** The pre-edit / post-edit validation diff was comparing line sets verbatim — so a JSON parse error reported as `"at position 51"` before vs `"at position 57"` after a rename of an unrelated field registered as a NEW error and the edit got gated. The result was: an already-broken file became un-editable until the user manually fixed the original error first. Fix: the diff now strips position-bearing tokens (`at position N`, `line N column N`, `:N:N`, `character N`, `offset N`) before comparing, so the same underlying error round-trips even when its character offset moved. New test suite locks in both directions: a NEW error gets blocked, an edit to a pre-broken file lands.
- **Verifies the language-adapter pipeline is actually wired in both hosts.** Tests didn't previously exist for `validate(...)` → `introducedNewErrors(...)` end-to-end, so we couldn't tell from a self-evaluation that the system was functional. Now it's measurable.

## 1.7.180

- **Subagent synopsis no longer renders as the model's reasoning monologue.** Observed 2026-05-06: when a subagent stalled in reasoning without ever emitting a tool call (0 iterations), the synopsis card showed `\`\`\`bandit-reasoning\nI need to actually emit tool calls. Let me start by reading the package.json…\`\`\`` as the synopsis text — looked like the subagent had thoughts but nothing else. The bug: `taskTool.ts` returned `result.finalResponse.trim()` as the synopsis without stripping reasoning fences. Fix: a new `sanitizeSubagentSynopsis` helper strips both `\`\`\`bandit-reasoning\` and `<think>` blocks before treating the text as a synopsis. If nothing useful remains AND iterations were 0, the parent now sees a clear `Subagent stalled in reasoning without emitting a tool call or final answer (0 iterations)` error instead of a confusing reasoning-fence stub. Both backgrounded and synchronous task paths covered.

## 1.7.179

- **Wrap-up template adapts to the shape of the goal.** The Shipped/Partway/Blocked structure was the only template at limit-hit time, which forced "Shipped: nothing landed" as the obligatory opener for any analysis-shaped turn — useless framing for the deep-self-evaluation request that surfaced this. Now the loop detects whether the goal asks for an edit ("fix the bug in foo.ts", "refactor X") or an analysis ("evaluate the agent", "what is keeping this from being better", "how does compaction work") and picks the matching three-section template: **Findings / Evidence / What you didn't get to** for analysis turns, **Shipped / Partway / Blocked** for edit turns. Edits actually firing this turn (`editToolsInvoked > 0`) overrides the prompt classification — if real changes landed they need accounting regardless of phrasing. Locked in by `wrapUpTemplatePicker.test.ts`: analysis prompt → Findings; edit prompt → Shipped; both leads with the original goal block from v1.7.178.

## 1.7.178

- **Limit-hit wrap-up messages now lead with the original user goal.** Observed 2026-05-06: a self-evaluation turn hit the 60-tool cap, got the wrap-up nudge, and the model wrote a Shipped/Partway/Blocked summary about the wrong project entirely (Helm chart + Next.js app from compacted-away context). It explicitly told the user "Without knowing the exact original prompt." Both limit messages (iteration cap + total-tool cap) now prefix the wrap-up structure with `## ORIGINAL USER GOAL — answer THIS, not whatever feels salient in recent reads: "..."`. The anchor was already in the conversation but it was deep history; the wrap-up message is the LAST thing the model sees, so the goal belongs there too.

## 1.7.177

- **Compaction is now greedy and keeps more recent tool results in full.** Two tightly-coupled fixes for the over-collapse pattern surfaced in the 2026-05-06 23:34Z trace, where the model still drifted off-topic ("user wants to fix a todo bug") after my v1.7.176 anchor — because the anchor was correct but the surrounding context was 90% one-line placeholders. (1) The compaction algorithm previously summarized every tool result except the last 2 in one pass, regardless of whether fewer summarizations would already fit budget. Now it walks oldest-first and stops the moment it drops under budget — so a single huge read getting collapsed is enough to clear, and the next-newest reads stay intact. (2) `keepRecent` bumped from 2 to 4. The trace had four tail `check_task` polls returning 78 chars each — under the old keepRecent=2 they were the only things kept in full, and every meaningful read got summarized. Greedy + keep-4 means real working material survives. New test suite `compactMessagesGreedy.test.ts` locks in: only-as-many-as-needed summarization, last-4-preserved invariant, and the no-over-collapse-with-tiny-tail regression.

## 1.7.176

- **Force a goal re-anchor right after aggressive compaction.** The 2026-05-06 trace went 43k → 4.5k tokens at iteration 12 (89% drop) — the file content the model was reasoning over was replaced by one-line placeholders, and on iteration 13 the model pivoted to writing about adding a `find_directory` tool, completely off the user's actual self-evaluation request. The existing goal-anchor only fires once per N-iteration window and uses a generic message. New behavior: when a single compaction drops > 50% of tokens or sheds > 20k absolute, the very next iteration force-fires the anchor (overriding the refire gap) with a specialized preamble that names the situation explicitly — "context just compacted, those `[earlier run]` placeholders represent reads whose content is no longer in front of you, do NOT fabricate `<tool_result>` blocks, do NOT pivot to a topic that looks salient based on which tool names survived." Pairs with v1.7.175's strip: even if a model still hallucinates after the anchor, the user never sees the fake tool result.
- **Telemetry plumbing.** `goal_anchor`, `hallucinated_tool_result`, `fired_and_forgotten_nudge`, and `announce_intent_nudge` events are now appended to the turn log on both the IDE and CLI hosts. Previously they fired but disappeared — there was no way to confirm whether the existing detectors were even running on a given trace.

## 1.7.175

- **Strip hallucinated `<tool_result>` envelopes from model output.** Observed 2026-05-06: after a compaction at iteration 12 collapsed two huge file reads (43k → 4.5k tokens), bandit-logic produced a final response that fabricated a `<tool_result name="read_file">` block with invented file contents. The user-visible chat showed what looked like a successful read — line numbers, fake imports, mid-statement nonsense ("11 │ top-level keys.") in the middle of an otherwise plausible-looking transcript. `<tool_result>` is our injection format for feeding tool output BACK to the model; emission of one in an assistant response is hallucination, full stop. Both the well-formed envelope and orphaned tags now get scrubbed before the response reaches the user, alongside the existing `<tool_call>` strip. A new `tool_loop:hallucinated_tool_result` event fires when the strip is applied so the rate is measurable.

## 1.7.174

- **Backgrounded subagent cards now show real iter / tool counts, and the parent stops doing redundant work after spawning them.** Two paired fixes for what was visible in the 2026-05-06 self-evaluation trace: (1) the `bandit-subagent` card was rendered at the moment the parent's `task` tool returned, which for `run_in_background="true"` happens at SPAWN time — before the subagent has done any work — so the card always read "0 iter · 0 tools" and never updated. Worse, the host kept a single global `subagentBuffer` so 7 concurrent backgrounded tasks all collided onto one buffer. Fix: every relayed `subagent:*` event now carries the owning `taskId`, the host buffers state per task in a Map, and backgrounded cards render from the `task:done` / `task:error` handlers with real iterations + tool counts + synopsis pulled from the BackgroundTaskStore. Synchronous tasks keep rendering at the tool-result moment (their data is already complete by then). (2) When the model spawns ≥2 background subagents in a single iteration, the tool-use loop now pushes a one-shot nudge: do NOT do those same explorations yourself in parallel; either work on something independent, terminate the turn so synopses can land, or call `check_task` only when a specific result is the literal next blocking input. Same trace had the parent spawn 6 backgrounded tasks at iter 4, poll all of them at iter 5 ("still running" × 6), then duplicate every one of their reads at iter 6.

## 1.7.173

- **Bandit/Ollama/openai-compatible chat calls now retry on transient 5xx + network errors.** Single source of failure observed 2026-05-06: the IDE self-evaluation turn died on iteration 7 with `Bandit request failed: 500 Internal Server Error` after a 19-message compaction (69k → 53k tokens) — one bad gateway response killed an entire turn that had spent 7 iterations gathering context. Same root cause for the "1 failed" subagent in the same run; subagents share the provider and lost their LLM call to the same kind of transient 5xx. Fix: a `fetchWithRetry` helper now wraps all three direct providers (bandit, openai-compatible, Ollama) with exponential backoff (500ms → 1s → 2s, max 3 retries) on 5xx status and on transient network errors (ECONNREFUSED / ETIMEDOUT / EAI_AGAIN / socket hang up / fetch-failed). 4xx and 429 (already special-cased for rate limits) skip retry; AbortError (Esc / signal cancel) is honoured immediately. Net effect: a single hiccup at the gateway no longer ends a long turn.

## 1.7.172

- **Internal: hoist the CLI Spinner to module scope so the keypress hook compiles.** Build-only fix for v1.7.171's CI failure.

## 1.7.171

- **CLI: typed input is visible during in-flight turns + the spinner no longer goes silent during tool calls.** While bandit was working, the spinner cleared the prompt line ~12×/sec and hid the cursor — combined with `tool_calls` stopping the spinner without restarting it, the screen sat still during long tool runs (a 30s `osascript` timeout looked like a complete freeze) and any character the user typed was wiped before it rendered. Two fixes: (1) every keystroke during an active turn pauses the spinner for 1.5s and surfaces the cursor, so typing is immediately visible; consecutive keys extend (don't reset) the window. (2) The spinner now restarts inside the `tool_execute` handler with a `running <tool>…` label, so animation is continuous from the first LLM call to the final response — no more silent gaps while a tool is doing the work.
- **mail-search skill (macOS): `mail_search` + `mail_read` via Spotlight, no AppleScript timeouts.** Replaces the `osascript ... whose subject contains …` pattern that linearly scans large inboxes and times out at 30s per query. `mail_search` builds an `mdfind` query against `~/Library/Mail` with `kMDItemKind == 'Mail Message'` plus optional `query` / `from` / `subject` / `since` filters and returns up to 50 hits with subject + sender + date + .emlx path in <1s even on tens-of-thousands-of-message inboxes. `mail_read` parses the .emlx envelope (byte-count prefix + trailing plist) and returns the RFC822 message — headers + body — capped at 80KB. Auto-activates on email/inbox/Mail.app keywords. Includes a TCC pre-flight: if the parent terminal lacks Full Disk Access, the tool returns a clear "open System Settings → Privacy & Security → Full Disk Access" message instead of pretending the inbox is empty.

## 1.7.170

- **Subagent card wraps and stays open across stream re-renders.** Long subagent goals like "Look at the skills system, hooks, and examples..." used to push the chat timeline horizontally because the card's summary row was `display:flex` with no wrap and the goal cell was `white-space:nowrap` + `text-overflow:ellipsis`. The card also lost its expanded state on every chunk because the chat markdown renders via `dangerouslySetInnerHTML` and the entire DOM is replaced as the agent streams — opening a card mid-run snapped it shut on the next event. Fix: card summary is now `flex-wrap:wrap`, the goal cell wraps with `overflow-wrap:anywhere`, and tool-trace rows wrap their long path arguments instead of overflowing. Each card carries a stable `data-subagent-key` derived from a hash of its goal text, and a delegated capture-phase `toggle` listener stashes open/closed state in a session Map; the renderer reads the Map back so a card the user expanded stays expanded across every subsequent stream chunk.

## 1.7.169

- **Announce-then-stall recovery in the tool-use loop.** New backstop detector for the failure mode where the model wraps an iteration with a forward-looking commitment ("Let me dig deeper into X", "Next I'll explore Y") but emits no tool call — the loop interpreted the prose as the final answer and exited, so the user saw an announcement and nothing else. Observed 2026-05-05 with bandit-logic doing a self-evaluation of this repo: 3 iterations of reads, then iteration 4 returned only "Let me dig deeper into the core architecture..." and the runtime exited at iterations:3 with hitLimit:false. Existing detectors didn't catch it — no completion claim, no code fence, no prose-loop similarity (first stall after real work), and the upstream narrate-detector's verb whitelist didn't include "dig". The new detector runs inside the terminal-block branch as a one-shot guard: strips reasoning fences, caps visible length to filter legitimate wrap-ups, matches the opener against forward-looking subject + investigation verb, and pushes a corrective nudge so the model takes the action it just announced. Capped at one nudge per turn so a confused model can still terminate.

## 1.7.168

- **CLI now uses native tool calling on the bandit cloud path, matching the IDE.** The CLI's `nativeTools` gate was `kind === 'ollama'` only, while the IDE's was `kind === 'ollama' || kind === 'bandit'`. On the bandit cloud + bandit-logic path, that asymmetry meant the CLI sent tool schemas in the system prompt as `<tool_call>` text instead of in the `tools` field. qwen3.6 emits native tool-call tokens regardless of how schemas are passed — but without the gateway forwarding `tools: [...]` to Ollama, Ollama's chat template never renders the proper tool-call header, the parser sees malformed output, dies with `EOF` (`qwen3coder.go:64` / `qwen35.go:96`), and returns `500 "Upstream model request failed."` to the CLI. The IDE never hit this because it always passed nativeTools for bandit-cloud. CLI is now aligned.

## 1.7.167

- **First-time Ollama users get a one-time tip when their context window is too small.** Canonical first-install gotcha: a fresh Ollama install with `OLLAMA_CONTEXT_LENGTH` unset defaults to 4K, and Bandit's framework prompt + tool results immediately overflow — prompts get truncated, agent responses feel slow and dumb, and the user thinks the extension is broken. Bandit now queries `/api/ps` after the first chat lands, compares the loaded `context_length` against what we asked for, and surfaces a one-time toast (IDE) or banner (CLI) if the gap is real: "Ollama loaded `<model>` with only `<N>` tokens of context (Bandit asked for `<M>`). Restart Ollama with: `OLLAMA_CONTEXT_LENGTH=16384 ollama serve`." IDE has a "Copy command" button. Fires once per session, never on subsequent turns.

## 1.7.166

- **`/insights` in the IDE now shows progress + posts a chat-panel confirmation when done.** Previously the only feedback was a system toast that auto-dismissed. The IDE handler now wraps generation in `vscode.window.withProgress` (so you see "Bandit: generating insights report… → building AI summary → writing HTML report") and after the report is written, posts an assistant message into the chat timeline ("I created your insights report and opened it in your browser. Report saved to `…`"). On failure the message also lands in chat instead of just a transient error toast.
- **`banditStealth.insightsAi` write fallback for stale installs.** The configuration write that runs on "Always allow" / "Never" choices is now wrapped in try/catch — if a user's installed extension is older than the registration (v1.7.164+), the choice still applies for the current run and a clear "your installed Bandit extension is out of date" warning surfaces instead of the bare write-failure error.
- **Empty-response stalls on iteration 0 now nudge + retry instead of bailing instantly.** The CLI's tool-use loop previously gated empty-response retries to `iterations > 0` under the assumption that an empty FIRST response meant a provider outage. Verified against turn logs: bandit-logic via the cloud gateway sometimes streams an entirely empty response on iteration 0 (zero tokens — not reasoning-only, just nothing), and the same model on the same prompt later in the same session emits a complete tool call. The "outage" assumption was wrong; iteration 0 empty is just a flaky first stream. Fix: empty responses now nudge regardless of iteration, and the thinking-off recovery (one-shot retry with `think: false`) now fires on either reasoning-only OR completely-empty stalls after a single retry. Catches the "Bandit stalled after reasoning…" fallback before it ever reaches the user.
- **Nudge messages now include a literal `<tool_call>` example.** The previous nudge said "emit a tool call" without showing the exact shape. Models would acknowledge the rule and still emit nothing. Each nudge variant (empty / reasoning-only / narrate) now embeds the bare `<tool_call>{"name":"<tool>","params":{...}}</tool_call>` tag inline so the model has the literal envelope to copy + adapt.

## 1.7.165

- **Insights now includes "How you work" patterns and a "How you felt" sentiment section.** The AI summary went from two 3-bullet lists (`shipped` + `friction`) to three (added `patterns` — behavioral observations like apply_edit-vs-write_file mix, commit cadence, debug style, language focus). Below the AI section, a new sentiment row tallies satisfied / happy / excited / unsatisfied / frustrated counts mined deterministically from prompt history (keyword + profanity stems, runs locally, no AI required), plus up to 3 redacted "Frustration moments" snippets so you see actual context. Profanity content is replaced with `[redacted]` in the snippet — only the count surfaces. Both the HTML report and `/insights --text` render the new sections.

## 1.7.163

- **Reasoning-only stalls no longer leave the user staring at a blank reply.** When the empty-retry + thinking-off-recovery caps both exhaust and the model has still produced only reasoning text with zero actionable output (the bandit-logic-in-thinking-mode failure mode), the loop now returns a clear fallback: `[Bandit stalled after reasoning without emitting a tool call — the model thought through the next step but never committed to an action. Last reasoning: "…"]` plus a tail of the model's planned action so the user can see what was intended (run the suggested command themselves, re-prompt, etc.) instead of seeing an empty response that looks like the agent crashed.

## 1.7.162

- **Subagent timeline card wraps instead of horizontal-scrolling.** The `bandit-subagent` markdown card that renders into the agent timeline shipped without dedicated CSS, so a long task description ("Find the helm chart for the bandit site. Look for Chart.yaml files, helm directories…") forced the row onto a single line and pushed the IDE chat panel into horizontal-scroll territory. Card now uses a flex summary with `flex-wrap: wrap` + `min-width: 0` on the goal span and `overflow-wrap: anywhere` so paths/URLs break cleanly. Also styles the trace `<ol>` and result `<pre>` consistently so expanded subagents look like they belong in the timeline.
- **Subagent crash errors are now tagged "upstream/model" vs generic.** When the subagent's own LLM call fails with a 5xx / `fetch failed` / `ECONNREFUSED` / `ETIMEDOUT` shape, the tool result now leads with "Subagent failed: upstream/model error (this is NOT a tool-permission issue …)". The model can read that and either retry once or fall back to doing the work in the parent without delegating, instead of looping on a phantom permission problem. Pure logic/code crashes still come through as "Subagent crashed".

## 1.7.161

- **"Pivot, don't retry" added to all system prompts.** When the agent has run a verification call (an `Object.keys` dump, a `which`, a `dir(pkg)`, a lockfile read) and it confirms a symbol/export/path/file does NOT exist in the user's environment, the new rule says the next tool call MUST pivot — different symbol, different library, inline SVG, hand-rolled, or honest "this isn't supported here." Today's failure mode it targets: agent confirms `lucide-react` doesn't export `GitHub`, then runs the same `Object.keys(L).filter` 6 times with slightly different filter shapes, reinstalls the package twice hoping for a different result, and toggles the import case three times — instead of swapping in a different icon. Three confirmations of the same negative is two too many.

## 1.7.160

- **`/insights --text` shows a fast CLI summary of how you use Bandit.** No HTML, no browser, no AI consent prompt — just a 20-line plain-text rundown straight in the REPL: sessions / prompts / streak / peak day, what got done (files touched, git ops, tests run, language mix), most-touched files, top tools (with a yellow ⚠ when error rate ≥ 25% on a tool you've used 5+ times), and the loudest friction cluster. Plain `/insights` still writes the full HTML report and opens it in the browser; `--text` is the quick-glance variant.
- **Allow-list expansion: ~25 commands the agent reaches for in real workflows.** Added database CLIs (`psql`, `mysql`, `sqlite3`, `redis-cli`, `mongosh`, `mongo`), cloud CLIs (`aws`, `gcloud`, `az`), network diagnostics (`ping`, `dig`, `nslookup`, `traceroute`, `host`, `nc`), modern JS runtimes (`bun`, `bunx`, `deno`), GitLab CLI (`glab`), and infra-as-code (`terraform`, `ansible`, `ansible-playbook`, `pulumi`). All still gated by per-call user approval and `BLOCKED_PATTERNS` still catches catastrophic shapes. The `!`-prefix shell escape remains the right answer for the long tail; this trims the gap so common asks ("query the users table", "ping the staging API", "run the terraform plan") don't bounce off the allow-list.

## 1.7.159

- **`pkill` / `kill` / `lsof` are now in the run_command allow-list.** When the user asked "kill the dev server then change the port to avoid collisions", the agent correctly emitted `run_command pkill -f "vite"` and the framework rejected it with a 1.2 KB error dump. Three process-management commands worth allowing — none of them in `BLOCKED_PATTERNS`, all still gated by the per-call user-approval prompt — so the workflow now goes through cleanly.
- **`run_command` rejection messages are short again.** The previous rejection appended every entry of `ALLOWED_COMMANDS` (~80 commands, ~900 bytes) to the error string. Small models read that as a wall-of-text HTTP failure and bailed out of the turn. New shape is three lines: what failed, the install path (when known), and the `!`-prefix escape hatch. Models that need the full allow-list can ask for it; in practice none ever did.
- **`apply_edit` failure messages now include a snippet of the closest line in the file.** When `find` doesn't match, instead of "re-read the file and try again" the error returns up to 7 lines of context around the best fuzzy match in the actual file content, with a `►` marker on the most-likely target line. Saves a re-read round-trip on the common failure mode where the agent's `find` was based on stale assumptions about the file's pre-edit state.
- **Environment-awareness bullet added to all system prompts.** Generic guidance for any third-party library (npm package, pip module, cargo crate, gem, go module, nuget): verify what's installed and what it exports BEFORE importing — `node --input-type=module -e "..."` for JS, `python -c "import pkg; print(dir(pkg))"` for Python, lockfile reads for resolved versions. The recurring failure pattern (assume API shape from training memory → import error → fix → wrong fix → fix again) costs more iterations than a single up-front verification call.

## 1.7.158

- **60 new spinner phrases.** The thinking spinner now rotates through ~105 phrases instead of 45, with a heavier bias toward cheeky / "I'm so on this" / "let him cook" energy. Same 2.5s rotation, same fallback to a single status line on non-TTY. New entries include "absolutely cooking", "do not perceive me", "she's compiling, sir", "filing a Linear ticket against reality", "smol model big dreams", and ~55 more.

## 1.7.157

- **CLI permission card no longer lies about `~/` paths.** When the model emitted a tool call like `apply_edit ~/Documents/github/portfolio/README.md`, the permission preview's pre-read used `path.resolve(cwd, '~/...')` which produces `/cwd/~/...` — never an actual file. apply_edit's card then showed `(file does not exist yet — apply_edit will fail)` for files that absolutely existed (and that the model had just successfully `read_file`d on the same path one tool call earlier). Small models read the warning as truth, abandoned the edit, re-read, switched branches, re-created files the user hadn't asked for, and looped until the iteration cap. write_file had the same bug from the other side: existing files at `~/`-paths rendered as a "new file" with the entire content shown as `+` lines instead of a real before→after diff. Both previews now run `expandHome()` (the same helper the actual tool uses) before resolving, so the card's diff matches what the tool will write.

## 1.7.156

- **`/update --apply` upgrades bandit in place.** The previous `/update` printed the install command and asked you to exit + paste it — and if you used `!`-shell mode to run `npm i @burtson-labs/bandit-stealth-cli` without the `-g` flag, npm dropped a `node_modules/` tree wherever you launched bandit (often `~`) and left the global `bandit` shim pinned to the old version. `/update` now offers `/update --apply` (alias `/update -y`), which runs `npm i -g …` for you, streams its output, and exits the REPL on success so the next `bandit` invocation picks up the new binary. The plain-text fallback also calls out the `-g` requirement explicitly so the manual path still works.

## 1.7.153

- **Clickable URLs in CLI output.** Markdown link syntax `[label](url)` and bare `https://…` URLs in streamed assistant responses now render as cyan-underlined OSC-8 hyperlinks — Cmd/Ctrl-click to open in supported terminals (iTerm2, Terminal.app 10.15+, kitty, alacritty, WezTerm, recent gnome-terminal, VS Code integrated terminal, Windows Terminal). Older terminals ignore the escape sequences and display the same plain text as before. Suppressed under `NO_COLOR`. Framework-emitted URLs in slash commands (`/connect` provider docs, `/help` docs link, `/mcp add github|slack|gitlab` token-creation pages, `/provider bandit` "get a key" tip) get the same treatment via a new `linkify()` helper, so the entire CLI surface stops asking you to triple-click + copy + paste a URL.

## 1.7.152

- **Diff card in chat now matches what was actually written.** When the agent landed an `apply_edit` on a 774-line file, the chat panel rendered a `+7 −8` diff with bgcolor lines and a stray `>` insertion — completely unrelated to the actual one-line `gridTemplateColumns` change. Two real bugs stacked: (1) the post-write disk read happened at iteration boundary, not at tool_result time, so anything that touched the file in the gap (formatter, user revert, follow-up edit) corrupted the rendered diff; (2) the diff renderer's LCS had a 500K-cell cap that triggered the noisy hash-set fallback for any file ≥ ~700 lines, which can't distinguish "line moved" from "line changed" and produces wrong +/- counts. Now the after-state is snapshotted immediately when the tool reports success, and the LCS cap is raised to 4M cells (covers files up to ~2000 lines) so plain edits render with accurate +/- counts and correct content.

## 1.7.151

- **`!gh auth login` actually receives your Enter keypress now.** The `!`-prefix shell mode was leaving stdin in raw mode when handing off to the child — readline puts the TTY in raw mode for its own line-editing features and `rl.pause()` doesn't release that. Result: gh's "Press Enter to open https://github.com/login/device" prompt got `\r` (carriage return) instead of `\n` (line feed), which gh in canonical mode never recognises as line-end. The device-code flow hung forever and the user couldn't get back to bandit. Now bandit forces canonical mode on stdin BEFORE spawning the child; gh sees `\n`, the URL opens, the browser flow completes, control returns to bandit cleanly.
- **Empty `GITHUB_TOKEN` no longer silently 401s your gh commands.** When the user's shell had an empty or whitespace-only `GITHUB_TOKEN` env var (common leftover from prior scripts or auto-set by some `gh auth login` flows), gh prefers env-var auth over its stored credentials and silently fails every subsequent gh command — `gh auth status` says "authenticated" but `gh pr create` 401s. `run_command` now strips empty `GITHUB_TOKEN`/`GH_TOKEN` from the child env when running gh, so the stored credentials from `gh auth login` are used instead. Real, non-empty tokens are still passed through unchanged.

## 1.7.150

- **bandit-logic accepts image attachments again.** The webview's image-upload UI was being disabled when the active model was `bandit-logic` (the gateway alias for Qwen 3.6 27B, which is multimodal). Two sister functions decide whether images flow: `canUseInlineImages` correctly defers to the model's capability profile, but `isInlineImageEnabled` had a hardcoded `bandit-core` prefix check that flipped to false for any non-`bandit-core-*` cloud model. The prefix check was the same bug a comment in the sister function had warned about — same fix applied here. Now any cloud model whose profile says `supportsVision: true` (bandit-core-1, bandit-logic) lets images through.

## 1.7.149

- **Multi-turn context confusion fixed.** When a turn ran into trouble (failed tool calls, message compaction kicked in) the model could pick an EARLIER user prompt out of the conversation history and answer THAT instead of the current goal. Observed today: turn 1 was "who are you?", turn 2 was "find my portfolio repo and make a pr", a couple of `gh pr create` failures muddied context, and the model produced a polished "I am Bandit, a local-first…" answer to a question the user had already moved past. The goal-anchor reminder fires earlier (iterations≥2 and 4K context tokens; was 3+ and 8K) and now explicitly tells the model how many earlier user prompts to IGNORE this turn — those were settled in prior turns. The anchor can also re-fire every 4 iterations on long sticky turns, so a single drift doesn't let the model coast for the rest of the loop. Structured header format (`## CURRENT GOAL — answer THIS, nothing else:`) so even small models lock onto the literal request instead of paraphrasing it away.

## 1.7.148

- **Pre-existing file errors no longer block unrelated edits.** `apply_edit`, `apply_patch`, and `write_file` were running the language adapter (TypeScript / ESLint / etc.) on the AFTER state and rejecting the write any time validation failed — even when the failures were pre-existing rot the user hasn't gotten to. Symptom: model wants to fix `overflow: "hidden"` in plans.tsx, edit is correct, but plans.tsx already has unrelated Grid-deprecation + GlossaryKey type errors → `apply_edit` returns a 16 KB TypeScript error dump and the model gives up after 8 retries. The validator now compares BEFORE vs AFTER errors line-by-line and only blocks when the edit *introduced* new ones. Pre-existing rot stays for the user to fix on their schedule.
- **`run_command` argv parsing handles JSON-array args.** Models trained on OpenAI function-calling schemas often emit `args` as a JSON array of strings (`"[\"pr\",\"create\",\"--title\",\"x\"]"`) instead of the documented space-separated string. The previous tool ran `shellTokenize` on the JSON literal and the child process received `gh '[pr,create,--title,x]'` as a single argv — every invocation failed with `unknown command`. The tool now detects a leading `[`, parses the JSON, and uses the elements as the literal argv. `gh pr create` and other commands the model emits in array form now actually run.

## 1.7.147

- **"find my auth api repo" actually finds AuthApi.** Bandit's `find_directory` tool used to do plain case-insensitive substring matching, so a query like "auth api" (with a space) wouldn't match the folder `AuthApi` (camelCase, no separator). The matcher now tokenises both the query and each candidate folder name on whitespace, hyphens, underscores, dots, AND camelCase boundaries — so "auth api", "auth-api", "auth_api", and "AuthApi" all unify to the same tokens and match each other. Results are grouped by score (Exact / Token match / Substring) so the model picks the right one without a second round of investigation.
- **Custom repo locations.** Configure your own clone parents — anywhere on disk, including external drives, NAS mounts, or per-client subfolders — and Bandit will scan them alongside the built-in `~/Documents/GitHub`, `~/Projects`, `~/code`, `~/dev`, `~/repos`, `~/work`, `~/src`. Manage with the new `/repos` slash command: `/repos` to list current roots, `/repos add ~/work/clients`, `/repos rm <path>`. Persists to `~/.bandit/config.json: repos.roots`.

## 1.7.146

- **`!`-prefix shell mode polish: bandit no longer dies on Ctrl+C inside the child, and your prompt returns cleanly after a TUI command exits.** Three issues observed during the v1.7.142 TTY-passthrough rollout:
  - SIGINT propagated to bandit through the shared process group; pressing Ctrl+C inside `gh auth login`'s polling phase killed the parent too. Bandit now installs a no-op SIGINT handler for the child's lifetime — the child still receives the signal, but bandit stays alive.
  - TUI commands (gh, op, gcloud) put the TTY into raw mode for their own prompts and don't always restore it on exit. The next bandit prompt was reading characters one at a time. Bandit now forces canonical mode back on after every `!` command exits.
  - Auth flows (`gh auth login`, `op signin`, `gcloud auth login`, `aws sso login`, `az login`, `docker login`) sometimes fail to open the browser silently when the parent's `BROWSER` env var is unset or LaunchServices is misconfigured. Bandit now prints a one-liner before the command runs reminding you to copy the URL manually if the browser doesn't open.

## 1.7.145

- **`apply_patch` now accepts standard unified diffs** (the format `git diff` produces). The existing Codex-style `*** Begin Patch` envelope still works; the tool auto-detects which format the model emitted. Models trained on github code have seen far more unified-diff than they have the Codex envelope, so `git diff`-shaped patches are now the path of least resistance for multi-region edits. Tolerates small line-number drift (search ±5 lines for the matching context) so a patch generated against a slightly stale read still applies.
- **Recent activity list no longer pins named sessions to the top forever.** The startup banner's "Recent activity" section was sorting session ids alphabetically, which meant any session with a name (`dogfood-test`, etc.) showed up first regardless of when it was last used. Sort is now by file mtime descending — recently-used sessions float up, named one-offs fall away when fresher activity replaces them.

## 1.7.144

- **OpenAI-compatible visible in the Settings → Providers tab.** The provider switcher now has a third option alongside Bandit Cloud and Ollama; selecting it shows a card explaining the four `banditStealth.openai*` workspace settings (`openaiBaseUrl`, `openaiModel`, `openaiApiKey`, `openaiHeaders`), with one-click buttons to **Open settings** (jumps straight into VS Code's settings UI filtered to `banditStealth.openai`) and **Change provider**. The card also points users at the CLI's `/connect` wizard for the friendlier guided flow with one-click presets.

## 1.7.143

- **`/connect` wizard surfaces every provider in one place.** OpenAI-compatible support shipped in v1.7.138 but was discoverable only by users who already knew the enum value existed. The new `/connect` slash command is an interactive picker: pick **Ollama** (local), **Bandit Cloud** (OAuth or paste-key), or **OpenAI-compatible** (preset list of LM Studio, llama.cpp, OpenAI, OpenRouter, Together, Groq, DeepSeek, xAI, plus a Custom URL option). Each preset pre-fills the base URL and a sensible default model id; the wizard prompts only for what's needed (no API-key prompt for local servers). Saves to `~/.bandit/config.json` and hot-swaps the active session. First-run users now see a prominent tip pointing at `/connect` instead of having to know the openai-compatible enum exists.

## 1.7.142

- **`!`-prefix shell mode now runs interactive auth flows correctly.** `!gh auth login`, `aws configure`, `docker login`, `npm login`, `op signin`, `ssh-keygen` — anything that prompts the user — used to silently fail. The previous implementation ran `!`-prefixed commands through `child_process.exec()` with a callback, which buffers stdout/stderr until the child exits and gives the child no inherited stdin. Symptom: `gh auth login` printed its device code into a buffer the user never saw, polled for ~60 seconds with no input, hit our timeout, exited 1, and Bandit only then dumped the (now expired) device code to the screen. The shell-mode path now uses `spawn(...)` with `stdio: 'inherit'` so the child writes directly to your terminal and reads stdin from your terminal in real time. Bandit pauses its readline while the child runs so they don't compete for keystrokes. The 60-second timeout is gone — interactive sessions can take as long as you need; Ctrl+C still works to bail out.

## 1.7.141

- **VS Code / Cursor extension catches up to the CLI on OpenAI-compatible providers.** v1.7.138 added the openai-compatible provider to the runtime; v1.7.140 added the models.dev catalog adapter; both were wired into the CLI but the extension still only knew about Ollama and Bandit cloud. The extension now offers `openai-compatible` as a third provider in `banditStealth.provider`, with new settings keys for `openaiBaseUrl`, `openaiApiKey`, `openaiModel`, and `openaiHeaders`. On activation, when the provider is openai-compatible, the extension fires the same models.dev capability fetch the CLI does — sharing the same `~/.bandit/cache/models-dev.json` so whichever surface launches first pays the network round-trip and the rest hit a local 304. After this, the extension can drive LM Studio, llama.cpp, vLLM, OpenRouter, Together, Groq, DeepSeek, or OpenAI directly from settings without touching the CLI.

## 1.7.140

- **OpenAI-compatible models now learn their own capabilities from models.dev.** Yesterday's openai-compatible provider unlocked LM Studio, llama.cpp, vLLM, OpenRouter, Together, Groq, DeepSeek, and OpenAI itself — but the framework had no metadata for any of those models, so they fell through to the conservative default profile (8K context, small-tier output budget, no vision routing). The CLI now queries the community models.dev catalog at startup and registers the real numbers — context window, tool-calling support, vision support, tier — so the output-budget gate, parallel-write serialiser, and image-routing all work correctly the first time you point Bandit at e.g. `qwen2.5-coder-32b-instruct` in LM Studio or `meta-llama/Llama-3.3-70B-Instruct-Turbo` on Together. Catalog is disk-cached for 24h with ETag revalidation, so repeat launches skip the round-trip; first run adds ~250 KB of network and is fire-and-forget so it never slows startup. Failures are silent (no catalog → conservative defaults, exactly as today).

## 1.7.139

- **`run_command:git *` patterns now actually match `git push` (and friends).** The permission policy was matching glob patterns against just the binary name (`git`) instead of the full command line (`git push origin main`). So `run_command:rm *` and `run_command:npm test*` in `.bandit/settings.json` weren't matching the real invocations they were meant to gate. The policy evaluator now also matches against the full command line for `run_command` while keeping narrow grants narrow — your existing per-binary "always allow" choices still work the same way; new wildcard patterns finally hit. Both CLI and extension routed through the same wider matcher.
- **Step-budget exhaustion produces a structured close instead of a polished lie.** When the loop hits its iteration cap, the model used to be told "give your best final answer" — which it would gladly interpret as license to claim everything was done. The exhaustion prompt now forces a three-section close: **Shipped** (only edits that actually landed via successful tool calls), **Partway** (investigation done but no edit yet), **Blocked / not attempted** (anything left undone or attempted-but-failed). The model has to own its misses instead of dressing them up. Same shape applied to the per-turn tool-call cap.

## 1.7.138

- **OpenAI-compatible provider — one shim, eight upstreams.** A new `openai-compatible` provider kind speaks the standard `POST /v1/chat/completions` shape, so the CLI can now talk to LM Studio, llama.cpp, vLLM, OpenRouter, Together, Groq, DeepSeek, xAI, and OpenAI itself directly — point it at any base URL that exposes the OpenAI Chat Completions endpoint. Configure via `--provider openai-compatible --openai-base-url … --openai-model … --openai-api-key …`, or `OPENAI_BASE_URL` / `OPENAI_MODEL` / `OPENAI_API_KEY` env vars, or `openai: { baseUrl, apiKey, model, headers }` in `~/.bandit/config.json`. Streaming, native tool calls, image inputs, and reasoning channel all work the same as the existing Bandit cloud path because they're already standard OpenAI shapes. The previous Ollama and Bandit gateway providers are unchanged. Local LM Studio / llama.cpp / vLLM users typically skip the api key.

## 1.7.137

- **`apply_edit` learned `near_line` for deterministic multi-match disambiguation.** Even when the multi-match error told the model to GROW its `find` with surrounding context, smaller models kept SHRINKING it on every retry — going from an 8-line block to a single-line snippet and making the ambiguity worse. Models that aren't smart enough to follow the GROW instruction now have a deterministic escape: pass `near_line: 339` and the edit lands on the occurrence whose start line is closest to 339. The multi-match error already lists candidate line numbers; this lets the model consume them. Three observed retries on the bandit website's plans.tsx grid bug all kept the same 8-line `find`; with `near_line` the model can pick by number instead of by context.

## 1.7.136

- **apply_edit now tolerates whitespace drift.** When the model's `find` string had the right content but the wrong indentation (over- or under-indented by a couple of columns — observed today on bandit-core firing nine apply_edits in a row, every one rejected because the JSX block had 12 spaces of leading indent in the file and 14 in the find), the edit failed with `find not found` and the model just kept guessing. apply_edit now falls back to a whitespace-tolerant match: if the literal `find` doesn't appear but a regex flexing every whitespace run finds exactly one candidate, the edit lands. The replacement is automatically reindented to match the original column. Multiple fuzzy candidates still fail — better to ask the model to disambiguate than to guess.
- **Multi-match errors steer the model toward GROWING `find`, not shrinking it.** When `find` matched several places, the previous error said "extend with surrounding context" and small models would routinely interpret that as "try a smaller, simpler find" — which made the ambiguity worse on every retry. The error now lists the candidate line numbers and explicitly says: "GROW your `find` string... Do NOT shrink." More directive, fewer feedback loops.

## 1.7.135

- **The "I have fixed the bug" lie is caught again.** The false-completion detector that fires when the model claims success without actually editing anything was relying on a counter that incremented on every *attempted* edit, not every *successful* one. So when the model fired eight `apply_edit` calls in a row that all failed with "find not found" — observed today on a real grid-scroll bug where the model kept guessing at indentation — the counter said 8, the detector saw a non-zero number, and the model's confident *"I have fixed the bug where the pricing/comparison grid was not scrollable"* summary went straight through to the user. The counter now only increments when the edit actually lands; the detector now correctly nudges the model on this exact pattern instead of waving the lie through.

## 1.7.134

- **Markdown source tables stay as source.** When the model demonstrated a markdown table by emitting it inside a ` ```markdown ` fence (e.g. answering "show me a markdown table example"), the CLI was rendering it as an ASCII box anyway because the table consumer ran ahead of the markdown consumer and had no fence awareness. The table consumer now tracks its own fence state and bails out of pipe-row → box rendering whenever it's inside a ` ``` ` block, so the user sees the source they asked for.
- **Stop holding back 9 bytes at every chunk boundary.** The stream-suppression buffer was unconditionally deferring up to 9 trailing bytes per chunk in case they were the start of a `<tool_call` or `<think` opener. That's the wrong cost — prose almost never ends mid-tag, and the deferral interacts badly with state resets between iterations. Short character runs like `### Ex` and `**Se` were going missing from streamed markdown responses. The buffer now only holds bytes from the most recent `<` *and* only when those bytes could plausibly grow into a real opener.

## 1.7.133

- **Smaller models stop pasting line-number prefixes into apply_edit.** `read_file` returns each line with a `   N │ ` prefix so the model can reason about line positions, but 4B-class models routinely copy-pasted that prefix verbatim into the `find` parameter of `apply_edit`, which never matched the real file and silently no-op'd the edit. Observed today on a portfolio sandbox: model read four files cleanly, then constructed a find/replace where the `find` started with `  10 │     <link href=…` — never matched, no edit landed. The `read_file` header now calls out that the prefix is display-only and not part of the file, and `apply_edit`'s `find` parameter description now explicitly says "do not include the `<num> │ ` prefix from read_file output."

## 1.7.132

- **The "I'll read package.json" coast-to-final bug.** The narrate-but-no-action detector — the guard that nudges a model when it announces an action in prose without emitting a tool call — was missing every narration that mentioned a real filename. Its verb regex required a clean tail with no internal dots, and `package.json` / `index.html` / `tsconfig.json` all break that. Observed today on a 4B model that ended four iterations in a row with `I'll read \`package.json\` to understand…` and never emitted a tool call; the loop terminated with `iterations:0` and zero work done. The detector now anchors on the last sentence of the response and tolerates filename dots, so the nudge fires correctly and the model gets the "emit a tool_call envelope" reminder it needed.

## 1.7.131

- **Gemma 4 e2B/e4B no longer mis-routed as a large model.** The bare `gemma4` catchall in the capability registry was matching `gemma4:e4b` (the 4B-effective tune) and giving it `large`-tier settings — 32K context, 8K output budget, 20-file injection limit, no thinking-mode auto-enable. On open-ended creative asks ("add visual flare to my portfolio") the 4B was wandering and never committing to a tool call. Added explicit small-tier profiles for `gemma4:e2b` and `gemma4:e4b`, and downgraded the catchall from `large` to `medium` so future unknown sizes don't get the heaviest budget by default.
- **No-token watchdog so dead streams stop hanging the spinner.** When a model produced zero output for the full duration of a request — observed today with the misclassified gemma4:e4b — the spinner span indefinitely with no signal to the user that anything was wrong. The CLI now aborts the stream with a clear message after 45s of silence (no content AND no thinking). Tunable via `BANDIT_NO_TOKEN_WATCHDOG_MS` (set to `0` to disable). Genuinely-slow models that are still producing tokens reset the timer on every chunk and run unaffected.

## 1.7.130

- **Smaller models stop strangling on parallel writes.** When the agent emitted four `write_file` calls in one turn (a clean portfolio build, observed today), the user got a queued pile of approvals — and on smaller local models the model itself fell apart in the tail of that emission, producing malformed JSON for the last call. The tool loop now estimates the combined output size of any parallel batch and falls back to one-at-a-time execution when it exceeds the model's safe per-turn budget. Strong models pass through unchanged; small (4B) and medium (12B–27B) get tier-tuned ceilings so heavy batches serialize without hand-tuning.
- **Markdown actually renders in the CLI now.** Headers, bold/italic, inline code, fenced code blocks, blockquotes, lists, and horizontal rules all render with ANSI styling instead of leaking raw `**` and `#` to the terminal. Also fixed a streaming bug that was eating the last 5–9 characters of every assistant turn ("rtfolio" instead of "portfolio") and a table-detection bug where header rows arriving a chunk before their separator rendered as raw markdown. Emoji column-width math is now codepoint-aware so the table padding doesn't drift one column right after a `📝`.
- **`/insights` from the IDE now calls the model the same way the CLI does.** The extension's `banditStealth.insights` command was generating the static report only, never asking the model for the shipped/friction summary. It now goes through a shared host-kit helper with byte-identical system prompt + payload + parsing as the CLI's `/insights`. Ollama auto-allows (data never leaves the machine); cloud users get a one-time Allow / Always / Never prompt that persists to the new `banditStealth.insightsAi` setting.

## 1.7.129

- **Token-repetition death spiral now caught much earlier.** The model occasionally gets stuck in a tight loop emitting the same short line over and over (*"I can't install things."* × 24 in a row, observed today). The existing intra-response detector only checked at the 800-character mark, which 24 short lines fall just under — so it wouldn't fire before the user gave up. Added a faster line-level guard that aborts the stream as soon as it sees **5 identical short lines in a row**, regardless of total length. Tags the abort with `line_repetition_loop` + the offending line for telemetry.

## 1.7.127

- **Bandit doesn't introduce itself anymore unless you ask.** The model used to drop *"I am Bandit Stealth, an expert coding assistant"* mid-answer at random — pure noise the user had to skim past. The system prompt (CLI + extension, every Ollama tier and the cloud path) now explicitly says: *only* state your identity when the user explicitly asks "who are you?". The user is already in your UI; they know what they're talking to.
- **One-line "what I'm about to do" before every tool call.** The CLI/extension now nudges the model to write a single short sentence (*"Reading package.json…"*, *"Running npm test to confirm the change."*) before firing each tool, so you have a live signal during long tool runs instead of watching a spinner tick with no clue what's happening. Not a paragraph, not a numbered plan — one line.
- **Large file creates fall back to stub-then-extend.** When the model emits a `write_file` with 100+ lines of code, the host's JSON parsing for the tool call sometimes rejects the payload (long content with embedded quotes/newlines is fragile under strict JSON). The system prompt now tells the model: when that happens, write a minimal stub first (file header + one placeholder), then `apply_edit` each section in. apply_edit's `find` strings are short and safe to escape, so the rest of the content lands reliably.
- **Composer placeholder calls out the queue affordance while streaming.** When the agent is mid-turn, the side-panel composer's placeholder text changes from the default "Message Bandit — @ to mention a file…" to *"Ask a follow-up or steer me if I'm going off the rails — sends after this turn"*, so users discover the queueing UX without having to read the changelog.
- **27 new spinner phrases.** *consulting the rubber duck*, *reticulating splines*, *channeling my inner Linus*, *summoning the daemons*, *mid-yeet*, *this is fine*, *calculating the vibes*, *putting on the chef hat*, *checking the oracle* — and 18 more. Cycles through 45 phrases now total. Both the CLI spinner and the extension's inline status indicator share the set.
- **Side-panel composer shows a SHELL MODE banner the moment you type `!`.** Mirrors the CLI's live overlay — type `!npx create-vite my-app` and a yellow box appears above the textarea: *"▸ SHELL MODE — next Enter runs in your integrated terminal, agent will not see the output"*. The composer field itself also picks up a yellow border so the whole input area reads as "this is different right now." Backspace the `!` and everything reverts.

## 1.7.126

- **Settings tab tooltips now visible.** Hovering an icon-tab popped a tooltip *below* the strip — and the panel's content area was clipping it. Tooltips now render above the icon (in the breathing room between the strip and the *Conversation* / header row), and the strip itself drops its `overflow: hidden` so the tooltip's box can escape its container.

## 1.7.125

- **Bandit looks around before asking.** When you say *"help me run this project"* / *"what is this app?"* / *"build it"* — anything that requires understanding the workspace — the agent now reaches for `ls(".")` and `read_file("package.json")` (or `Cargo.toml`, `pyproject.toml`, `go.mod`, etc.) FIRST instead of asking *"what kind of project is this?"*. The system prompt now explicitly names this as the #1 small-model failure mode and tells the model not to do it. Both the CLI and the side-panel extension share this nudge.
- **`read_file` on a directory now points to the right tool.** Previously the raw `EISDIR` error left small models stranded — they kept asking the user for clarification instead of switching tools. Now the tool result reads: *"`<path>` is a directory, not a file. Use `ls(path="<path>")` to list its contents, or read a specific file inside it (try `package.json` for JS, `Cargo.toml` for Rust, etc)."* — so the next iteration almost always recovers on its own.

## 1.7.124

- **Four more themes — two dark, two light.** *Onyx* (true black background, slightly-lifted panel — the chat sidebar reads as a different shade than the main pane), *Charcoal* (graphite main pane, deeper black panel — same two-tone, inverted), *Solarized Light* (the canonical paper palette), *Sepia* (warm beige reading mode). Twelve themes total now.
- **Voice provider dropdowns no longer overflow narrow panels.** Long option labels like *"OpenAI-compatible Whisper (faster-whisper-server, whisper.cpp HTTP, OpenAI, LiteLLM)"* moved to a one-liner help text under the select; the option itself is now the short name (*"OpenAI-compatible Whisper"*). The full description still shows — just below the control instead of trying to live inside it. The popup itself is the browser's native widget; can't constrain that, but the closed control + the descriptive sub-text now stay inside the panel.
- **Settings tab strip got a visible breath of room.** Added vertical padding above + below the icon row so the active accent ring isn't hugging the panel border on narrow side-panels. Same fix for both Settings and the new Voice tab.
- **CLI overlay toggles no longer leak status lines.** Pressing `?` to peek at shortcuts (or starting a `!`-prefix shell command) used to leave one stale status row in scrollback per show/hide cycle — three peeks left three stacked status lines. The overlays now skip the in-overlay status-bar repaint entirely (the existing status row from the previous prompt cycle stays valid), so toggling is a pure no-op when you're done.

- **CLI no longer looks frozen during long commands.** `npm install`, `pip install`, `cargo build`, `watch_command npm run dev` — anything that takes more than a few seconds — now streams its output live to your terminal as it arrives, dimmed, while the spinner keeps animating below. Previously Bandit only handed the captured output to the model after the process exited, so a 20-second `npm install` looked like a frozen screen with a moving spinner. You'll see vite log "ready in 319 ms", npm tick through package counts, etc — all in real time, while the agent gets the same captured result it always did.
- **Typing `!` at the prompt now pops a loud SHELL MODE banner above the input** the moment the buffer starts with `!`. Same live-overlay trick as `?` for the shortcuts cheatsheet — the moment you type the `!`, a yellow box appears: *"▸ SHELL MODE — next Enter sends straight to /bin/sh, agent will not see it"*. Backspace it and the banner clears. No more confusion about whether the lone `!` glyph in your input meant anything.

## 1.7.122

- **CLI permission prompt now shows the full command line.** Previously displayed only the first token (`run_command npx`), so approving was a guess about what was actually about to run. Now: `permission: run_command npx create-vite@latest my-app --template react`. Long lines wrap to a second `│` row so narrow terminals stay readable. The "always allow" storage key still keys on the cmd alone (so approving once for `npx` covers every npx call) — only the visible prompt got more verbose.
- **CLI detects interactive scaffolders that self-abort.** `create-vite`, `create-react-app`, `create-next-app`, `create-svelte`, `create-astro`, `create-remix`, and anything else built on `@clack/prompts` print *"Operation cancelled"* and exit 0 when launched without a TTY on stdin — which is exactly what happens because Bandit captures stdout/stderr to feed back to the model. The agent used to read this as "user pressed cancel" and loop the same command forever. Now Bandit recognizes the pattern and returns a real error to the model with the recovery hint baked in: *"Tell the user to run `!<full command>` in the composer — that runs through their shell with a real TTY so the prompts work."* The model surfaces the right next step on the first try instead of spinning.
- **`!`-prefix shell escape gets a loud per-call banner in the CLI.** First-use warning + y/N gate is unchanged; from the second `!cmd` on, every invocation now prints a yellow-bordered box reminding you the command is running directly in your terminal and the agent won't see the output. The previous single-line dim echo was easy to miss.
- **`!`-prefix works in the side-panel composer too.** Type `!npx create-vite@latest portfolio --template react` in the chat composer and it opens the VS Code integrated terminal (named "Bandit · shell") and runs the command there with full TTY access — exactly the right home for interactive scaffolders that need stdin. The agent never sees the output; this is a user-invoked command. Same blocked-pattern guards as the CLI (`rm -rf`, `mkfs`, `dd if=`) apply.

## 1.7.121

- **Five new themes.** Settings → Appearance now picks from Stealth Light, Stealth Dark, Midnight, **Dracula**, **Nord**, **Tokyo Night**, **Solarized Dark**, and **Catppuccin Mocha**. Same auto-mirror toggle for VS Code's light/dark; pick a Bandit theme to override the mirror.
- **Reasoning streams visible.** When the model has thinking mode on (Qwen 3.x, DeepSeek R1), the chain-of-thought block now opens by default so you can read it as it streams. Previously rendered collapsed and clicking to expand was lost on the next stream chunk (the markdown re-render wiped the toggle). Click the disclosure triangle once streaming finishes to collapse.
- **Spinner phrases match the CLI.** The inline status indicator on each in-flight assistant message now cycles through the same cheeky phrases the CLI uses — *working on it*, *I'm so on this*, *don't threaten me with a good time*, *let me cook*, *give me a sec*, etc.
- **Voice toggles moved to the Voice tab.** Auto-speak + Microphone enable/disable used to live on Account (where they had nothing to do with sign-in state). They now sit at the top of the Voice tab next to the STT/TTS provider dropdowns where they belong.
- **STT/TTS dropdowns no longer overflow narrow panels.** The native `<select>` was stretching past the panel's right edge to fit its longest option label ("OpenAI-compatible Whisper (faster-whisper-server, whisper.cpp HTTP, OpenAI, LiteLLM)"). Closed control is now clamped to 100% of the panel width with text-ellipsis; the popup itself stays full-width per the browser default.
- **Settings tab strip can't tuck under the header anymore.** On a narrow panel with dense content (Account, in particular), the icon-tab row used to climb up under the *Conversation* button. Hard floor on the header height + visible separator + explicit margin between header and tab strip — they now stay on their own rows at every viewport width.

## 1.7.120

- **The agent now drops project scaffolds in the right folder.** When you ask for a React / Vite / cargo / git-clone job at a specific location ("on my Desktop", "in ~/projects", "/tmp/foo"), Bandit now sets `cwd` on `run_command` so the scaffolder writes to that path instead of whatever directory you launched the CLI from. Symptom this fixes: "create a React app on my Desktop in `my-app`" used to land in `~/my-app`, leaving you to move it.

## 1.7.119

- **Bandit talks like a person now.** The spinner's rotating word ("pondering", "calibrating", etc) is gone. In its place: short cheeky phrases — *working on it*, *I'm so on this*, *don't threaten me with a good time*, *let me cook*, *say less*, *deep in the weeds*, *give me a sec*, *on it like a bonnet*, *thinking thoughts*, and a dozen more — that rotate every couple seconds. Same animation, way less robot.
- **Settings tabs really are icon-only now.** The active "ACCOUNT" pill was still rendering a stretched label that kicked off a janky scrollbar on narrow side panels. Both fixed: label is screen-reader-only (icon + tooltip is the visible affordance), and the strip uses `overflow: hidden` so no phantom scroll nub.
- **`!`-prefix shell commands now have a per-call banner.** First time per session you still get the full warning + y/N gate. Every subsequent `!cmd` prints a short ▸ shell · *bypassing agent* line so you're never confused about whether what you typed went through Bandit or straight to your shell.
- **Queue counter no longer lies.** Approving permission prompts (Enter on "allow once") used to push an empty line into the queue, so after three approvals the status bar said "queued (3) — sends after this turn" even though you'd typed nothing. Empty submissions are now ignored at the line boundary.

## 1.7.118

- **Voice is now provider-pluggable.** New "Voice" tab in Settings lets you pick the STT and TTS provider independently of the chat provider — Ollama-on-chat with Bandit cloud TTS, Bandit-cloud chat with self-hosted Whisper, every combination is fine.
  - **STT**: Bandit cloud · OpenAI-compatible Whisper (faster-whisper-server, whisper.cpp HTTP, OpenAI, LiteLLM, vLLM-Whisper) · Custom URL.
  - **TTS**: Bandit cloud · OpenAI-compatible (`/v1/audio/speech`) · ElevenLabs · Piper (local HTTP) · Custom URL.
  - Each provider has its own URL / API-key / model / voice fields with sensible placeholders so you can paste your token and go.
- **Bandit cloud key is no longer required to use voice.** Previously the mic button + auto-speak hard-required a Bandit API key even if you just wanted to point at your local Whisper. The gate now only fires when the **selected** STT/TTS provider is `bandit`. Local-only setups are first-class.
- **Identical wiring under the hood.** New `voiceProviders.ts` adapter module dispatches STT/TTS calls. `handleTranscribeAudio`, `sendTtsAudio`, and `maybeAutoSpeak` all flow through it, so the new providers work everywhere voice already worked (mic in composer, speaker buttons on assistant messages, auto-speak hook).

## 1.7.117

- **Interrupt + queue, both surfaced.** While the agent is busy, the CLI status bar and inline echoes now make it clear that you can:
  - Press **Esc** to stop the current turn and clear anything you've queued behind it (`Esc to stop` in the status row, "↷ cancelled by Esc" line on stop).
  - Type and press **Enter** to queue your next prompt — a one-line "↳ queued (N) — sends after current turn" echo confirms it landed, and the status row shows the running queue count.
  - Cancellation is cooperative — the AbortSignal threads into the tool-use loop so it actually stops on the next iteration boundary, not just the next user prompt.
- **Same in the side panel.** While Bandit is replying you can:
  - Click the stop button (the send button morphs into a square icon while streaming) to cancel — clears your local queue too, mirroring the CLI behavior.
  - Type a follow-up and press **Enter** — it lands as a "N queued · sends after this turn" pill below the textarea. The next prompt fires automatically when the current turn finishes; no clicks required.
- **Settings tabs are icon-only now.** The active tab name was redundant — the panel header already shows it ("Account", "Providers", etc). Tabs collapse to pure icons + tooltips with the active one differentiated by the accent ring; no more variable-width pill bouncing the layout. Right-edge clipping fixed too (extra padding on the strip so the active ring doesn't hit the scrollbar gutter on narrow panels).

## 1.7.116

- **`/insights` now writes a richer report.** Same one-file HTML, more to look at:
  - **AI summary at the top.** Optional section where your active model writes two short bullet lists — *what you shipped* and *where Bandit got in your way*. Local Ollama generates without prompting; Bandit cloud asks for one-time consent the first time and remembers the answer. Pass `--no-ai` to skip. Skipped silently when no provider is wired up.
  - **Streak, peak day, days-since-first-run, and commit count** join the at-a-glance stats so the report tells a story instead of just a tally. The streak tile shows longest run + current run side-by-side.
  - **Languages touched.** Files written/edited get bucketed by extension into TypeScript / Python / Rust / etc chips, so you can see at a glance what kind of work the agent's been doing for you.
  - **`Help shape Bandit` panel** with a one-click mailto button to `team@burtson.ai`. Body is counts only — no file paths, no prompt titles, no error strings. The full HTML is yours to share or not.
- **`/insights` bug fixes.**
  - "Top error patterns" no longer says *"clean run"* while the tools table tallies hundreds of errors. Cause: `tool-result` events store the message in `outputPreview`, but the aggregator only read `error`. Fixed.
  - Recent-sessions table filters out the empty REPL-launch noise (1 prompt, 0 tool calls) so the twelve rows you see are twelve actual conversations.
  - Top-touched-files paths under your home directory render as `~/...` instead of leaking absolute `/Users/<name>/...` layouts when shared.
  - Productivity tip about `run_command` was stale (recommended `/help` for the allow-list, which doesn't list it). Rewritten to flag the v1.7.114 `mkdir`/`mv`/`cp` allow-list expansion as the most likely fix.
- **New CLI consent + `oneShotChat` plumbing.** Slash commands can now request a single non-streaming completion through the active provider via `ctx.oneShotChat()` — used today by `/insights`, available for future commands that want a quick LLM-backed step without standing up a full chat loop.

## 1.7.115

- **`?` shortcuts overlay is live now.** Type `?` and the keyboard cheatsheet pops above the prompt while the `?` is still in your input. Backspace it (or type past it) and the overlay disappears in place. Previously the menu printed once on `?`, then sat in the scrollback whether or not you cared — now it tracks the buffer like a hint balloon.

## 1.7.114

- **`mkdir`, `mv`, `cp`, `touch`, `ln`, `chmod` are on the run_command allow-list.** Without these, "create a new folder on Desktop and scaffold a React app there" failed at step one — Bandit could `write_file` but couldn't make the parent directory. The destructive guards (`rm -rf`, `mkfs`, `dd if=`) still apply, and `rm` itself stays off the list (the dedicated `delete_file` tool keeps single-file deletes flowing through your approval gate).
- **`~/Desktop/...` paths now expand to your real home directory.** Tilde is a shell-only feature, and Bandit's `run_command` spawns commands without a shell (so destructive metacharacters can't sneak in via interpolation). That meant `mkdir ~/Desktop/Foo` was creating a literal folder named `~` in the workspace. We now expand a leading `~` / `~/` in command args and `cwd` before spawning, matching what users actually expect when they type a home-relative path.
- **Better error when a tool isn't on PATH.** `spawn npm ENOENT` used to surface as a one-line opaque error, leaving the model to loop and the user to guess. The error now names the binary, suggests `which <cmd>` to verify the install, and calls out the common cause (nvm/asdf/volta shim PATH not inherited when VS Code or the CLI is launched outside an interactive shell). Same fix in both the extension and the CLI.
- **`!`-prefix shell escape now confirms once per session.** First time you type `!cmd` to bypass the agent's allow-list and run something straight in your shell, Bandit prints a one-time notice explaining what's happening (no allow-list, no per-command gate, agent doesn't see the output) and asks `[y/N]` before running. Subsequent `!`-commands run without re-asking.

## 1.7.113

- **Settings tabs go icon-first.** Account / Providers / Connections / Workspace / Appearance now render as icons with hover tooltips so the strip stays single-row even on narrow side-panel layouts. The active tab keeps its label visible so you can see where you are at a glance; everything else collapses to a 16-px glyph with a tooltip-on-hover.
- **Top-bar buttons are mutually exclusive now.** Only one of History / New conversation / Settings is active at any given time. The other two fade and disable themselves so you don't end up with three "where am I?" affordances pulling at once. Each disabled button gets a tooltip explaining why ("Close settings to view history", etc.).
- **Clearer "back to conversation" affordance.** Settings panel header now leads with an arrow-prefixed "Conversation" button (was just "Back" — wasn't obvious it was a navigation, not a generic close). Clicking the gear icon while settings is open also returns you to conversation, with the tooltip spelling that out.

## 1.7.112

- **Bandit speaks MCP both directions now.** New `bandit mcp serve` subcommand turns the CLI binary into an MCP server that exposes Bandit's native tool surface (read_file / write_file / apply_edit / list_files / ls / search_code / find_directory / run_command / etc.) over stdio. Drop one entry into Claude Desktop / Cursor / Cline / Continue / any MCP-speaking client's `mcpServers` config and that client can drive Bandit's tools through the same JSON-RPC envelope it uses for every other server. `--read-only` mode strips write/exec tools so a client gets a view-only window into your codebase. Wired into agent-core as `serveBanditMcp(...)` so other hosts can mount it too.
- **Tested both directions.** Phase-1 integration test already proves the client side talks correctly to a real `@modelcontextprotocol/server-filesystem`. New mcpServer.test.ts exercises the round-trip: spin a real MCP client and a real `Server` against an in-memory transport pair, list tools, call a tool, assert the response. Catches handshake / schema regressions before any external client ever sees them.

## 1.7.111

- **MCP — Slack, GitLab, and Custom connector wizards.** Connections panel adds three more functional tiles. Slack (bot token + workspace ID, two-step prompt) and GitLab (PAT + optional API URL for self-hosted) drop a fully-formed config into `mcp-servers.json` and pre-trust the fingerprint. The new "+ Custom" wizard takes a name + raw command line + optional `KEY=VALUE` env block — covers Linear / Jira / Bitbucket / Sentry / Postgres / internal MCP servers / anything not on the official wizard list, all through the same UX.
- **CLI parity.** `/mcp add slack <bot-token> <team-id>`, `/mcp add gitlab <token> [api-url]`, `/mcp add custom <name> <command…> [KEY=value …]`. Each prints recommended scopes / token-creation links on no-arg invocation.
- **Token-shape validation** on each wizard before write so a fat-fingered paste fails fast with a clear message instead of going to the server and 401-ing.
- **Activation defaults to `on-mention`** for every wizard-created server — Slack tools only load when prompts mention slack/channel/message, GitLab when they mention gitlab/repo/mr/pipeline, etc. Users with all four (GitHub + GitLab + Slack + a custom Linear server) pay zero prompt-budget cost on prompts that don't mention any of them.

## 1.7.110

- **MCP — GitHub connector wizard (Phase 3 starts).** New "+ GitHub" button in the Connections panel pops a token-input prompt; on submit, Bandit writes the standard `@modelcontextprotocol/server-github` config to `mcp-servers.json` (workspace if one exists, otherwise global), pre-trusts the fingerprint (you actively chose the connector — re-prompting on first spawn is silly), and reloads the pool so the entry shows up immediately. Activation defaults to `on-mention` so GitHub tools only land in the prompt budget when you mention github / repo / pr / issue / commit. CLI parity via `/mcp add github <token>`. Slack / Google / Microsoft tiles in the panel are placeholder for the matching wizards in the next releases.
- **Token-shape validation** before write — catches the "I pasted my SSH key" failure mode before the MCP server starts and 401s. Accepts `ghp_…` (classic), `github_pat_…` (fine-grained), and the OAuth `gho_…` / `ghs_…` / `ghu_…` shapes.

## 1.7.109

- **MCP — activation mode (always vs. on-mention).** New `activation` field on every server config — defaults to `"always"` (current behavior, every prompt registers the server's tools). Set to `"on-mention"` and the server's tools only register when the user's prompt mentions the server's name or one of its trigger keywords. Lets users configure 5+ servers without paying for 30+ tool definitions in every prompt — Slack tools only land in the prompt budget when someone actually says "slack". Auto-derived defaults for well-known providers (slack, github, gmail, gdrive, calendar, outlook, teams, microsoft, filesystem, postgres, mongo); explicit `triggers: [...]` in the config layers on top.
- **MCP — Connections panel: provider icons + activation toggle.** Each server card now leads with a 16-px monochrome glyph picked from a small inferred-provider lookup (Slack / GitHub / Gmail / Drive / Calendar / Outlook / Teams / Microsoft / filesystem / postgres / mongo / generic plug). A small "always" / "on-mention" pill next to the server name flips activation mode in one click — change persists to whichever `mcp-servers.json` (workspace > global) the server lives in.
- **CLI — `/mcp activation <name> <always|on-mention>`** for the same toggle, and the no-arg `/mcp` listing now shows each server's activation mode in the status row.

## 1.7.108

- **MCP — revoke trust.** Connections panel now shows a "Revoke trust" button on every server whose fingerprint is in `~/.bandit/mcp-trust.json`. CLI parity via `/mcp revoke <name>`. Removes the persisted "always allow" decision so the next first-spawn re-prompts — useful if you mis-clicked "Always" on a config you wanted to review more carefully, or if you swap a server's command/args and want to be re-prompted on the new shape. Pool snapshot pushed to the webview now includes a `trusted` boolean per entry so the Revoke action only shows when there's something to revoke.

## 1.7.107

- **Fix MCP-driven activation crash on installed extension.** The MCP SDK's CJS entry chain (`client/index.js` → `shared/protocol.js` → `server/zod-compat.js`) does `require('zod/v3')` at module load. The VSIX packager was preserving pnpm's symlinked node_modules layout, so the SDK's nested `zod` symlink ended up dangling once VS Code unpacked the extension into `~/.vscode/extensions/...` — every activation crashed with `Cannot find module 'zod/v3'`. Two fixes: the MCP client pool now lazy-loads the SDK at first server spawn (so module load can never trip dep resolution), and the VSIX build script now dereferences symlinks during the staging copy so transitive deps land as real files in the installed extension's node_modules.

## 1.7.106

- **Extension activation no longer blocks on MCP wiring.** The session-scoped MCP pool is now constructed lazily on first access (instead of as a class-field initializer) and every MCP touchpoint is wrapped so any failure — module-load issue, malformed config file, SDK resolution edge case, trust-gate exception — degrades silently to "no MCP" instead of stalling activation. Users without an `mcp-servers.json` were never on the affected path; users with one now keep getting MCP when it works and a clean extension load when it doesn't.

## 1.7.105

- **MCP — Connections settings tab.** New tab in the extension's settings panel listing every configured server with its status (connected / idle / error / disabled), tool count, command preview, and Connect / Disconnect / Reload-from-disk actions. Same surface the CLI's `/mcp` slash command exposes; UX parity across both surfaces.
- **MCP — trust-on-first-use gate.** Spawning an MCP server is unrestricted code execution, so the first time the agent tries to start a never-seen-before server config, Bandit prompts before allowing it. CLI shows an inline `[y] allow once / [a] always allow / [n] deny` prompt; extension pops a modal with "Allow once" / "Always allow" buttons. "Always" persists the approval to `~/.bandit/mcp-trust.json` (mode 0600) keyed by a hash of the command + args + env-keys (env values are NOT part of the fingerprint, so token rotations don't re-prompt).
- **MCP — session-scoped pool in the extension.** Previously the extension built a fresh pool every turn — a server spawned for prompt N would be re-spawned for prompt N+1. The pool is now a class field on the view provider, so connections survive across turns and the Connections panel shows live status. Disposed on extension deactivate.
- **MCP — README sections.** Both extension and CLI READMEs now document configuration shape, slash commands, and the `<server>.<tool>` namespacing.
- **MCP — integration test.** New test suite spins up `@modelcontextprotocol/server-filesystem` against a temp dir, runs the JSON-RPC handshake through `McpClientPool`, lists tools, and round-trips a file read. Catches wire-protocol regressions before connector wizards ship in Phase 3.

## 1.7.104

- **MCP servers wired into both surfaces.** Drop a server entry in `~/.bandit/mcp-servers.json` (or `.bandit/mcp-servers.json` per workspace) and Bandit registers it on session start: extension loads + queries servers per turn, CLI keeps a session-scoped pool that survives across prompts. Each server's tools surface as `<server>.<tool>` alongside `read_file`, `apply_edit`, etc. Off by default — no config = no behavior change.
- **CLI `/mcp` slash command.** `/mcp` lists configured servers with status (connected / idle / error) and tool counts. `/mcp tools <name>` introspects a server's tool list. `/mcp connect <name>` does an explicit warmup (otherwise lazy on first use). `/mcp disconnect <name>` closes the child process. `/mcp reload` re-reads the config file from disk so you can edit it mid-session without restarting.
- **Pool shutdown on REPL exit.** CLI now disposes every spawned MCP child process when the session ends so we don't leak orphans on quit.

## 1.7.103

- **MCP groundwork (Phase 1).** Bandit now ships an MCP — Model Context Protocol — client. Configure servers in `~/.bandit/mcp-servers.json` (or `.bandit/mcp-servers.json` per workspace) using the standard `mcpServers: { name: { command, args, env } }` schema, and Bandit will lazy-spawn them on first use, namespace their tools as `<server>.<tool>`, and surface them inside the same tool-use loop alongside `read_file`, `apply_edit`, etc. Off by default — no config file, zero behavior change. UX surfaces (CLI `/mcp` slash command + extension Connections tab + connector wizards for Slack / Google / Office 365 / GitHub) ship in follow-up releases. Roadmap: `docs/integration-playlist/mcp-roadmap.md`.

## 1.7.102

- **Sign in with Burtson Labs — no API key paste required.** New "Sign in with Burtson Labs" button on the Account tab kicks off a native-app OAuth flow (PKCE + ephemeral loopback redirect, RFC 8252). Authenticate against Burtson Labs in your browser (Google / GitHub / Microsoft / Apple), AuthApi mints a fresh device-scoped API key, the extension stores it in VS Code SecretStorage. Same flow Claude Code and Codex use. The "Or paste an API key manually" path is still there as a fallback.
- **CLI `/login` now does browser OAuth.** Run `/login` with no arguments and Bandit opens the browser, completes the OAuth dance, and saves a device key. `/login <key>` still pastes a manual key. `/login status` shows the current state, `/login clear` (or new `/logout`) removes it. One device key per sign-in — revoke a single laptop without affecting your other devices from the website's Account page.
- **Sign-in is one-time, not session-based.** The OAuth flow ends with a long-lived device API key, not a refreshing OAuth session — same effective UX as Claude/Codex. You sign in once and it sticks until you explicitly revoke from the website or run `/logout`.

## 1.7.101

- **`run_command` no longer rejects valid commands when the model passes the whole command line in `cmd`.** The allow-list lookup was treating `cmd="npx create @angular/cli mqtt-app"` as a single executable name and rejecting it — even though the user had already approved the call twice. Now the tool splits on the first whitespace and validates only the executable token (`npx`), prepending the rest to `args`. Same fix applied to `watch_command`. Fixes the loop observed 2026-04-28: agent approved `ng new`, `npm install -g node`, and `npx create @angular/cli` three times in a row, every invocation 500'd with "command not in the allowed list".
- **`!`-prefix bash shortcut for direct shell access.** Type `!ls -la`, `!brew install ripgrep`, `!ng new my-app` in the chat composer (extension or CLI) and Bandit runs it directly through your shell — bypassing the agent and the `run_command` allow-list, since you're invoking it explicitly. Catastrophic guards (`rm -rf`, `mkfs`, `dd if=`) still refuse with a clear message. Same shape as Claude Code's `!` and Aider's `/run`. Output renders as a chat card so the conversation reflects what was just run.
- **Agent suggests `!` when stuck on an allow-list rejection.** Both system prompts and the rejection error message itself now point at the `!` escape hatch — so when `run_command` says "command not in allowed list", the agent tells the user *"you can run it directly with `!ng new my-app`"* instead of looping on a retry that will keep failing.

## 1.7.100

- **`apply_patch` now respects standard unified-diff order.** The parser was collecting context lines separately and concatenating them as `context + added` at execute time — so any patch where changes weren't all at the bottom of the hunk produced a `find` string that didn't appear contiguously in the file. Models emitting standard interleaved unified diffs (every model trained on real diffs — gemma4, qwen, deepseek) hit `hunk text not found` even when their patch was structurally correct. Observed 2026-04-27 on S3Api: gemma4:e4b emitted a clean multi-method comment-pass patch and got rejected. Now hunks preserve emitted order — context belongs to both sides, removed only to `find`, added only to `replace`. Same semantics as `git apply` / `patch`.
- **Failed `apply_patch` errors now show what the parser tried to find.** Up to 160 chars of the constructed `find` string is dumped under `Tried to find:` so the model can diff its hunk against the file and self-correct on retry instead of looping with the same malformed input.

## 1.7.99

- **Composer hides while a permission decision is pending.** When the agent requests approval for a tool call (`Allow this apply_edit?`), the chat composer disappears so the permission card owns the full panel — same pattern Claude Code uses. Removes the "type here or click there?" ambiguity, gives the card more room for long paths and diff previews, and the card's existing "Tell Bandit what to do instead" textarea still covers denial-with-notes. The composer's React state preserves the in-flight draft, so anything you were typing comes back when the card resolves.

## 1.7.98

- **`remember` tool — agent can finally save facts across sessions.** When you say "remember X", "always do Y", or "add to your memory", Bandit now appends the fact as a bullet under `## Notes` in `BANDIT.md` at the workspace root and the next session auto-loads it. Previously the model picked the closest-named tool (`todo_write`) and nothing actually persisted. Bundled with `/remember <fact>` slash commands for both the CLI and the IDE composer for users who'd rather call it explicitly. System prompt updated so the model reaches for `remember` instead of guessing.
- **CLI renders markdown tables as ANSI boxes.** Models love to emit `|col|col|` tables but the raw markdown looks ugly in a terminal — column widths don't align, the `|---|` separator reads as noise. The CLI streamer now detects table opens (header row + `|---|` separator), buffers until the table closes, and renders with box-drawing chars (`┌─┬─┐ │ │ ├─┼─┤ └─┴─┘`) sized to the widest cell, with header bolded and column alignment from `:---:` syntax respected. Strictly CLI-only — the VS Code extension's webview markdown-it pipeline is untouched. Tradeoff: the table buffers (one cache miss in streaming flow) until it closes; prose still streams live around it.
- **Cross-session memory: tightened guidance.** Both CLI and extension system prompts now spell out "use `remember` for cross-session facts, NOT `todo_write` (transient) or `apply_edit` on BANDIT.md (slow + small models hallucinate the existing contents)". Closes the failure mode observed 2026-04-27 on the CLI where the agent confidently misused `todo_write` to "save memory".

## 1.7.97

- **bandit-logic now uses native vision instead of falling back to Apple Vision OCR.** `canUseInlineImages` was hardcoded to allow inline images only when the configured Bandit model started with `bandit-core`, so bandit-logic (Qwen 3.6 27B — multimodal) was being routed through the OCR-first fallback path even though its capability profile says `supportsVision: true`. Pasting a screenshot ran Apple Vision, extracted the text, and the model never saw the actual image. Now the bandit branch defers to the capability profile (`modelSupportsVision`) so any cloud-served model with `supportsVision: true` gets the image directly. OCR fallback stays in place for genuinely text-only models like bandit-core-2.
- **Slash commands now work from the IDE composer.** Previously only `/rewind` was intercepted; everything else (`/memory`, `/clear`, `/help`, `/model`, `/think`, `/ollama`) fell through to the model — small models like gemma4:e4b correctly reported "I don't have a /memory tool" and the user thought Bandit was broken. The IDE now handles `/help`, `/clear`, `/memory`, `/model [name]`, `/ollama [url|default]`, `/think on|off|auto`, and `/rewind` natively, and emits a "use the CLI" pointer for the long tail (`/usage`, `/session`, `/init`, `/commit`, `/review`, etc.) instead of letting them confuse the model.
- **Settings pages: matching button style across Account + Providers.** Save / Clear / Use-default buttons on the Bandit API key and Ollama Endpoint cards moved inline with their input field (single row instead of an orphaned button row underneath) and now use the same ghost-pill style as the Workspace tab's "Disable" button. Visually consistent across all three settings tabs.
- **One-click "Use default" for the Ollama endpoint.** Settings → Providers → Ollama Endpoint has a "Use default" button next to "Save" that resets the field to `http://localhost:11434` and persists immediately. Mirror in the CLI: `/ollama` shows the endpoint, `/ollama default` resets, `/ollama <url>` switches.
- **`read_file` now paginates.** Accepts an optional 1-based `offset` and a `limit` (line count). Big files (over ~600 lines) get read in chunks and each chunk shows up as its own timeline row labeled `read_file path (lines 200-320)` — Claude-Code style. The tool result emits a `Next chunk: read_file(...)` hint when more remains, so the model copies the right offset on the follow-up call instead of computing it. System prompt updated to direct the model toward this pattern.
- **Cross-repo discovery sweeps `~/GitHub` too.** Added to the parent list alongside `~/Documents/GitHub`, `~/Projects`, `~/code`, `~/dev`, `~/repos`, `~/work`, `~/src`. Users who clone directly under `~/GitHub` no longer get "I can't find that repo" responses on the first try.
- **Polish:** `ls .` in the timeline now renders as just `ls` (dropped the noisy trailing dot for paths that resolve to the workspace root). Same cleanup strips a leading `./` from sibling rows. README tables fixed where pipe-separated alternatives were breaking markdown parsing (`/think on | off | auto` rendering with stray backticks).

## 1.7.96

- **Agent will now actually try to install CLIs and packages.** Previously the model would default-refuse install requests ("I can't install things"), even though `run_command` already permits `brew`, `npm install -g`, `pip install`, `cargo install`, `gem install`, `go install`. Three changes flip the default: the system prompt now explicitly tells the agent to attempt the install via the right package manager (the user's permission gate captures consent — that's the mechanism, not a reason to skip), the `run_command` description points at package managers as the install path instead of nudging "ask the user to paste output back", and rejection errors for unknown commands suggest the install path (e.g. `terraform` not on the allow-list → "install via `brew install terraform` first") instead of dumping the entire allow-list.
- **Long paths in the chat timeline now wrap instead of truncating.** Tool-call rows like `apply_edit S3Api/Controllers/FileController.cs` were rendering as a single line with `text-overflow: ellipsis` — long paths got clipped or pushed the row off-screen. Now the row is `flex-wrap: wrap` with `overflow-wrap: anywhere` on the path span so the path drops to a second line cleanly. Same treatment Claude Code uses.
- **More vertical breathing room between chat groups.** Bumped `gap` between consecutive chat-message-groups from 1rem to 1.75rem and within-group message gap from 0.55rem to 0.85rem. Also tightened tool-row padding so the spacing increase reads as deliberate (between-group air) rather than uniformly looser.

## 1.7.95

- **STT transcriptions no longer paste raw JSON into the composer.** stt-api wraps Whisper output as `{"text": "..."}` and the gateway forwards that JSON string verbatim — the IDE was treating it as the transcription and pasting `{"text":"hello"}` into the chat. Now: try-parse the gateway field; if it's a `{text:...}` shape, unwrap it; otherwise pass through. Forward-compatible with cleaner upstream responses.
- **Mic + Listen buttons now require an API key, not a specific provider.** Previously the mic gate also required `provider=bandit`, so Ollama users with valid Bandit cloud accounts couldn't use voice. Both buttons now appear whenever an API key is configured, regardless of which inference provider the user picked. Without an API key the buttons stay hidden entirely (no point showing a control that 401s on click).
- **Autoplay-blocked errors no longer show a toast.** Chromium throws `NotAllowedError` when `voice.autoSpeak` tries to play audio before the user has interacted with the document — first page load, fresh tab, etc. Showing a scary "Audio playback blocked" toast for that case is misleading because the next click works fine. Now: silent on autoplay-policy denial, toast only for real failures (CSP violations, codec errors, decode failures).
- **`find_directory` tool — cross-repo discovery without asking the user.** New core tool that sweeps the standard clone parents (`~/Documents/GitHub`, `~/Projects`, `~/code`, `~/dev`, `~/repos`, `~/work`, `~/src`, plus the parent of the active workspace) for a folder name and returns matching absolute paths. The system prompt now tells the agent to call this BEFORE asking "where is that repo?" when the user references a sibling repo by name ("open the auth-api repo", "edit the stt-api Dockerfile"). Closes the gap where the agent would otherwise ask the user to type out an absolute path it could have located in one tool call.

## 1.7.94

- **Markdown tables in chat no longer cause horizontal scroll on long content.** The row-level `display: table` with `table-layout: auto` was letting a single long token in any cell expand the row past the parent block's width. Switched to `table-layout: fixed` so columns get equal widths from the first row, then unbreakable cell content wraps via overflow-wrap instead of widening the row. Plus added `min-width: 0` on the table block so it actually shrinks inside its flex ancestor.
- **CLI parity for the recent harness wins:** the CLI's chat function now honors `ChatCallOptions.think` so the thinking-off recovery path works from the terminal too (was extension-only in v1.7.92). `apply_patch` was registered in `createCoreToolRegistry` but missed `coreSkill.tools` — added it so the CLI's skill-based registry exposes it. Read-before-edit was already wired in CLI via `CliToolExecutionContext`. The four recent improvements (recovery, read-before-edit, apply_patch, prompt slim) now apply to both extension and CLI.

## 1.7.93

- **"Awaiting approval" placeholder no longer scrolls horizontally on long paths.** The card was `display: inline-flex` which expanded to fit content — long absolute paths pushed it past the chat width and forced the whole column to scroll. Now `display: flex` with `flex-wrap: wrap` and `min-width: 0` so paths wrap properly within the chat pane. Replaced the hourglass emoji icon (which rendered with a skin-tone modifier on some platforms) with an inline SVG clock that inherits `currentColor`.
- **Recovery and cancellation events now appear in the turn log.** The thinking-off recovery event from v1.7.92 was firing correctly but invisible in `.bandit/turns/*.jsonl` because the extension's turn-log writer didn't map it. Same for cancellation. Both now appear, plus a status-bar message during recovery so the user sees something is happening between the reasoning-only stalls and the recovery attempt.

## 1.7.92

- **Thinking-off recovery for stuck reasoning models.** When reasoning-only retries exhaust on a thinking-mode model (qwen3.6:27b on remote Ollama is the trigger we observed — it intermittently emits thinking tokens then stops without ever producing content or a tool_call), the loop now makes ONE final attempt with thinking forced OFF. Collapses the model into the regular content channel where its tool-call sampling is far more deterministic. If the recovery attempt also stalls, the loop terminates honestly. Bandit-logic on the home cluster wasn't affected (different serving stack); this targets the BYOI Ollama path.
- **Read-before-edit guard at the tool layer.** The system prompt has long said "read before you write" — now the tools enforce it. `apply_edit` rejects with a copyable error if you didn't `read_file` the target first this turn. `write_file` rejects when overwriting an existing-but-unread file (creating new files still works without a prior read). Eliminates the "fabricate content from training memory" failure mode where the model writes to a file it never inspected and clobbers what was there.
- **`apply_patch` envelope tool — multi-file edits in one call.** New tool accepting the standard `*** Begin Patch / *** End Patch` format with `*** Update File:` / `*** Add File:` / `*** Delete File:` actions. Each Update block uses `@@ context` headers and `-`/`+`/` ` line prefixes. Cuts round-trips for renames, refactors, and multi-method comment passes from N tool calls to 1. Coexists with `apply_edit` — small one-shot edits still use it.
- **System prompt slimmer for cloud + large local models.** The "small-model-quirks" bullets (placeholder regex warning, double-escape detector, verbatim-find reminder) only appear now when targeting Ollama small/medium tier — the failure modes those bullets address don't happen on cloud or large local models, so the bullets just bloated the prompt. Cloud (`bandit-logic`/`bandit-core-1`) and large local (qwen3.6, gemma4:31b) skip them.

## 1.7.91

- **System prompt now actively primes "act, don't narrate."** A few literal sentences in the system prompt do the work that five rounds of regex detection couldn't. New prompt block (in both extension and CLI) tells the model: "When you say 'I will search for X' or 'Let me find Y' — emit the actual tool call IMMEDIATELY in the SAME response. Do NOT end your turn after announcing intent. Saying 'I'll do X' without doing X is the same as not doing X." Plus a separate sentence calling out that pasting code in the reply is NOT an edit. The existing regex detectors stay in place as a safety net but should rarely fire on properly-primed models.

## 1.7.90

- **Narrate detector now catches verb conjugations.** v1.7.85's regex required exact word boundaries (`\bfind\b`), so "I'll start by finding the API controllers..." slipped past — the model said "finding" not "find" and the verb check failed. Same gap for "searching", "looking", "checking", "calling", etc. Enumerated the inflections explicitly (use/uses/used/using/...) instead of trying a stem+suffix pattern (which over-matches on "useful" and under-matches on doubled-letter "running"). Catches qwen3.6:27b's intermittent narration stalls on RunPod's Ollama serving.

## 1.7.89

- **Default cloud model is now `bandit-logic` (was `bandit-core-1`).** Per the 2026-04-26 model bake-off on the S3Api repo, `bandit-logic` (Qwen 3.6 27B with thinking) is the most reliable pick for autonomous agent loops on the Bandit cloud path. New extension installs and `provider=bandit` switches in the CLI both default here. Existing users with an explicit model setting are unchanged.
- **README model recommendations rewritten with what we've actually validated.** New tier order (cloud: `bandit-logic` → `bandit-core-1`; local: `qwen3.6:27b` → `gemma4:26b` → others) plus a new "Models we don't recommend (for agent work)" section calling out `gpt-oss:120b`, `qwen2.5-coder:32b`, and `qwen3.6:35b` with the specific failure modes each one exhibits in the Bandit harness. Honest steering instead of leaving users to discover the same dead-ends we just walked through.

## 1.7.88

- **Code blocks no longer render as nested cards.** `.message-code-block pre` and `.markdown-message pre` had the same CSS specificity, so the later-defined `.markdown-message pre` rule (background + border + radius) was leaking through inside code-block wrappers — every fenced code block in chat looked like a card-within-a-card. Bumped the message-code-block selector specificity so the inner pre is properly flat (transparent + no border) and only the outer wrapper provides the visual frame.

## 1.7.87

- **Narrate detector now catches "we'll" / "we're going to."** v1.7.81's regex matched `i'll`, `i will`, `let me`, etc., but missed the contraction `we'll` and the phrase `we're going to`. gpt-oss:120b reliably emits the plural form ("We'll call list_files." after a few reasoning blocks) so its stalls slipped past the detector and the loop terminated silently. Added both contractions to the intent regex.

## 1.7.86

- **Voice features (TTS playback + STT mic) work with any inference provider.** Previously the speaker icon, auto-speak, and mic transcription required `provider=bandit`, which blocked Ollama users from using their Bandit cloud voice. The cloud voice endpoints are available to anyone with a Bandit account regardless of which inference backend they're using locally — now the gating is "do you have a Bandit API key" only.
- **Mic recorder no longer races on stop.** The bandit-mic Swift binary used to install signal handlers AFTER `AVAudioRecorder()` init — but the constructor takes 50-300ms on cold audio sessions, so a stop signal arriving in that window terminated the process before any handlers were wired and before recording even started. The parent saw a clean exit + missing WAV and reported "no audio file." Handlers now install IMMEDIATELY after argv parsing, before any slow setup; if SIGTERM arrives during init, the handler exits with code 8 and a specific message instead of being killed silently. Added granular `constructing AVAudioRecorder…` / `calling record()…` log lines so future hangs surface exactly which step stalled.

## 1.7.85

- **`apply_edit` preserves indentation on multi-line replacements.** Models routinely emit replace blocks like `/// <summary>\n/// foo\n/// </summary>\n[HttpGet]` without leading whitespace. Substring replacement put line 1 at the matched column (inheriting the original indent) but every subsequent line landed at column 0 — which on a `[HttpGet]` indented 8 spaces produced a XML doc comment block that hung off the left margin while the attribute and method body stayed indented. The tool now detects single-line `find` matching at a non-zero column with multi-line `replace` whose first line has no leading whitespace, and prepends the matched indent to every additional line. Skipped on `replace_all` and on edits where the model already supplied absolute indent on line 1.
- **Partial-completion detector catches "claimed N edits, made M < N."** v1.7.77's false-completion detector only fires when zero edits happened; gpt-oss:120b on S3Api made one real edit and then claimed five (wrote a confident summary of edits to FileController.cs methods that never actually occurred). New detector counts distinct file references in the final response and nudges the model when the count exceeds the actual successful edit count for the turn.
- **Narrate-but-no-action detector now fires on reasoning-mode responses.** v1.7.83 made the narrate detector skip any response containing a code fence — but `bandit-reasoning` fences match that pattern, so qwen3.6 / bandit-logic could emit reasoning + a single sentence of intent ("I'll start by finding the API controllers in the workspace.") with no tool call and the loop terminated silently. The check now runs against the post-strip text so reasoning fences don't suppress the nudge.

## 1.7.84

- **Reasoning fences no longer flicker on qwen3.6.** v1.7.79 fixed exploded reasoning fences for gpt-oss but missed qwen3.6, which streams chunks like `{thinking: "The", content: "\n"}` — the whitespace content was treated as "fence over," so each thinking token still got its own complete `bandit-reasoning` block. The fence-state machine now only closes on non-whitespace content; whitespace stays inside the open reasoning block. Visible result: qwen3.6 reasoning now renders as a single collapsible block per thought instead of N stacked one-token cards.
- **Loop breaker no longer false-positives on legitimate same-file batch edits.** Adding XML doc comments to all 8 methods in one `.cs` file (or any "comment / refactor every method in this file" task) used to trip the repeat detector after the third edit because every call hashed to the same `apply_edit::path` key. The breaker now hashes path + a fingerprint of `find`+`replace`+`content`, so 8 different edits to the same file are 8 different keys; only an actual retry of the *same* payload trips it.
- **Goal-anchor reminder prevents recency-bias drift.** When a turn accumulates heavy tool-result context (~2k tokens of history, 3+ iterations), the loop now injects one literal restatement of the user's original question as the most-recent message before the model generates its final answer. Catches the failure mode where compaction preserved the goal in tokens but recent file reads dominated attention — observed 2026-04-26 with gpt-oss:120b answering about "checkpoints" instead of the requested `/insights` trace. Fires once per turn; cheap insurance, broadly applicable across models.
- **Webview UI cleanup:** code blocks no longer cause the chat column to scroll horizontally (`min-width: 0` + `max-width: 100%` on `.message-code-block`); table cells wrap long inline tokens; orphan ` ```ts ` markers stranded inside table cells are stripped before render; empty code cards (opening fence with no body) are suppressed entirely; the `⟳ pondering…` spinner is now a CSS-drawn ring instead of a rotated `⟳` glyph (which looked wobbly because U+27F3 isn't radially symmetric).
- **Mic recorder diagnostics carry through to the toast.** When recording fails, the user now sees the binary's actual stderr message (TCC denied, silent capture, header-only WAV) instead of a generic "no audio file" line. From v1.7.82 work — see that entry for the full Swift signal-handler fix.
- **README adds a "Rented GPU (RunPod / Vast.ai / Lambda)" section** under Remote GPU. Step-by-step setup, model recommendations (`qwen3.6:27b` / `qwen2.5-coder:32b` for agent work; avoid gpt-oss for tool-use loops), and cost notes.

## 1.7.82

- **Mic recorder no longer fails silently.** Two real fixes to the bandit-mic Swift binary that explain why "Recorder produced no audio file" kept appearing with no stderr in the toast: (1) the prior signal handler called Swift APIs (`AVAudioRecorder.stop()`, `FileHandle.write`) directly from the C signal trampoline — none of those are async-signal-safe, so the diagnostic write would crash before flushing. The new binary uses `DispatchSourceSignal` to dispatch SIGTERM/SIGINT onto the main queue where Swift Foundation is safe to call. (2) Added an `AVCaptureDevice.authorizationStatus(for: .audio)` probe at startup — the binary now exits 7 with a clear stderr message when TCC has denied the parent process, instead of fake-recording silence and reporting a missing file. Extension-side error path now recognizes exit codes 5/6/7 and surfaces the binary's stderr message verbatim instead of prepending the generic "no audio file" line. Universal arm64+x86_64 binary recompiled and ad-hoc signed.

## 1.7.81

- **Catch the "narrate-but-don't-act" stall.** Models post-trained for a different tool-call protocol (notably gpt-oss:120b, which expects OpenAI harmony format) sometimes emit reasoning + a short prose announcement of intent ("Use search_code for /insights" / "We will search for X") without actually emitting the `<tool_call>` envelope. The reasoning-only nudge from v1.7.77 didn't catch this because the post-strip text was non-empty. The tool-use loop now also detects "short post-reasoning prose with a plan-but-no-action verb and no tool_call" and fires a corrective nudge with the exact envelope syntax — same recovery pattern, broader coverage.

## 1.7.80

- **Stop button now actually stops.** Pressing Stop in the chat panel during a tool-use turn used to be a no-op: `cancelActiveStream()` only aborted the simple non-tool-use chat path, and `agentRuntime.cancel()` flipped a flag the tool-use loop never read. The loop kept compacting and retrying after the user had given up. Now the chat panel allocates a per-turn `AbortController`, threads it through the tool-use loop and the chat closure, and `cancelActiveStream()` aborts it — the loop, the streaming chat function, and the underlying provider request all unwind on Stop.
- **Tool-call fan-out cap (default 8 parallel, 60 per turn).** Observed on H100 with gpt-oss:120b: a single iteration emitted 25 parallel tool calls, four of them duplicate `search_code` queries. Context blew past the budget, the next iteration hit `hard_max`, the model lost track of what it had searched, and the run looped indefinitely. Same shape as what crashed the local 5090 last week. Tool-use loop now (a) drops byte-identical duplicates within a parallel batch before execution, (b) caps per-iteration tool calls at 8, (c) caps total tool calls per turn at 60, and (d) appends a synthetic note to the next user message ("you emitted N calls; only M executed; pick a single most-promising next action") so the model learns to narrow.

## 1.7.79

- **Fix exploded reasoning fences in the IDE chat.** Thinking-capable models (gpt-oss, qwen3.6, deepseek-r1, bandit-logic) stream thinking tokens one at a time through the OpenAI-compat `delta.thinking` field. The previous code wrapped EACH chunk in its own complete ```bandit-reasoning```…``` fence, so a 17-token reasoning burst rendered as 17 separate "reasoning (1 line)" cards stacked vertically in the chat. Now: open the fence once on first thinking token, append subsequent tokens INSIDE the open fence, close it the moment content (or done) arrives. Single collapsible reasoning block per thought, like every other product.

## 1.7.78

- **`gh` (GitHub CLI) added to the run_command allow-list.** The agent had `git` but not `gh`, so `gh pr create` always died with "command is not in the allowed list" — making "open a PR for me" tasks dead-end at the local commit. `gh` has the same blast radius as `git` (already allowed) so it's safe to add. Now the full local-commit → push → PR pipeline works end-to-end.
- **list_files description updated to teach the agent how to find directories anywhere on disk.** Glob alone won't walk the user's whole home tree — the model was emitting `list_files *X*` and giving up when it didn't find a repo. New guidance points it at `run_command find ~ -type d -name "<name>"` for cross-tree discovery.
- **apply_edit no longer mis-reports line-internal edits as "no change".** Replacing one line with a longer line shows `+0 -0 lines` because lines net to zero, but characters changed — now the result reads `±0 lines, +47 chars` when the line count matches but content differs. Fixes the confusing diff card that read as "edit silently no-op'd."
- **Mic recorder fails loudly on silent capture instead of throwing ENOENT.** The bandit-mic Swift binary now stats the output WAV at `.stop()` time; if the file is missing or 64 bytes (header only), it exits with a specific code + a stderr line pointing at macOS Microphone permission. Extension side surfaces stderr in the toast even on clean exits, so users see the actual cause instead of a raw `ENOENT recording.wav` from `fs.readFile`. Recompiled the universal arm64+x64 binary, ad-hoc signed.

## 1.7.77

- **Fix bandit-logic "thinks but never acts" stall.** Reasoning-mode models (bandit-logic / Qwen 3.6) sometimes emit a full `<think>…</think>` or ```bandit-reasoning``` block planning the work and then stop without emitting any tool_call. Visually: wall of reasoning text, then nothing. The empty-response retry path only fired on truly-empty responses; reasoning-only responses passed the non-empty check and the loop just terminated. Now the loop strips reasoning fences before the empty check, detects "reasoning only", and nudges the model with: *"You completed reasoning but emitted no tool_call and no final answer. Pick the next concrete action…"* Fires on iteration 0 too (the failure was iteration-0-most-of-the-time).
- **CLI launch tips advertise `/provider`.** New tip line on boot explicitly points at `/provider ollama` and `/provider bandit` for fast hot-swapping. The command shipped in v1.7.72 but was easy to miss without grepping `/help`.

## 1.7.76

- **Extension README gets a quiet demo GIF.** Tucked inside a collapsed `<details>` block right after the Quick Start section, so it's invisible until clicked — doesn't compete with the title, badges, or the headline tagline. 1.3 MB, 1600 px, ~37 second playback at 5× speed, captured from a real session in VS Code. Hosted at `cdn.burtson.ai/images/ide-demo.gif` (cdn-api chart bumped to 1.6.14 in a sibling commit).

## 1.7.75

- **CLI README hero is now a real terminal recording.** Replaces the static `cli.png` boot screenshot with a 5.5 MB GIF (1600 px wide, 20 fps, 1:38 playback at 2x speed) captured from an actual `bandit` session — no synthesis, no fake banner art. Hosted at `cdn.burtson.ai/images/cli-demo.gif` (cdn-api chart bumped to 1.6.13 in a sibling commit).

## 1.7.74

- Revert the v1.7.73 CLI README GIF — the synthetic banner art read poorly when rendered through the agg → GIF pipeline. README is back on the original `cli.png` boot screenshot. The cast-generator and bad GIF stay in the repo at `apps/bandit-cli/{scripts,media}/` for the next iteration; no user-visible change here.

## 1.7.72

- **CLI: `/provider` slash command for hot-swapping between Ollama and Bandit Cloud.** No more editing `~/.bandit/config.json` or restarting bandit. `/provider` shows the current state + how to switch; `/provider ollama` flips to local with a sensible default model picker (`/model` lists installed Ollama models for the next pick); `/provider bandit` flips to cloud (refuses if no API key on file with a clear pointer to `/login`). Choice is persisted to `~/.bandit/config.json` so it survives the next launch. Added to the shortcuts overlay.
- **Toast notifications: pause-on-hover + close button + 8s default.** Multi-line errors (TCC mic guidance, STT 5xx detail, gateway error bodies) were dismissing in 4s before users could read or copy them. New behavior: 8-second auto-dismiss baseline, mouse-enter cancels the timer (toast stays as long as you hover), mouse-leave restarts the timer, dedicated × close button for explicit dismiss. `aria-live="polite"` for screen readers.

## 1.7.71

- **Insights in the IDE.** The `bandit insights` HTML report is now reachable from VS Code / Cursor too — Command Palette → `Bandit Stealth: Insights — Generate HTML Report`, or just type `/insights` in the chat composer. Both regenerate `~/.bandit/insights.html` against the latest local data and open it in your browser. The slash command is intercepted in the webview and routed through `runVscodeCommand` → `banditStealth.insights`, so it doesn't burn an LLM turn.
- **Insights gets an Accomplishments section.** New hero panel mines turn logs to surface what actually got DONE in your sessions: distinct files touched, total edits + writes, git operations, subagents spawned, and (when present) test runs detected. Plus a "Most-touched files" table showing the top 8 paths edited most often — handy for spotting hotspots in a refactor.
- **Bandit logo in the report header**, loaded from `cdn.burtson.ai`. Decorative; report still readable if the CDN is unreachable.
- **Architectural cleanup**: `insights.ts` moved from `apps/bandit-cli/src/` to `@burtson-labs/host-kit`, so the CLI subcommand, CLI slash command, and VS Code extension command all import the same `writeInsightsReport`. Single source of truth — fixes show up everywhere at once.

## 1.7.70

- **Fix `EACCES` on the bundled mic recorder.** The `bandit-mic-darwin` binary was shipping with the executable bit, but the VS Code Marketplace install pipeline strips Unix mode bits during unpack — extracted files landed at 0644, so the mic spawn failed with `Recorder failed to spawn: spawn … EACCES` on first use. Two-part fix: (1) the build now writes `external_file_attributes = 0o100755` on the recorder entries inside the VSIX so registries that DO honor zip perms (Open VSX, manual install) extract them executable; (2) extension activation chmods +x on the recorder at startup as a runtime safety net for any host whose unpack still strips the bit. Existing v1.7.66+ installs that hit this error self-recover on the next reload.

## 1.7.69

- **`bandit insights` writes to `~/.bandit/insights.html` by default.** v1.7.68 dropped the report at the workspace root, which cluttered every project. The bulk of the data is from `~/.bandit/sessions/*.jsonl` (global, all repos), so the report belongs at user level next to sessions/config/themes/skills — not in any individual workspace's `.bandit/`. The dir is auto-created if missing. Pass `--out <path>` to override.

## 1.7.68

- **`bandit insights` — stand-alone HTML report.** New CLI subcommand (`bandit insights`) and slash command (`/insights`) that scans your local `~/.bandit/sessions/*.jsonl` + `<workspace>/.bandit/turns/*.jsonl` and writes a single self-contained HTML file (`bandit-insights.html`) you can open in any browser or share as one file. No telemetry sent — the report is generated 100% locally.
  - **At-a-glance**: total sessions, prompts, tokens (estimated), tool calls
  - **14-day activity heatmap**: prompts per day
  - **Tool usage table**: top 15 tools by call count, with per-tool error rate (color-coded green/yellow/red)
  - **Productivity tips**: heuristic tips firing only when there's signal in the data — `apply_edit` failure rate flag, "you've never used `task`" nudge, `/compact` recommendation when sessions get large, `/init` suggestion if no `BANDIT.md` is on file
  - **Recent sessions table**: last 12 with prompts, tool calls, size, relative time
  - **Top error patterns**: cross-tool error clusters, deduped to "this failed N× with these distinct messages" so the user sees patterns
  - **Self-contained**: inline CSS, no JS, no external resources, no servers — share `bandit-insights.html` freely
- Flags: `--out <path>` writes to a custom location, `--no-open` skips auto-launching the browser

## 1.7.67

- **CLI: "update available" pin actually shows now.** The npm-registry fetch is fire-and-forget at boot, but the previous code only painted the indicator inside `renderFooterHint`, which runs exactly once before the fetch resolves — so the pin was effectively dead code in 99% of sessions. Moved to the status bar (re-rendered before every prompt cycle), so once the fetch returns a strictly-newer version the user sees `update vX.Y.Z available` on the next prompt. No restart needed.
- **CLI README rewrite.** Added every slash command shipped since v1.7.49 (`/login`, `/tasks`, `/theme`, `/usage`, `/think`, `/plan`, `/init`, `/commit`, `/review`, `/refactor`, `/test`, `/explain`, `/onboard`, `/changelog`, `/rewind`, `/compact`), the `?` keyboard overlay, background subagents, `watch_command`, post-edit JSON validation, theme system, cross-platform support, and the update-aware status bar. The What-it-does and Slash-commands sections were ~6 months out of date.

## 1.7.66

- **Background subagents (extension UI — Option C complete).** The extension now ships the same async-subagent runtime the CLI got in v1.7.65, plus a live tile in the chat panel that shows what's running, what's done, and lets you cancel mid-flight without a slash command.
  - `BackgroundTaskStore` lives on the `BanditStealthViewProvider` and survives across user prompts. Lifecycle events (`start` / `progress` / `complete` / `failed` / `cancelled`) are pushed to the webview as `backgroundTaskUpdate` messages.
  - **Live tile** sits between the permission queue and the composer. Hidden when nothing's running. Compact summary line by default ("2 running · 1 done"), click to expand to per-task drill-down with goal, iteration count, last tool, full synopsis on completion, and a × cancel button on running tasks. Failed/cancelled rows tinted red/dim.
  - **Auto-injection on completion**: when a background task ends, its synopsis is prepended to the user's next prompt as a `[Background tasks completed since last turn]` preamble — same pattern the CLI uses, so the agent picks up the result without having to poll.
  - `check_task` and `list_tasks` companion tools registered alongside `task` in every tool-loop run, so the agent can also poll explicitly when it wants to gate the next response on a specific task.

## 1.7.65

- **Background subagents (CLI).** The `task` tool now accepts `run_in_background="true"`. The agent calls task in background mode, gets a task id back immediately, and the parent loop continues — the user can keep talking, change direction, or cancel. When the subagent completes, its synopsis is auto-injected into the next agent turn as a `[Background tasks completed since last turn]` preamble, so the agent picks up the result without having to poll. Two companion tools land alongside: `check_task` for explicit polling on a single task and `list_tasks` for a session-wide overview.
  - **CLI status bar** now shows `bg:N running` when background tasks are in flight.
  - **`/tasks` slash command**: `/tasks` lists all (running + completed), `/tasks <id>` drills down to the synopsis + tool counts, `/tasks cancel <id>` cancels a running task cooperatively.
  - **In-line completion notices**: when a background task hits a terminal state, a dim line prints between turns (`✓ background task bg123 completed` / `✗ … failed: …`).
  - The framework lives in `@burtson-labs/host-kit` (`InMemoryBackgroundTaskStore` + `BackgroundTaskStore` interface) so the VS Code extension and any future host can ship the same UX. The webview live-tile component is the next piece — coming in a follow-up release.

## 1.7.64

- **Removed the misleading "Tool use loop" toggle from the workspace settings.** The button labeled "Disable" actually turned off the entire agent — switching it OFF dropped the runtime to a one-shot text completion with no tool access (no `read_file`, `write_file`, `search_code`, etc.), which made the agent functionally broken while looking like a perf knob. The setting (`banditStealth.enableToolUse`) still exists for power users who set it manually in `settings.json`, but we no longer surface a UI button next to "the agent's reason for existing."
- **Soft-recover empty Bandit Cloud responses instead of throwing.** `extractTextFromBanditResponse` previously threw `"Bandit response did not include text content"` when the gateway returned a message with no text + no tool_calls (most often happens on `tool_calls`-only responses where the gateway dropped the array, or `thinking`-only responses). The throw bubbled up as a hard error mid-conversation. Now we log the full message shape (truncated to 500 chars) and return empty — the tool-use loop's existing empty-response retry path picks up cleanly. Fixes the `bandit-logic` model's mid-run crashes on the S3Api workspace.
- **Fix CI: `core skill` test updated for the 8-tool surface.** v1.7.61 added `watch_command` to the always-active core skill (read/write/apply_edit/list/ls/search/run/watch). The test was still asserting 7 — bumped to 8 and added `watch_command` to the contained-names check so a future regression that drops it will fail the build.

## 1.7.63

- **Bundled native macOS recorder — no install required.** Replaces the v1.7.62 "go install ffmpeg" path with a tiny Swift AVFoundation binary (`bandit-mic-darwin`, ~200 KB, universal arm64+x86_64, ad-hoc signed) shipped inside the VSIX at `media/recorders/`. The extension spawns it directly, macOS TCC asks once for "Visual Studio Code wants mic access," and the verdict applies forever — zero Chromium per-origin permission cache in the loop. Source at `apps/bandit-stealth/native/macos/bandit-mic.swift`. CI rebuilds the binary on every release on a `macos-latest` runner so shipping artifacts have CI provenance, not whatever a dev compiled locally.

## 1.7.62

- **Microphone capture moved out of the webview entirely.** Webviews in VS Code run inside a sandboxed iframe with a stable `vscode-webview://<id>` origin, and Chromium caches "denied" mic verdicts on that origin in the editor's `Preferences` file. Once the cache landed in a bad state — even after you reset TCC and granted the OS prompt — reloading the editor never recovered. The recommended manual fix (delete the `Preferences` file by hand) is a bad UX we should never have shipped guidance for.
  - **Bundled native recorder on macOS.** A tiny universal arm64+x86_64 Swift binary (`bandit-mic-darwin`, ~200 KB, ad-hoc signed) ships inside the VSIX under `media/recorders/`. The extension spawns it directly with no install step required — TCC asks once for "Visual Studio Code wants mic access" and the verdict applies forever, with zero Chromium per-origin cache in the loop. Source lives in `apps/bandit-stealth/native/macos/bandit-mic.swift` and the binary is rebuilt on every CI run on a `macos-latest` runner so we don't trust whatever a developer compiled locally.
  - **Linux: `arecord` (preinstalled on every desktop distro via `alsa-utils`)** is now the preferred path so the mic Just Works out of the box without an install.
  - **Windows fallback to `ffmpeg`** detected on PATH; missing-recorder case offers a one-click `winget install` flow via the integrated terminal.
  - Probe order (top wins): bundled native → arecord (Linux) → ffmpeg → sox → previous webview `getUserMedia` path. The webview routes through the extension when any extension-side recorder is found and only falls back to the in-iframe path when none of the above are available.
  - 16 kHz mono WAV output goes through the existing `transcribeAudio` handler so transcription quality and gateway routing are unchanged.

## 1.7.61

- **New `watch_command` tool.** Spawn a long-lived process (dev server, `--watch` test runner, log tail), capture its stdout/stderr for a bounded window, and SIGTERM at the end so the agent can react to what came out. Closes a real gap: `run_command` assumed the process would exit on its own (30s timeout, no SIGTERM grace period); `watch_command` knows it might not. Default 10s window, capped at 60s. Same allow-list / blocked-pattern gating as `run_command`. Hosts that don't implement `watchCommand` on their tool context fall back to `run_command` with a note in the result.
- **Post-edit JSON validation.** `apply_edit` and `write_file` now run `JSON.parse` on `.json` / `.jsonc` content after a successful write and append a diagnostic to the tool result when it fails — so the agent reads "⚠️ Post-edit JSON validation failed: …" on its next turn and can self-correct without the user having to flag the bad output. Sub-millisecond, no spawns. Designed as a switchable framework so language-specific syntactic gates (node `--check`, `python -m py_compile`, etc) can drop in without touching the call sites.

## 1.7.60

- **CLI: new `/login` slash command for Bandit Cloud API keys.** Deterministic, non-LLM path to save / clear / inspect a key — important for users testing on 1B-class local models that struggle to walk them through editing `~/.bandit/config.json` by hand. `/login` (no args) prints current state + the config file path; `/login <key>` saves it to `~/.bandit/config.json` (mode 0600) and flips `provider` to `bandit`; `/login clear` removes it.
- **CLI: `/config` and the launch tips now surface the config path.** `/config` ends with `config file: ~/.bandit/config.json` so the user always knows where to look. The tips block flags missing keys when the user has selected the bandit provider but has no key on file. Added `/login` to the shortcuts overlay's slash column.
- **Cross-platform absolute-path detection in agent-core tools.** Multiple tools (`read_file`, `write_file`, `apply_edit`, `list_files`, `run_command`, `git_status`, `git_diff`, skill loader, plan + semantic-search skills) used POSIX-only `startsWith('/')` to detect absolute paths. On Windows, an absolute path like `C:\Users\…\repo` failed the check and got concatenated onto the workspace root, producing nonsense like `C:\Users\…\workspace/C:\Users\…\repo`. Centralized in a shared `isAbsolutePath` helper that recognizes POSIX, tilde, Windows drive letters (`C:\foo` / `C:/foo`), and UNC (`\\server\share`).

## 1.7.59

- **CLI: `npx` / `npm` / `pnpm` actually run on Windows now.** `cp.spawn(cmd, args, { shell: false })` can't resolve `.cmd` / `.bat` shims on win32 — which is what npm's binaries are. Calls would return ENOENT and the agent surfaced "command not available" even though the tool was on PATH. Fix: set `shell: true` on Windows only (POSIX still uses `shell: false` so args land verbatim in argv). Guarded by a new GHA `windows-latest` job that runs `pnpm smoke` with `BANDIT_SMOKE_REQUIRE_NPM=1`, turning the npm spawn check into a hard assertion so a regression red-CI's the build.
- **Mic-cache recovery command actually works when copied to a terminal.** The previous toast emitted `rm -rf "~/Library/..." && killall "VS Code"` — but `~` doesn't expand inside double quotes (silent no-op rm) and the macOS process for VS Code is `Code`, not `VS Code` (so killall finds nothing). Replaced with `osascript -e 'tell application "Visual Studio Code" to quit' && rm -rf "$HOME/Library/Application Support/Code/Cache"` — quits cleanly by app name, expands the home dir properly, and orders the quit before the cache wipe so VS Code's shutdown doesn't race the rm. UA detection covers VS Code, VS Code Insiders, and Cursor.

## 1.7.58

- **Alt+Shift+B (and the rest of the Bandit chord set) now works while the chat composer is focused.** VS Code's keybinding system doesn't deliver workbench keybindings to a focused webview, so the chord previously just blurred the composer and did nothing. The webview now listens for `Alt+Shift+{B,M,T,G,C}` at the document level and forwards them to the extension via a new `runVscodeCommand` message (allowlisted to `banditStealth.*` only).
- **CLI: `?` keypress actually pops the menu now without needing Enter.** The previous handler checked `rl.line.length === 0` to detect "empty prompt", but readline emits `keypress` AFTER inserting the typed char — so `rl.line` was already `'?'` at handler time and the check returned early. Fix: check `rl.line === '?'` instead.
- **CLI: shortcuts overlay columns line up.** `pad()` measured `s.length` directly, which counts the ANSI color escape bytes, so each padded cell was ~7 chars short of the intended visible width. Now strips ANSI before measuring.
- **Mic-blocked toast distinguishes OS-level deny from a Chromium webview-cache deny.** If you ran `tccutil reset Microphone …`, granted the OS prompt, reloaded — and the mic still doesn't work — that's not TCC anymore. Chromium caches a per-origin "denied" verdict for `vscode-webview://` that survives reloads. The toast probes `navigator.permissions.query({name:'microphone'})` and routes guidance accordingly: TCC reset for the OS case, full Cmd+Q + (optionally) wiping `~/Library/Application Support/<editor>/Cache` for the webview-cache case. The recommended recovery command is auto-copied to the clipboard either way.

## 1.7.57

- **CLI launch tips block.** New post-banner section: `Tips for getting started` (cwd-aware — flags `~` launches, suggests `/init` when `BANDIT.md` is missing, points at `?` and `/help`) plus `Recent activity` (last 3 saved sessions formatted `YYYY-MM-DD HH:MM`).
- **`?` opens the shortcuts overlay on keypress.** Hit `?` on an empty prompt and the panel pops immediately — no Enter required. Typed-line `?` still works as a fallback for terminals that swallow raw keypress events (e.g. some SSH muxers).
- **Shortcuts overlay rewritten as a compact 3-column reference**: input triggers (`?`, `/`, `@`, history) on the left, key chords (`Ctrl+V`, `Ctrl+C`, `Ctrl+D`, `Enter`) in the middle, the most-used slash commands on the right. `/help` is the source of truth for the full command list — this panel is the at-a-glance card.
- **Footer surfaces "vX.Y.Z available" when a newer CLI is on npm.** Fire-and-forget GET to the npm registry on boot (2.5s timeout, silent on offline / proxy / DNS failures), strict semver compare. When newer, the bottom-right hint appends `· vX.Y.Z available — npm i -g @burtson-labs/bandit-stealth-cli`.
- **Mic-blocked toast auto-copies the `tccutil reset Microphone` command to the clipboard** so you can paste it into a terminal instead of trying to select multi-line text out of a webview toast (text selection inside the chat panel is gated off by VS Code's `enable-find-widget` config). UA detection now also recognizes VS Code Insiders (`com.microsoft.VSCodeInsiders`) alongside Cursor and stable VS Code.

## 1.7.56

- **Speaker pill gets pause / play / stop controls.** Clicking Listen on a message used to be a single toggle — click again and the audio was thrown away. Now an active message renders a status pill (Speaking / Paused) with a Pause↔Resume button and a Stop button side-by-side. Pause keeps the buffered audio so resume picks up exactly where you left off without a second TTS round-trip.
- **Listen button hidden while a response is still streaming.** Speaker affordance only renders once the assistant message is complete — listening to a half-baked, mid-stream response was jarring and meant Brian started reading partial sentences.
- **Better macOS mic permission guidance.** When a `NotAllowedError` fires after the user already toggled System Settings → Microphone, the error toast now tells them how to reset the cached TCC deny: `tccutil reset Microphone <bundle-id>` with the right ID for VS Code vs Cursor, plus a Cmd+Q reminder. Toggling System Settings on its own was never enough once the OS prompt had been dismissed once.

## 1.7.51

- **Drop the static `⚡ streaming…` banner.** It printed once at chunk start and just sat there forever — never updated, never animated, no signal value once the response itself was visible. The end-of-stream summary line (`→ ~N tokens · Ns`) carries the useful data; the banner was just noise above every turn. Stream output is now flush against the user's prompt with the summary trailing.

## 1.7.50

- **CLI first-run theme picker.** New users get an arrow-key picker on first launch with 6 palettes: dark, light, dark-cb / light-cb (colorblind-friendly red→blue/yellow swap on status), dark-ansi / light-ansi (16-color-only for older SSH, CI logs, screenreaders). Selection saved to `~/.bandit/config.json` with mode 0600. Returning users skip straight to the prompt.
- **`/theme` slash command** — list all themes with live previews, switch with `/theme <name>` (saved). Theme switching re-skins the entire CLI on the next render — `c.accent`/`c.green`/`c.red` etc. now read from a runtime palette, no call-site changes required.
- **Recap line at turn-end** — dim `✻ recap: "<your prompt>" → <first sentence of response>` printed before the next prompt. Heuristic, no extra LLM call. Strips thinking blocks + code fences before extracting the summary so it reflects what the user saw, not the model's hidden reasoning. Suppressed for trivial chit-chat.
- **`?` shortcuts overlay** — type `?` on its own line to pop a categorized list of slash commands and in-prompt chords. Workflow / Session / In-prompt sections, dim formatting. Footer hint updated to advertise it: `Ctrl+V paste image · ? for shortcuts · /help · @path`.

## 1.7.49

- **CLI built-in skills pack** — eight tweet-friendly workflow commands you can fire without writing skill files first:
  - `/init` — scans the repo and writes a BANDIT.md memory file (project name, stack, layout, build/test/run, conventions)
  - `/commit` — analyzes the staged diff, drafts a conventional-commit message, asks for approval before committing
  - `/review [focus]` — reviews staged changes (or branch vs main) against correctness/security/perf/tests rubrics, ends with 🟢/🟡/🔴 verdict
  - `/refactor <target>` — concrete refactor suggestions with before/after snippets, doesn't apply without permission
  - `/test <target>` — generates tests in the project's existing framework + style
  - `/explain <target>` — plain-English walk-through of a file or function
  - `/onboard` — generates a Markdown setup checklist for a new dev joining the repo
  - `/changelog [range]` — drafts release notes from git log, grouped by conventional-commit type
- **Status bar at prompt** got two new fields: cumulative session tokens (e.g. `~12.3K tok`) and the current git branch (cached + refreshed every 30s). Always visible above the input prompt.

## 1.7.48

- Republish: the v1.7.47 Marketplace upload timed out mid-flight. No code changes from 1.7.47 — same curl-allowlist + /usage subcommand additions, just a clean upload attempt.

## 1.7.47

- **`curl` and `wget` now allowed in `run_command`.** Skills that hit REST endpoints, webhooks, or status checks were forced to shell-out hacks because the allow-list explicitly excluded them as "too broad a blast radius." The `web_fetch` tool covers content retrieval but not custom headers, POST bodies, or form data — skills need real curl. Per-primary permission gates still prompt before each unique invocation.
- **`/usage` learned three subcommands.** `/usage` (no args) shows the full card; `/usage session` and `/usage weekly` drill into a single window; `/usage check` prints a one-line "where am I right now?" with green/yellow/red coloring and a ⚠ warning when any window is ≥ 90% full.

## 1.7.46

- **TTS playback actually works now.** The webview's Content Security Policy had no `media-src` directive, so `default-src 'none'` silently blocked the `<audio>` Blob URL and `audio.play()` rejected with a CSP error. Gateway was happy, TTS was synthesizing correctly, the bytes made it to the webview — the browser just refused to play them. Added `media-src 'self' blob: data:` to the CSP.
- **Audio playback failures are no longer silent.** The `audio.play()` catch used to assume autoplay policy and told users "click again." Now it surfaces the real error as a toast — next time a CSP or codec issue regresses we'll know immediately instead of staring at a dead button.
- **Listen pill toggles play/stop.** Clicking Listen on the message that's currently speaking stops playback. Clicking it on a different message stops the prior one and starts synthesizing the new one. No more overlapping Brian voices.

## 1.7.45

- **Listen button and auto-speak actually work now.** The webview was wiping `id` off every assistant message when `feedbackPromptEnabled` was false (a common preference since thumbs-up/down defaults off) — which then broke every feature that keyed off message id: the Listen button's render guard (`onSpeak && message.id`), the auto-speak playback routing (`playAudio` correlates audio to a message by id), and hover affordances. Removed the id-strip; `ChatMessage` already gates feedback UI on its own `showFeedbackButtons` prop (default false), so suppressing feedback didn't need this in the first place.

## 1.7.44

- **Terminal mode actually responds to the Activity Bar icon now.** The `banditStealth.useTerminal` setting was only checked in the `banditStealth.askBandit` command path, which VS Code doesn't invoke when you click the Activity Bar icon — the icon just resolves the webview directly. That meant `useTerminal: true` did nothing for icon-driven opens. The webview's `resolveWebviewView` + `onDidChangeVisibility` now honors the setting and fires `openInTerminal` when the view becomes visible, with a de-dupe so flipping between tabs doesn't respawn the terminal. The Alt+Shift+B keybinding continues to work as before.

## 1.7.43

- **CLI shows model reasoning as a clean prefix block.** Uses the gateway's structured `message.thinking` field — never parses `<think>` tag text, so there's zero risk of eating real content. Reasoning deltas buffer while the spinner is animating, flush as a single dim+italic block with a `⟡ reasoning` leader the moment real content starts flowing, then the `⚡ streaming…` banner and actual response follow. Works for turns that end on a tool call too (flushes on `llm_response`). Previously these deltas wrote straight to stdout during spinner animation and produced the garbled "⠇ pondering… are available." fragments on bandit-logic.

## 1.7.42

- **CLI hides `<think>` reasoning blocks mid-stream.** Qwen 3.6 / bandit-logic emits `<think>…</think>` inline with the response. Previously `consumeStreamChunk` only suppressed `<tool_call>` blocks, so thinking content bled raw onto the terminal (observed as fragmented output like "pondering… are available." between iterations). The stripper now handles multiple open/close tag pairs and buffers partial `<th` / `<thin` openers across chunk boundaries.
- **CLI streaming counter redesigned.** The live-updating status line that rendered below the cursor was landing in weird spots as the stream scrolled. Replaced with a static `⚡ streaming…` banner printed once when chunks start, plus a single `→ ~N tokens · Ns` summary line after the response completes. Clean, predictable, stays ABOVE the response in scrollback. Suppresses the summary for turns under 50 tokens to keep short prompts uncluttered.

## 1.7.41

- **Settings panel scrolls internally.** Account tab's stacked cards (profile / usage / voice / API key) were overflowing under the footer on narrow sidebars — the Clear/Save key buttons on the API key card got clipped. The panel is now height-capped to the viewport and the `__content` body scrolls within, so the header, tabs, and footer stay fixed while every card stays reachable. Scrollbar styled to match the panel chrome.
- **Listen button is findable now.** The speaker pill on assistant messages was rendered with a 15%-alpha border and 4%-alpha background — near-invisible on dark themes, easy to miss entirely. Default state now uses the accent-color palette (35% border, 8% fill) and lifts on hover for a clearer affordance.
- **Auto-speak now works on thinking-mode models.** Qwen 3.6 / bandit-logic responses ship with a hidden `<think>…</think>` block (often 500+ words) that the user never sees. The speakable-text extractor was stripping the *tags* but keeping their *content*, which pushed almost every turn over the 120-word auto-speak cap and silently suppressed playback. Now we strip `<think>` blocks (and bandit-reasoning fences) body-inclusive before the word count — a 10-word prose answer finally plays.
- **Auto-speak gates are no longer silent.** When auto-speak is ON but a precondition fails (wrong provider, missing API key), the webview now shows a toast explaining which gate blocked playback instead of silently doing nothing. Word-cap skips stay silent because those are the expected case for genuinely long responses.
- **Mic error on macOS explains the OS-level step.** `NotAllowedError` used to say "enable it in VS Code settings" — which isn't enough on macOS, because each editor (VS Code, Cursor) needs its own entry in System Settings → Privacy & Security → Microphone. The error now calls that out explicitly for Mac users and reminds them to restart the editor after flipping the OS toggle.

## 1.7.40

- Docs polish: stripped internal-infrastructure references from the README and CHANGELOG — plan-tier limits still listed, but details about how the backend differentiates specific keys or which physical GPU nodes run which models are no longer in shipped artifacts.

## 1.7.39

- Build fix: dropped the `./LICENSE` relative link from the README so `vsce package` stops erroring now that the extension no longer carries a `repository` URL (the source repo is private). Badge stays; click-through went away because a private-repo `./LICENSE` link couldn't resolve on Marketplace anyway.

## 1.7.38

- **Live token counter stays visible during streaming.** A `⚡ streaming · 4s · ~1.3K tokens` status line sits one row below the cursor while the model is generating, redrawing every 400ms. Previously the count disappeared the moment real chunks started flowing because the spinner (which carried the counter) had to stop to let the stream through. A dedicated `StreamFooter` now takes over at that handoff and clears itself when the response completes.
- **Conversational model switching.** New `switch_model` agent tool — when you ask the CLI something like "switch to bandit-logic" or "use qwen3.6:27b for the next one", the agent calls the tool directly and the REPL picks up the new model on your next prompt. No more being told "type `/model <name>` yourself" and then having to remember to do it.
- **CLI y/n hint now strips thinking blocks before deciding.** Qwen 3.6 / bandit-logic emits `<think>…</think>` reasoning blocks that never reach the user's terminal but DO land in the response that the detector scans. When the model internally thought "Should I introduce myself?" on a simple "who are you?" prompt, the hidden `?` + `should i` triggered a phantom `[y]/[n]` hint under a plain statement answer. Now the detector pre-strips `<think>…</think>` and ```bandit-reasoning``` fences before checking, so it only scans what the user actually saw.

## 1.7.37

- **CLI y/n hint no longer fires on rhetorical statements.** Dropped the too-permissive `\bcan i\b` and `\bmay i\b` patterns that triggered `[y]/[n]` prompts on reasoning-model phrases like "Can I summarize the changes?" — that's a statement of intent, not a yes/no prompt. Also skips the hint when the response ends inside a still-open code fence (e.g. a `curl` example with `?` in a query string). Extension is unchanged this release — CLI-only.

## 1.7.36

- **Voice finally has a discoverable home.** New Voice card in Settings → Account with in-UI toggles for read-aloud (auto-speak) and mic input — no more editing JSON settings. Cloud-gated at play-time.
- **"Listen" label on the speaker button.** The lone speaker icon on assistant messages was easy to miss; every message now shows a compact pill with a speaker icon + "Listen" text, flipping to "Speaking…" when playing.
- **Account & Usage modal tidy.** Plan name and status pill layout fixed — explicit flex gap so they no longer kiss.

## 1.7.35

- **CLI spinner shows a live token count while working.** A `~1.2K tokens` suffix appears next to the elapsed-seconds counter as the model streams, cumulative across every iteration of the turn. Suppressed under 100 tokens to avoid noise during the first half-second. Extension is unchanged this release — CLI-only feature.

## 1.7.34

- **Auto-context no longer fishes the workspace for keyword-matching source files.** The old behavior scored every file in the workspace index against prompt tokens and pre-attached up to 3 matches — e.g. "update the api controllers" auto-attached `FileController.cs` + `HealthController.cs` before the model saw your prompt, eating 15+ KB per turn. Stripped the scoring loop entirely. When the toggle is on, auto-context now attaches only: (a) the **active editor file** if you have one open, and (b) any **explicit file paths** you type in your prompt (e.g. `src/foo.ts`). Project memory files (BANDIT.md / CLAUDE.md) still inject on every turn via their own path.
- **Default changed to OFF.** Toggle in the composer or set `banditStealth.autoContextEnabled` to opt in.

## 1.7.33

- **Auto-context toggle is now persisted.** New `banditStealth.autoContextEnabled` setting (default `true`, scoped globally). Flipping the toggle in the composer writes the config and survives webview reloads, window restarts, and new workspaces — no more silent re-enable.
- Marketing polish on the README: tighter "independent shop" framing, dropped infrastructure-specific details from the model table, and relocated voice out of the headline bullets since it requires the cloud provider.

## 1.7.32

- **CLI @-picker no longer stacks ghost copies.** Arrow-key navigation used to leave a fresh copy of the picker list under the previous one each keystroke (save/restore cursor anchoring broke once the list scrolled). Switched to explicit line-count tracking — redraw walks up N lines and erases each.
- **IDE @-picker now finds folders properly.** Prior behavior derived folders only from ancestors of matching files, so typing `@src` couldn't find `src/` unless a file inside it also contained "src" in its name. Added a depth-capped directory enumeration (≤4 levels, ≤400 dirs) that matches folder names independently. Empty-query `@` now also surfaces top-level workspace folders.

## 1.7.31

- **Click any tool card to open full IN/OUT in the editor.** Bash run cards and completed timeline rows in chat are now clickable — opens a markdown tab with the command, full output (up to 64 KB), duration, and status. Keyboard-accessible via Enter/Space when focused. Caches the last 200 tool calls per session.

## 1.7.30

- Re-publish aligned with gateway chart 0.7.89 so the extension and the cloud endpoints ship together. No functional changes vs 1.7.29.

## 1.7.29

- CLI: `/plan <goal>` now offers a run-now `y/N` — approve and the goal is queued for the tool loop.
- CLI: dropped the dead `X-Api-Key` header from `/usage` (gateway only reads `Authorization: Bearer`).
- README: added a slash-command quick reference and an **Account & Usage** section so the new 1.7.27 cloud features are actually discoverable.

## 1.7.28

- New Marketplace tagline: "Free, local-first coding agent for VS Code."
- Added `AI`, `Chat`, `Programming Languages`, `Machine Learning` categories so search surfaces Bandit on the obvious queries.
- README: removed the duplicate inline logo, added a "we're not Big AI — we're a guy in a basement" section.

## 1.7.27

- **Account & Usage modal.** Settings → Account → *View usage* shows your 5-hour session + 7-day weekly rolling counters with reset countdowns.
- **Rate-limit toast.** 429s from the gateway now render a friendly toast with a "View usage" deep link instead of the generic error toast.
- **CLI `/usage` slash command.** Colored meters + reset countdowns, cloud-only.
- Gateway side (0.7.88): `/api/stealth/account/usage`, per-key rolling windows, and 429 enforcement on `/completions` with `Retry-After` + `X-RateLimit-Reset` headers.

## 1.7.26

- Approval queue above the composer — one card at a time, placeholder in the transcript — so a flood of gated tool calls doesn't bury your chat history.

## 1.7.25

- Claude-style approval card: 4 stacked choices (once / session / always / deny), numbered keyboard shortcuts (1-4), rich "what's about to happen" details for every gated tool call.
- Persistent "notes" textarea under every card — type a reason, hit `Cmd+Enter`, and the denial includes your message.

## 1.7.24

- `banditStealth.useTerminal` setting: Activity Bar icon and `Alt+Shift+B` open the CLI in VS Code's integrated terminal instead of the chat panel.
- README rewrite with a real model comparison table and voice/terminal sections.

## 1.7.23

- Text-to-speech on every assistant response (Brian voice through the Bandit gateway) with smart text extraction — code blocks, diffs, and tool-call markup are stripped, so Bandit reads the summary, not the diff.
- Microphone button in the composer for voice prompts (opt-in via `banditStealth.voice.micEnabled`).

## 1.7.22

- Real interactive `@`-mention picker (both IDE and CLI): arrow-key nav, folder drill, Tab/Enter to select, Esc to cancel.
- Build-artifact filter in the IDE picker — no more `.next/`, `node_modules/`, or `obj/` pollution in the file list.

---

Older releases pre-date this CHANGELOG. The source repo is currently private; email [team@burtson.ai](mailto:team@burtson.ai) for release-history questions.
