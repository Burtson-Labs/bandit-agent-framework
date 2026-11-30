/**
 * Line diffs for skill proposals: the gateway sends `[{field, before, after}]`
 * (list fields joined with "\n"); hosts show them as a unified diff. Pure, no
 * colours: the CLI adds ANSI, the desktop adds CSS.
 */

import type { SkillDiffEntry } from './types';

export type DiffLine = { op: ' ' | '-' | '+'; text: string };

/** LCS line diff. Inputs are small (a skill field), so O(n*m) is fine; capped for safety. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  if (a.length * b.length > 250_000) {
    return [...a.map((text) => ({ op: '-' as const, text })), ...b.map((text) => ({ op: '+' as const, text }))];
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: ' ', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ op: '-', text: a[i++] });
    } else {
      out.push({ op: '+', text: b[j++] });
    }
  }
  while (i < a.length) {out.push({ op: '-', text: a[i++] });}
  while (j < b.length) {out.push({ op: '+', text: b[j++] });}
  return out;
}

/** A proposal's diff as unified-diff text, one `--- field` section per changed field. */
export function formatSkillDiff(diff: SkillDiffEntry[], colorize?: (line: DiffLine | { op: 'header'; text: string }) => string): string {
  const paint = colorize ?? ((l: DiffLine | { op: 'header'; text: string }) => (l.op === 'header' ? l.text : `${l.op}${l.text}`));
  const out: string[] = [];
  for (const entry of diff) {
    if ((entry.before ?? '') === (entry.after ?? '')) {continue;}
    out.push(paint({ op: 'header', text: `--- ${entry.field}` }));
    out.push(paint({ op: 'header', text: `+++ ${entry.field}` }));
    for (const line of diffLines(entry.before ?? '', entry.after ?? '')) {out.push(paint(line));}
  }
  return out.join('\n');
}
