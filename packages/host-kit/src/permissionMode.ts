/**
 * Permission mode — how much Bandit is allowed to do without stopping to ask.
 *
 *   plan       Read-only. Reads, searches, and read-only shell (`git diff`,
 *              `ls`, `grep`) run unprompted; every edit, write, mutating
 *              command, delete, and network-write is DENIED — not queued for a
 *              prompt, denied outright — so the model presents a plan instead
 *              of acting. Leaving plan mode is the user's explicit approval.
 *   ask        Every non-allowlisted call prompts. The default until 2026-12-18.
 *   auto       (default) `routine` calls run unprompted; `elevated` and
 *              `critical` still prompt (a host may put a reviewer in front of
 *              the prompt). This is the mode meant for "let it work while I
 *              watch", and since 2026-12-18 the mode a fresh install starts in.
 *   dangerous  Everything runs unprompted. For CI and sandboxes.
 *
 * The default moved from `ask` to `auto` because two weeks of approval prompts
 * (143 of them) were mostly routine in-workspace work the person had asked
 * for; the cards that mattered were pushes, deletes and credential reads, and
 * those are the critical floor, which auto mode asks about exactly as `ask`
 * does. The default applies only where nobody chose: a flag, an environment
 * variable, a settings file or a managed policy that names a mode still wins,
 * and a managed policy may also cap the mode (`maxMode`) so a device cannot be
 * widened past what the organization allows.
 *
 * The floor: **`critical` never auto-approves in `auto` mode.** Deletes,
 * writes outside the workspace, force-push, global installs, credential paths
 * and egress always require an explicit answer. That is the whole reason `auto`
 * is a different mode from `dangerous` rather than a softer setting on the same
 * dial — a mode whose exceptions are configurable is a bypass with extra steps.
 *
 * `plan` is the mirror image: instead of a floor on what auto-approves, it's a
 * ceiling on what runs at all. Its boundary is `risk.readOnly`, which is
 * strictly narrower than the `routine` tier — an in-workspace edit is `routine`
 * (auto runs it) but not read-only (plan blocks it). "Deny, don't prompt" is
 * the whole point: a plan-mode prompt would just be an interruption the user
 * clicks through, defeating the "research first, act later" boundary.
 *
 * `dangerous` has no floor, by design and by name. If someone needs an
 * unattended full-access run, they should have to type a word that tells them
 * what they are doing; the failure mode we are avoiding is a user reaching for
 * "auto" in a blog post and getting "no confirmation for anything."
 *
 * The shift+tab cycle (both hosts) rotates ask → auto → plan → ask. `dangerous`
 * is NOT in the cycle — it stays an env/settings-only deliberate act.
 */
import type { RiskAssessment, RiskTier } from './riskTiers';

export type PermissionMode = 'plan' | 'ask' | 'auto' | 'dangerous';

export const PERMISSION_MODES: readonly PermissionMode[] = ['plan', 'ask', 'auto', 'dangerous'] as const;

/**
 * The mode a session runs in when nothing chose one: no runtime override, no
 * environment variable, no `permissions.mode` in a settings file and no
 * managed-policy default. `auto` since 2026-12-18 (host-kit 0.4.98); `ask`
 * before. Hosts show a one-time notice when a session starts in this default
 * after the upgrade.
 */
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'auto';

/**
 * Narrow → wide. The order every "stricter wins" comparison uses: an
 * untrusted workspace may move the mode left, never right; a managed policy's
 * `maxMode` is a point on this line that a request may not pass.
 */
export const PERMISSION_MODE_RANK: Readonly<Record<PermissionMode, number>> = {
  plan: 0,
  ask: 1,
  auto: 2,
  dangerous: 3
};

/** True when `a` lets Bandit do more without asking than `b` does. */
export function widerPermissionMode(a: PermissionMode, b: PermissionMode): boolean {
  return PERMISSION_MODE_RANK[a] > PERMISSION_MODE_RANK[b];
}

/**
 * A managed policy's view of the mode (`agent.permissionMode` and
 * `agent.maxPermissionMode` in the Stealth policy; `agent.requireApproval:
 * true` is read by hosts as `maxMode: 'ask'`). Both are optional and
 * independent: a `defaultMode` only fills the gap when nobody chose, a
 * `maxMode` lowers whatever was chosen. Strings, not `PermissionMode`, so a
 * host can pass what the policy file says and let an unknown value be ignored
 * here rather than failing the whole policy for a key an old build did not know.
 */
