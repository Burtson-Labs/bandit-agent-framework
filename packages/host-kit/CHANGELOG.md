# Changelog

## Unreleased

- **Windows: `.bandit/.gitignore` is written.** Up to 0.4.98 it never was, so turn logs and checkpoints, which hold prompts and parts of files, showed in `git status` and could be committed. A recursive `mkdir` names the folder it made as `\\?\W:\...`; `mkdirInProjectBandit` and `mkdirInProjectBanditSync` compared that with the plain path. They now compare without the `\\?\`, `\\.\` and `\\?\UNC\` prefixes, whatever the slashes, the letter case or a trailing separator. On Windows the first use of a project in a session also adds the file when it is missing. A file that exists is kept, an empty one too; a deleted one comes back in the next session. Logs that are already in git stay there: `git ls-files .bandit` shows them.
- **`.bandit/.gitignore` is not written through a link**, on any system: nothing is written when `.bandit` is a link or junction, or when anything named `.gitignore` is there. `ensureProjectGitignore` follows the same rule.
- **`.bandit/.gitignore` covers more per-user files:** `tool-details/` (the extension's copy of each tool call, with its input and up to 64 KB of output), `active-turns/`, `plans/`, `agent-report.json`, `embeddings.json`, `workspace-index-v1.json`, `migration-preview/` and unfinished `*.tmp` files. The new folder and file names count at the top of `.bandit` only. What a team shares stays out of the list: settings, skills, memory, specs, evals. So does `mcp-servers.json`, which can hold access tokens: look before you commit it. Files that are already in git stay there.
- **A project with the old list gets the new one**, the first time Bandit is used there in a session, and only when `.bandit/.gitignore` is byte for byte what an older version wrote, or that text with Windows line ends, as Git for Windows checks it out (the new list then has them too). A file that someone edited or emptied stays as it is, and so does a link or a read-only file: add the new lines yourself. If the file is in git, it shows as changed.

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
