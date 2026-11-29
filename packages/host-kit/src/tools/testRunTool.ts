/**
 * test_run — the highest-leverage missing tool flagged in Bandit's
 * 2026-05-10 self-eval. Closes the round-trip where the agent has to
 * guess the test framework and shell out via raw run_command, fish
 * through the output, and report fuzzily. Instead:
 *
 *   1. Auto-detect the framework from workspace files (vitest, jest,
 *      pytest, go, cargo, dotnet, R testthat, Julia, a Makefile `test`
 *      target, npm-script fallback).
 *   2. Run the appropriate command (with an optional `pattern` to
 *      scope to specific tests / files).
 *   3. Parse the output into a tight summary: framework, cwd,
 *      `N passed, M failed`, the first few failure messages.
 *
 * Why a dedicated tool rather than "tell the model to run pnpm test":
 * (a) detection is opinionated, doing it once is cheaper than the model
 *     guessing; (b) parsed output keeps tool-result size bounded so big
 *     suites don't flood the context with 5000 lines of pass logs;
 *     (c) the model gets a deterministic shape to react to, making
 *     fix-it loops actually closeable.
 */

import type { AgentTool, ToolResult, ToolExecutionContext } from '@burtson-labs/agent-core';

export type TestFramework =
  | 'vitest'
  | 'jest'
  | 'pytest'
  | 'go'
  | 'cargo'
  | 'dotnet'
  | 'rscript'
  | 'julia'
  | 'make'
  | 'npm-script';

const FRAMEWORK_NAMES = 'vitest, jest, pytest, go, cargo, dotnet, rscript, julia, make, npm-script';

/**
 * How an R project's tests are started, most specific first: its own runner
 * script, the testthat convention file, or the bare tests/testthat folder.
 */
export type RTestEntry = 'tests/run_tests.R' | 'tests/testthat.R' | 'testthat-dir';

export interface TestTarget {
  framework: TestFramework;
  /** Only for `rscript`: which entry point was found. */
  rEntry?: RTestEntry;
}

const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_FAILURE_SNIPPETS = 8;

/**
 * Detect the test framework by inspecting the workspace at `cwd`. Tries
 * config files first, then dependency lookups, finally falls back to a
 * generic `npm test` script if one exists. Returns `null` if nothing
 * looks runnable — the tool surfaces a clear "I don't know how to test
 * this" message rather than blindly running `npm test` and hanging.
 */
export async function detectTestFramework(
  ctx: ToolExecutionContext,
  cwd: string
): Promise<TestFramework | null> {
  return (await detectTestTarget(ctx, cwd))?.framework ?? null;
}

