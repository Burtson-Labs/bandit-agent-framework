# Changelog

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
