/**
 * When the seasonal effects show: snow in December, fireworks at New Year.
 *
 * One table for the CLI, the IDE and the VS Code extension. This file is kept
 * byte-identical in bandit-stealth and bandit-agent-framework, and a test in
 * each pins its SHA-256: change both together.
 */
export type SeasonalEffect = 'snow' | 'fireworks';

/** Month (1-12), day, hour, minute in the computer's local time. */
export type LocalMoment = readonly [month: number, day: number, hour: number, minute: number];

export interface SeasonalWindow {
  effect: SeasonalEffect;
  /** The first minute it shows. */
  from: LocalMoment;
  /** The last minute it shows, whole. Before `from` in the year: it spans New Year. */
  through: LocalMoment;
}

/** The first matching row wins, so a short event goes above a long one. */
export const SEASONAL_WINDOWS: readonly SeasonalWindow[] = [
  { effect: 'fireworks', from: [12, 31, 18, 0], through: [1, 1, 23, 59] },
  { effect: 'snow', from: [12, 1, 0, 0], through: [1, 5, 23, 59] },
];

/** Sorts moments within a year; months and days need not be real lengths. */
function order([month, day, hour, minute]: LocalMoment): number {
  return ((month * 32 + day) * 24 + hour) * 60 + minute;
}

/** The effect for a local date and time, or null for an ordinary day. */
export function seasonalEffectAt(
  now: Date,
  windows: readonly SeasonalWindow[] = SEASONAL_WINDOWS,
): SeasonalEffect | null {
  const at = order([now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes()]);
  for (const { effect, from, through } of windows) {
    const start = order(from);
    const end = order(through);
    if (start <= end ? at >= start && at <= end : at >= start || at <= end) {
      return effect;
    }
  }
  return null;
}