/** detectTestFramework plus the entry point details buildTestCommand needs. */
export async function detectTestTarget(
  ctx: ToolExecutionContext,
  cwd: string
): Promise<TestTarget | null> {
  // Read package.json once — used by vitest/jest detection AND by the
  // npm-script fallback. Tolerate JSON parse errors silently; some
  // monorepo roots have package.json with comments / pragma lines.
  let pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | undefined;
  try {
    const raw = await ctx.readFile(`${cwd}/package.json`);
    pkg = JSON.parse(raw);
  } catch {
    // No package.json or invalid — that's fine, try the non-JS frameworks.
  }

  // ── JS/TS frameworks (vitest first since it's strict superset of
  // jest's matcher API on this codebase and more common in 2026) ────
  if (pkg) {
    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    if (allDeps.vitest) return { framework: 'vitest' };
    if (allDeps.jest || allDeps['ts-jest']) return { framework: 'jest' };
  }
  // Config-file probes for the (rare) case of zero-dep test setups.
  for (const candidate of ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mjs']) {
    if (await fileExists(ctx, `${cwd}/${candidate}`)) return { framework: 'vitest' };
  }
  for (const candidate of ['jest.config.ts', 'jest.config.js', 'jest.config.mjs']) {
    if (await fileExists(ctx, `${cwd}/${candidate}`)) return { framework: 'jest' };
  }

  // ── Python ──────────────────────────────────────────────────────────
  if (
    (await fileExists(ctx, `${cwd}/pytest.ini`)) ||
    (await fileExists(ctx, `${cwd}/pyproject.toml`)) ||
    (await fileExists(ctx, `${cwd}/setup.cfg`))
  ) {
    return { framework: 'pytest' };
  }

  // ── Go ──────────────────────────────────────────────────────────────
  if (await fileExists(ctx, `${cwd}/go.mod`)) return { framework: 'go' };

  // ── Rust ────────────────────────────────────────────────────────────
  if (await fileExists(ctx, `${cwd}/Cargo.toml`)) return { framework: 'cargo' };

  // ── .NET — sln OR any csproj at the root ───────────────────────────
  if (await hasFileMatching(ctx, cwd, '*.sln')) return { framework: 'dotnet' };
  if (await hasFileMatching(ctx, cwd, '*.csproj')) return { framework: 'dotnet' };

  // ── R: the project's runner script, testthat's convention file, or a
  // bare tests/testthat folder ───────────────────────────────────────
  if (await fileExists(ctx, `${cwd}/tests/run_tests.R`)) return { framework: 'rscript', rEntry: 'tests/run_tests.R' };
  if (await fileExists(ctx, `${cwd}/tests/testthat.R`)) return { framework: 'rscript', rEntry: 'tests/testthat.R' };
  if (await hasFileMatching(ctx, cwd, 'tests/testthat/*.R')) return { framework: 'rscript', rEntry: 'testthat-dir' };

  // ── Julia ───────────────────────────────────────────────────────────
  if (await fileExists(ctx, `${cwd}/test/runtests.jl`)) return { framework: 'julia' };

  // ── A Makefile with a `test` target ─────────────────────────────────
  for (const candidate of ['Makefile', 'makefile', 'GNUmakefile']) {
    const text = await readText(ctx, `${cwd}/${candidate}`);
    if (text != null && /^test\s*:(?!=)/m.test(text)) return { framework: 'make' };
  }

  // ── Python with no config file, but a tests/ or test/ folder of
  // pytest-style files ─────────────────────────────────────────────────
  for (const dir of ['tests', 'test']) {
    for (const glob of [`${dir}/**/test_*.py`, `${dir}/**/*_test.py`]) {
      if (await hasFileMatching(ctx, cwd, glob)) return { framework: 'pytest' };
    }
  }

  // ── Generic npm-script fallback ─────────────────────────────────────
  if (pkg?.scripts?.test) return { framework: 'npm-script' };

  return null;
}

/**
 * Build the command + args for a given framework. `pattern` is the
 * user-supplied test name / file filter. Each framework's filter flag
 * is different — handled here so the agent doesn't have to know.
 */
export function buildTestCommand(framework: TestFramework, pattern?: string, rEntry?: RTestEntry): { cmd: string; args: string[] } {
  switch (framework) {
    case 'vitest':
      // `vitest run` is non-watch; --reporter=default produces the
      // summary line we parse. `pnpm test` would also work in
      // workspaces that wrap vitest, but invoking vitest directly is
      // more deterministic and avoids the workspace's prepush hooks.
      return { cmd: 'npx', args: ['vitest', 'run', ...(pattern ? [pattern] : [])] };
    case 'jest':
      return { cmd: 'npx', args: ['jest', '--ci', ...(pattern ? [pattern] : [])] };
    case 'pytest':
      // -q for short output; pytest's default is too verbose to fit
      // a useful failure list inside MAX_OUTPUT_BYTES.
      return { cmd: 'pytest', args: ['-q', ...(pattern ? ['-k', pattern] : [])] };
    case 'go':
      // `./...` recurses; pattern goes as `-run` regex.
      return { cmd: 'go', args: ['test', ...(pattern ? ['-run', pattern] : []), './...'] };
    case 'cargo':
      return { cmd: 'cargo', args: ['test', ...(pattern ? [pattern] : [])] };
    case 'dotnet':
      return { cmd: 'dotnet', args: ['test', '--nologo', '--verbosity', 'quiet', ...(pattern ? ['--filter', pattern] : [])] };
    case 'rscript':
      // A runner script decides its own filtering, so the pattern only
      // reaches testthat when Bandit calls test_dir itself.
      if (rEntry === 'tests/run_tests.R' || rEntry === 'tests/testthat.R') return { cmd: 'Rscript', args: [rEntry] };
      return {
        cmd: 'Rscript',
        args: ['-e', pattern ? `testthat::test_dir('tests/testthat', filter = '${pattern.replace(/['\\]/g, '')}')` : "testthat::test_dir('tests/testthat')"]
      };
    case 'julia':
      // Pkg's runtests.jl has no standard filter; the pattern is ignored.
      return { cmd: 'julia', args: ['--project=.', 'test/runtests.jl'] };
    case 'make':
      // Whatever the Makefile's `test` target runs; no standard filter.
      return { cmd: 'make', args: ['test'] };
    case 'npm-script':
      // Generic fallback: respect the project's own `test` script.
      // Pattern isn't standardized for `npm test`, so we ignore it
      // and tell the agent to use a framework-specific override
      // if needed.
      return { cmd: 'npm', args: ['test', '--silent'] };
  }
}