export interface PermissionModePolicy {
  defaultMode?: string;
  maxMode?: string;
}

/**
 * The subset of modes the shift+tab UI rotates through, in cycle order.
 * `dangerous` is deliberately excluded — reaching a full bypass should require
 * typing an env var / settings value, not a keypress in a cycle.
 */
export const CYCLE_MODES: readonly PermissionMode[] = ['ask', 'auto', 'plan'] as const;

/**
 * The next mode when the user presses shift+tab. Rotates within CYCLE_MODES;
 * a current mode that isn't in the cycle (e.g. `dangerous`) lands back at the
 * cycle's start so the key always does something predictable. With a managed
 * `maxMode`, the modes above it are skipped, so the key never offers a mode
 * the policy would lower again (a cycle of one mode returns that mode).
 */
export function nextCycleMode(current: PermissionMode, maxMode?: PermissionMode): PermissionMode {
  const allowed = maxMode ? CYCLE_MODES.filter((m) => !widerPermissionMode(m, maxMode)) : CYCLE_MODES;
  const cycle = allowed.length > 0 ? allowed : (['plan'] as const);
  const idx = cycle.indexOf(current);
  if (idx === -1) return cycle[0];
  return cycle[(idx + 1) % cycle.length];
}

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value);
}

export interface ResolveModeInput {
  /** `permissions.mode` from .bandit/settings.json. */
  settingsMode?: string;
  /** Runtime override — a `--auto` flag or a `/auto` toggle. Wins over config. */
  override?: PermissionMode;
  /** Process env. Injectable for tests. */
  env?: Record<string, string | undefined>;
  /**
   * The managed policy's default and ceiling. The default is used only when
   * override, env and settings are all silent; the ceiling lowers any result,
   * the override included — an organization's limit is not something a
   * keypress steps over. A host that settles policy in a watch mode (the CLI's
   * `cli.mode: watch`) passes no `maxMode` and reads `wouldClamp` instead.
   */
  policy?: PermissionModePolicy;
}

export interface ResolvedMode {
  mode: PermissionMode;
  /**
   * Where the mode came from, for the status line and `/permissions`.
   * `policy` = the managed policy's default filled the gap; `default` = the
   * product default. A clamp keeps the source of the request it lowered.
   */
  source: 'override' | 'env' | 'settings' | 'policy' | 'default';
  /** Set when a deprecated input was used; hosts print this once at startup. */
  deprecation?: string;
  /**
   * Set when the managed `maxMode` lowered the request: what was asked for
   * and the ceiling it met. Hosts say so once ("the organization's policy
   * allows at most ask"), so a lowered `--auto` is visible as policy, not as a
   * broken flag.
   */
  clamped?: { requested: PermissionMode; max: PermissionMode };
}

/**
 * The mode a `maxMode` ceiling would lower `mode` to, or null when it would
 * not. For hosts that record a policy's effect before enforcing it.
 */
export function clampPermissionMode(mode: PermissionMode, maxMode: string | undefined): PermissionMode | null {
  const max = maxMode?.trim().toLowerCase();
  if (!max || !isPermissionMode(max)) return null;
  return widerPermissionMode(mode, max) ? max : null;
}

/**
 * Resolve the effective mode. Precedence: runtime override > env > settings >
 * managed-policy default > product default (`DEFAULT_PERMISSION_MODE`), then
 * the managed-policy ceiling over the result.
 *
 * `BANDIT_AUTO_APPROVE=1` predates this module and meant "skip the permission
 * policy entirely" — a full bypass. It keeps that meaning and maps to
 * `dangerous`, with a deprecation notice. Quietly re-pointing it at `auto`
 * would have been the friendlier-looking choice and the wrong one: every
 * existing CI job using it would start prompting for `elevated` calls, and a
 * non-interactive prompt denies, so pipelines would fail in a way that looks
 * like a Bandit bug rather than a config change.
 *
 * An invalid explicit value (a typo in the env or the settings file) falls
 * back to `ask`, not to the product default: a broken attempt to choose is
 * not a reason to run anything unprompted.
 */