/**
 * Parse stdout+stderr from a test run into a structured summary. We
 * extract the `N passed, M failed` headline plus the first few
 * failure snippets. Best-effort per framework — when parsing fails,
 * we fall back to "(unable to parse summary, see raw output)" and
 * the agent still gets the raw text.
 */
export interface ParsedTestSummary {
  passed?: number;
  failed?: number;
  skipped?: number;
  /** Brief one-line description of each failed test (first MAX_FAILURE_SNIPPETS). */
  failureNames: string[];
}

export function parseTestOutput(framework: TestFramework, stdout: string, stderr: string): ParsedTestSummary {
  const combined = `${stdout}\n${stderr}`;
  const result: ParsedTestSummary = { failureNames: [] };

  // vitest: `Tests  N passed (N)` or `Tests  M failed | N passed (N+M)`
  if (framework === 'vitest') {
    const m = combined.match(/Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed(?:\s*\|\s*(\d+)\s+skipped)?\s*\((\d+)\)/);
    if (m) {
      result.failed = m[1] ? parseInt(m[1], 10) : 0;
      result.passed = parseInt(m[2], 10);
      result.skipped = m[3] ? parseInt(m[3], 10) : 0;
    }
    // Failure rows look like `FAIL  test/foo.test.ts > nested > test name`.
    const fails = [...combined.matchAll(/FAIL\s+(.+?)(?:\n|$)/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
  }

  // jest: `Tests:       N passed, M failed, K total`
  if (framework === 'jest') {
    const m = combined.match(/Tests:\s+(?:(\d+)\s+failed,\s+)?(\d+)\s+passed,\s+(\d+)\s+total/);
    if (m) {
      result.failed = m[1] ? parseInt(m[1], 10) : 0;
      result.passed = parseInt(m[2], 10);
    }
    const fails = [...combined.matchAll(/●\s+(.+?)(?:\n|$)/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
  }

  // pytest: `N failed, M passed in T.Ts` or `M passed in T.Ts`
  if (framework === 'pytest') {
    const m = combined.match(/(?:(\d+)\s+failed[,\s])?\s*(\d+)\s+passed(?:[,\s]+(\d+)\s+skipped)?\s+in\s+[\d.]+s/);
    if (m) {
      result.failed = m[1] ? parseInt(m[1], 10) : 0;
      result.passed = parseInt(m[2], 10);
      result.skipped = m[3] ? parseInt(m[3], 10) : 0;
    }
    // pytest's failed-list lines look like `FAILED path::testname` or
    // `FAILED path::testname - <reason>`. The `::` separator is the
    // marker — without it we end up matching the `FAILED` token in the
    // dashed summary banner (e.g. `======== 1 failed ...`) and capture
    // `========` as the "failure name."
    const fails = [...combined.matchAll(/FAILED\s+(\S+::\S+)/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
  }

  // go: `--- FAIL: TestName` rows; summary is `ok` per package.
  if (framework === 'go') {
    const fails = [...combined.matchAll(/---\s+FAIL:\s+(\S+)/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
    result.failed = result.failureNames.length;
    // `PASS: TestName` lines, optionally with subtests.
    const passes = [...combined.matchAll(/---\s+PASS:\s+/g)];
    result.passed = passes.length;
  }

  // cargo: `test result: FAILED. N passed; M failed; ...` or `ok. N passed`.
  if (framework === 'cargo') {
    const m = combined.match(/test result:\s+(?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed(?:;\s+(\d+)\s+ignored)?/);
    if (m) {
      result.passed = parseInt(m[1], 10);
      result.failed = parseInt(m[2], 10);
      result.skipped = m[3] ? parseInt(m[3], 10) : 0;
    }
    const fails = [...combined.matchAll(/test\s+(\S+)\s+\.\.\.\s+FAILED/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
  }

  // dotnet: `Passed!  - Failed:     M, Passed:     N, ...`
  if (framework === 'dotnet') {
    const m = combined.match(/Failed:\s+(\d+),\s+Passed:\s+(\d+)(?:,\s+Skipped:\s+(\d+))?/);
    if (m) {
      result.failed = parseInt(m[1], 10);
      result.passed = parseInt(m[2], 10);
      result.skipped = m[3] ? parseInt(m[3], 10) : 0;
    }
    const fails = [...combined.matchAll(/Failed\s+(\S+)/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
  }

  // R testthat: `[ FAIL 1 | WARN 0 | SKIP 2 | PASS 12 ]`, failures as
  // `── Failure (test-x.R:12): name ───` / `── Error (test-x.R:3): name ───`.
  if (framework === 'rscript') {
    const all = [...combined.matchAll(/\[\s*FAIL\s+(\d+)\s*\|\s*WARN\s+\d+\s*\|\s*SKIP\s+(\d+)\s*\|\s*PASS\s+(\d+)\s*\]/g)];
    const m = all[all.length - 1];
    if (m) {
      result.failed = parseInt(m[1], 10);
      result.skipped = parseInt(m[2], 10);
      result.passed = parseInt(m[3], 10);
    }
    const fails = [...combined.matchAll(/──\s+(?:Failure|Error)\s+\(([^)]*)\):\s*(.+?)\s*─*\s*$/gm)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => `${m2[1].trim()}: ${m2[2].trim()}`);
  }

  // Julia: a `Test Summary: | Pass  Fail  Error  Total` header (columns
  // appear only when non-zero) over a row of counts; `Test Failed at
  // file:line` / `Error During Test at file:line` per failure.
  if (framework === 'julia') {
    const lines = combined.split(/\r?\n/);
    const headerAt = lines.findIndex((l) => /^\s*Test Summary:\s*\|/.test(l));
    if (headerAt >= 0 && lines[headerAt + 1]) {
      const columns = lines[headerAt].split('|')[1].trim().split(/\s+/);
      const counts = (lines[headerAt + 1].split('|')[1] ?? '').trim().split(/\s+/);
      const value = (name: string): number | undefined => {
        const i = columns.indexOf(name);
        const n = i >= 0 ? parseInt(counts[i] ?? '', 10) : NaN;
        return Number.isNaN(n) ? undefined : n;
      };
      const pass = value('Pass');
      const fail = value('Fail');
      const error = value('Error');
      const broken = value('Broken');
      if (pass != null || fail != null || error != null) {
        result.passed = pass ?? 0;
        result.failed = (fail ?? 0) + (error ?? 0);
        result.skipped = broken ?? 0;
      }
    }
    const fails = [...combined.matchAll(/(?:Test Failed|Error During Test) at\s+(\S+)/g)];
    result.failureNames = fails.slice(0, MAX_FAILURE_SNIPPETS).map((m2) => m2[1].trim());
  }

  // make: the target runs whatever it runs — no parser.

  // npm-script: no standard parser — we don't know which framework the
  // user's `test` script wraps. Leave the summary blank; the agent reads
  // the raw output. (If the project wires a real framework, the
  // dedicated branch above already caught it.)

  return result;
}

/**
 * The agent-facing tool.
 */
export function buildTestRunTool(): AgentTool {
  return {
    name: 'test_run',
    description:
      'Run the project\'s test suite and report a parsed summary. Auto-detects the framework (vitest, jest, pytest, go test, cargo test, dotnet test, R testthat via Rscript, Julia test/runtests.jl, a Makefile `test` target, or the package.json `test` script). Use this after editing code to verify nothing broke — the result tells you exactly how many tests passed/failed and which failed by name, so you can react without re-reading thousands of lines of test output. Pass `pattern` to scope to specific tests when iterating on a fix. Pass `cwd` for monorepos where the framework lives in a subdirectory (e.g. `packages/agent-core`).',
    parameters: [
      { name: 'pattern', description: 'Optional test name / file filter. Each framework maps it to its native flag (vitest/cargo/jest/dotnet: positional; pytest: -k; go: -run regex; rscript: testthat filter when Bandit runs tests/testthat directly). Skipped for julia, make and npm-script.', required: false },
      { name: 'cwd', description: 'Optional subdirectory of the workspace to run in. Defaults to the workspace root. Useful in monorepos to scope to one package.', required: false },
      { name: 'framework', description: `Optional override when auto-detection picks the wrong one (e.g. monorepos with both jest and vitest). Must be one of: ${FRAMEWORK_NAMES}.`, required: false }
    ],
    async execute(params: Record<string, string>, ctx: ToolExecutionContext): Promise<ToolResult> {
      const cwd = params.cwd?.trim()
        ? resolveCwd(ctx.workspaceRoot, params.cwd.trim())
        : ctx.workspaceRoot;

      const forced = (params.framework?.trim() || undefined) as TestFramework | undefined;
      const detected = !forced || forced === 'rscript' ? await detectTestTarget(ctx, cwd) : null;
      const framework = forced ?? detected?.framework;
      if (!framework) {
        return {
          output:
            `Could not detect a test framework in ${displayCwd(cwd, ctx.workspaceRoot)}. ` +
            `No vitest/jest/pytest config, Cargo.toml, go.mod, *.csproj/sln, R tests (tests/run_tests.R, tests/testthat), ` +
            `Julia test/runtests.jl, Makefile \`test\` target or tests/test_*.py found, and no \`test\` script in package.json. ` +
            `If a framework is present, pass it via the \`framework\` parameter (one of: ${FRAMEWORK_NAMES}).`,
          isError: true
        };
      }

      const rEntry = detected?.framework === 'rscript' ? detected.rEntry : undefined;
      const { cmd, args } = buildTestCommand(framework, params.pattern?.trim() || undefined, rEntry);
      const run = await ctx.runCommand(cmd, args, cwd);
      const stdout = truncate(run.stdout, MAX_OUTPUT_BYTES);
      const stderr = truncate(run.stderr, MAX_OUTPUT_BYTES);
      const summary = parseTestOutput(framework, stdout, stderr);

      const lines: string[] = [];
      const cwdLabel = displayCwd(cwd, ctx.workspaceRoot);
      const status = run.exitCode === 0 ? 'PASS' : 'FAIL';
      lines.push(`${status} · ${framework} in ${cwdLabel}`);
      if (summary.passed != null || summary.failed != null) {
        const parts: string[] = [];
        if (summary.passed != null) parts.push(`${summary.passed} passed`);
        if (summary.failed != null && summary.failed > 0) parts.push(`${summary.failed} failed`);
        if (summary.skipped != null && summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
        lines.push(parts.join(', '));
      }
      if (summary.failureNames.length > 0) {
        lines.push('');
        lines.push('Failures:');
        for (const name of summary.failureNames) lines.push(`  - ${name}`);
      }
      // Always tail the raw output (truncated) so the agent has the
      // actual stack/diagnostic when summary parsing missed something.
      // Cap the appended raw block tightly — the parsed summary is the
      // primary product; raw text is the fallback.
      const rawTail = (stdout + (stderr ? `\n[stderr]\n${stderr}` : '')).slice(-4 * 1024);
      lines.push('');
      lines.push('--- raw output (tail) ---');
      lines.push(rawTail);

      return {
        output: lines.join('\n'),
        // Non-zero exit OR any failed-count from parsed summary marks it
        // as an error so the loop's existing tool-error handling kicks in
        // (e.g. the model knows to fix-then-retry rather than treat the
        // tool call as a clean success).
        isError: run.exitCode !== 0 || (summary.failed != null && summary.failed > 0)
      };
    }
  };
}

// ── helpers ────────────────────────────────────────────────────────────

async function fileExists(ctx: ToolExecutionContext, absPath: string): Promise<boolean> {
  try {
    await ctx.readFile(absPath);
    return true;
  } catch {
    return false;
  }
}

async function readText(ctx: ToolExecutionContext, absPath: string): Promise<string | null> {
  try {
    return await ctx.readFile(absPath);
  } catch {
    return null;
  }
}

async function hasFileMatching(ctx: ToolExecutionContext, cwd: string, glob: string): Promise<boolean> {
  try {
    const matches = await ctx.listFiles(glob, cwd);
    return matches.length > 0;
  } catch {
    return false;
  }
}

function resolveCwd(workspaceRoot: string, cwd: string): string {
  if (cwd.startsWith('/')) return cwd;
  return `${workspaceRoot}/${cwd}`.replace(/\/+/g, '/');
}

function displayCwd(absolute: string, workspaceRoot: string): string {
  if (absolute === workspaceRoot) return '.';
  if (absolute.startsWith(workspaceRoot + '/')) return absolute.slice(workspaceRoot.length + 1);
  return absolute;
}

function truncate(text: string, max: number): string {
  if (!text) return '';
  if (text.length <= max) return text;
  return text.slice(0, max) + '\n… (truncated)';
}