export function resolvePermissionMode(input: ResolveModeInput = {}): ResolvedMode {
  const resolved = resolveRequestedMode(input);
  const lowered = clampPermissionMode(resolved.mode, input.policy?.maxMode);
  if (lowered === null) return resolved;
  return {
    ...resolved,
    mode: lowered,
    clamped: { requested: resolved.mode, max: lowered }
  };
}

function resolveRequestedMode(input: ResolveModeInput): ResolvedMode {
  const env = input.env ?? process.env;

  if (input.override) {
    return { mode: input.override, source: 'override' };
  }

  const explicit = env.BANDIT_PERMISSION_MODE?.trim().toLowerCase();
  if (explicit) {
    if (isPermissionMode(explicit)) {
      return { mode: explicit, source: 'env' };
    }
    return {
      mode: 'ask',
      source: 'default',
      deprecation: `BANDIT_PERMISSION_MODE="${explicit}" is not a valid mode (expected: ${PERMISSION_MODES.join(', ')}). Falling back to "ask".`
    };
  }

  if (/^(1|true)$/i.test(env.BANDIT_DANGEROUSLY_APPROVE_ALL ?? '')) {
    return { mode: 'dangerous', source: 'env' };
  }

  if (/^(1|true)$/i.test(env.BANDIT_AUTO_APPROVE ?? '')) {
    return {
      mode: 'dangerous',
      source: 'env',
      deprecation:
        'BANDIT_AUTO_APPROVE is deprecated and still means "approve everything". '
        + 'Use BANDIT_DANGEROUSLY_APPROVE_ALL=1 for that, or BANDIT_PERMISSION_MODE=auto '
        + 'for auto mode, which keeps prompting for destructive calls.'
    };
  }

  if (input.settingsMode) {
    const fromSettings = input.settingsMode.trim().toLowerCase();
    if (isPermissionMode(fromSettings)) {
      return { mode: fromSettings, source: 'settings' };
    }
    return {
      mode: 'ask',
      source: 'default',
      deprecation: `permissions.mode="${input.settingsMode}" in .bandit/settings.json is not a valid mode (expected: ${PERMISSION_MODES.join(', ')}). Falling back to "ask".`
    };
  }

  const fromPolicy = input.policy?.defaultMode?.trim().toLowerCase();
  if (fromPolicy && isPermissionMode(fromPolicy)) {
    return { mode: fromPolicy, source: 'policy' };
  }

  return { mode: DEFAULT_PERMISSION_MODE, source: 'default' };
}

export interface AutoDecision {
  /** True when the mode lets this call run without prompting. */
  autoApprove: boolean;
  /** Why, for the ledger and the transcript line. */
  reason: string;
}

/**
 * Should this call skip the prompt under the given mode?
 *
 * Callers must still run the security guard and PreToolUse hooks first — this
 * function answers only "does the mode waive the user prompt", never "is this
 * call safe."
 */
export function shouldAutoApprove(mode: PermissionMode, risk: RiskAssessment): AutoDecision {
  if (mode === 'dangerous') {
    return { autoApprove: true, reason: 'permission mode is "dangerous" (all prompts disabled)' };
  }
  if (mode === 'plan') {
    // Read-only calls run silently; everything else is BLOCKED in plan mode
    // (see decidePermission). Auto-approving a non-read-only call here would
    // be wrong, so this only waives the prompt for reads.
    return risk.readOnly
      ? { autoApprove: true, reason: `plan mode: read-only call (${risk.rule})` }
      : { autoApprove: false, reason: `plan mode blocks non-read-only calls (${risk.rule})` };
  }
  if (mode !== 'auto') {
    return { autoApprove: false, reason: 'permission mode is "ask"' };
  }
  if (risk.tier === 'routine') {
    return { autoApprove: true, reason: `auto mode: routine call (${risk.rule})` };
  }
  return {
    autoApprove: false,
    reason: risk.tier === 'critical'
      ? `auto mode always asks before destructive calls (${risk.rule})`
      : `auto mode asks before non-routine calls (${risk.rule})`
  };
}

export interface PermissionDecisionInput {
  mode: PermissionMode;
  risk: RiskAssessment;
  /** What the allow/deny/ask policy said, before mode and tier are applied. */
  policyDecision: 'allow' | 'ask' | 'deny';
}

export interface PermissionOutcome {
  action: 'allow' | 'ask' | 'deny';
  /** Why — surfaced in the transcript, the turn log, and the ledger. */
  reason: string;
  /** True when the critical floor overrode a policy that said `allow`. */
  flooredByRisk?: boolean;
}

/**
 * The single precedence chain both hosts use. Previously each host open-coded
 * this order and they had already drifted (the extension gained a turn-local
 * auto-grant the CLI never had, the CLI gained an env short-circuit the
 * extension never had). One function, one order, one set of tests:
 *
 *   1. `deny` from policy — nothing overrides an explicit deny.
 *   2. **Plan mode.** A hard read-only ceiling: read-only calls allow, every
 *      other call DENIES (not asks). Sits above the critical floor and the
 *      allow-policy path on purpose — in plan mode an allowlisted write is
 *      still blocked, and a destructive call is denied outright rather than
 *      surfaced as a prompt. The deny reason tells the model to present a plan.
 *   3. **The critical floor.** A `critical` call always asks, even when a
 *      stored rule says allow. This is what stops a saved grant from widening
 *      into destruction: approving `git push origin main` for the session
 *      stores `run_command:git push*`, which as a bare glob would also cover
 *      `git push --force`. It doesn't, because force-push classifies critical
 *      and lands here. Same protection covers a hand-written `run_command:git *`
 *      in settings.json, which had this hole before the floor existed.
 *   4. `dangerous` mode — no floor, by name and by design.
 *   5. `auto` mode — routine runs unattended.
 *   6. Otherwise the policy decides.
 *
 * The security guard and PreToolUse hooks run BEFORE this, in the host. This
 * function answers "does the user have to be asked", not "is this call safe".
 */
export function decidePermission(input: PermissionDecisionInput): PermissionOutcome {
  const { mode, risk, policyDecision } = input;

  if (policyDecision === 'deny') {
    return { action: 'deny', reason: 'denied by permission policy' };
  }

  if (mode === 'plan') {
    if (risk.readOnly) {
      return { action: 'allow', reason: `plan mode: read-only call (${risk.rule})` };
    }
    return {
      action: 'deny',
      reason: `plan mode is on — Bandit is read-only right now. Present your plan for the user; they leave plan mode (shift+tab) to approve running this (${risk.rule}).`
    };
  }

  if (mode === 'dangerous') {
    return { action: 'allow', reason: 'permission mode is "dangerous" (all prompts disabled)' };
  }

  if (risk.tier === 'critical') {
    return {
      action: 'ask',
      reason: `destructive or irreversible (${risk.rule}) — always requires explicit approval`,
      flooredByRisk: policyDecision === 'allow'
    };
  }

  if (mode === 'auto' && risk.tier === 'routine') {
    return { action: 'allow', reason: `auto mode: routine call (${risk.rule})` };
  }

  if (policyDecision === 'allow') {
    return { action: 'allow', reason: 'allowed by permission policy' };
  }

  return {
    action: 'ask',
    reason: mode === 'auto'
      ? `auto mode asks before non-routine calls (${risk.rule})`
      : `permission mode is "ask" (${risk.rule})`
  };
}

/** A single auto-approved call, for the session ledger. */
export interface AutoApprovalRecord {
  tool: string;
  target: string;
  tier: RiskTier;
  rule: string;
  at: number;
}

/**
 * In-memory record of what auto mode did this session.
 *
 * Auto-approval without a record is indistinguishable from a bypass — the user
 * has no way to answer "what did it do while I wasn't looking?". `/permissions`
 * renders this.
 */
export class AutoApprovalLedger {
  private readonly entries: AutoApprovalRecord[] = [];
  private readonly limit: number;

  constructor(limit = 500) {
    this.limit = limit;
  }

  record(entry: AutoApprovalRecord): void {
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
  }

  all(): readonly AutoApprovalRecord[] {
    return this.entries;
  }

  size(): number {
    return this.entries.length;
  }

  /** Counts per tool, most-used first — the useful shape for a summary line. */
  summary(): Array<{ tool: string; count: number }> {
    const counts = new Map<string, number>();
    for (const e of this.entries) counts.set(e.tool, (counts.get(e.tool) ?? 0) + 1);
    return [...counts.entries()]
      .map(([tool, count]) => ({ tool, count }))
      .sort((a, b) => b.count - a.count);
  }

  clear(): void {
    this.entries.length = 0;
  }
}
