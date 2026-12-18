/**
 * run_command has no shell. Models still write the handful of shell shapes
 * they type every day — `… | head -20`, `… | grep -i err`, `… 2>/dev/null`,
 * `cd dir && prog …` — and each one was refused, costing a round trip and
 * often a second refusal (Mark's CLI sessions 2026-11-29 .. 12-12: 25 such
 * refusals in 12 turns). Every one of those shapes has an exact in-process
 * equivalent: the grep/head/tail params, dropping a stderr redirect (stderr is
 * captured separately anyway), and the cwd param.
 *
 * This rewrites ONLY those shapes, before the call reaches the host's
 * permission check, so the program that is approved, audited and run is the
 * one the rewritten call names — nothing runs that a refusal would have let
 * the model run on its next try. Anything else (`||`, `;`, `>`, `&`, a second
 * program after `&&`, `grep -v`, `wc`, a pipe order the params cannot
 * express) is left untouched and still refused with the usual explanation.
 */
import type { ParsedToolCall } from '../tool-use-parser';
import { maybeParseJsonArrayArgs, shellTokenize } from '../core-tools';
import type { ShellArgsDialect } from '../tool-types';

export interface ShellShapeRewrite {
  params: Record<string, string>;
  /** Human-readable summary of what changed, for telemetry. */
  changes: string[];
}

const STDERR_DROPS = new Set(['2>/dev/null', '2>&1']);

function positiveInt(s: string | undefined): string | null {
  if (s === undefined) {return null;}
  const t = s.replace(/^-/, '');
  return /^[1-9]\d{0,6}$/.test(t) ? t : null;
}

/** `head -20`, `head -n 20`, `head -n20`, `head` (10). */
function lineCount(seg: string[]): string | null {
  const rest = seg.slice(1);
  if (rest.length === 0) {return '10';}
  if (rest.length === 1) {
    if (/^-n\d+$/.test(rest[0])) {return positiveInt(rest[0].slice(2));}
    return /^-\d+$/.test(rest[0]) ? positiveInt(rest[0]) : null;
  }
  if (rest.length === 2 && rest[0] === '-n') {return positiveInt(rest[1]);}
  return null;
}

/** `grep [-i] [-E] PATTERN` / `grep -e PATTERN` → a JS regex source, or null. */
function grepPattern(seg: string[]): string | null {
  let insensitive = false;
  let pattern: string | undefined;
  for (let i = 1; i < seg.length; i++) {
    const a = seg[i];
    if (pattern === undefined && /^-[iE]+$/.test(a)) {
      if (a.includes('i')) {insensitive = true;}
      continue;
    }
    if (pattern === undefined && a === '-e' && i + 1 < seg.length) {
      pattern = seg[++i];
      continue;
    }
    if (pattern === undefined && !a.startsWith('-')) {
      pattern = a;
      continue;
    }
    return null; // -v, -c, -o, a file operand, a second pattern …
  }
  if (!pattern) {return null;}
  // Basic-regex alternation/groups mean something else in JS; leave them refused.
  if (/\\[|(){}]/.test(pattern)) {return null;}
  try {
    new RegExp(pattern);
  } catch {
    return null;
  }
  return insensitive ? `(?i)${pattern}` : pattern;
}

function splitOn(tokens: string[], op: string): string[][] {
  const out: string[][] = [[]];
  for (const t of tokens) {
    if (t === op) {out.push([]);}
    else {out[out.length - 1].push(t);}
  }
  return out;
}

/** Quote one argument so shellTokenize (in `dialect`) reads it back unchanged. */
export function quoteArg(arg: string, dialect: ShellArgsDialect = 'posix'): string {
  if (dialect === 'windows') {
    // C-runtime quoting: backslashes are literal except in a run before a quote.
    if (arg.length > 0 && !/[\s"]/.test(arg)) {return arg;}
    let quoted = '"';
    let backslashes = 0;
    for (const ch of arg) {
      if (ch === '\\') {
        backslashes++;
        continue;
      }
      quoted += ch === '"' ? '\\'.repeat(backslashes * 2 + 1) + '"' : '\\'.repeat(backslashes) + ch;
      backslashes = 0;
    }
    return `${quoted}${'\\'.repeat(backslashes * 2)}"`;
  }
  if (/^[A-Za-z0-9_\-.,/:=@%+~^*]+$/.test(arg)) {return arg;}
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * The rewritten run_command params, or null when the call has no shell shape
 * this can express exactly.
 */
export function rewriteShellShapedRunCommand(params: Record<string, string>, dialect: ShellArgsDialect = 'posix'): ShellShapeRewrite | null {
  const rawCmd = (params.cmd ?? '').trim();
  if (!rawCmd) {return null;}
  const argsString = params.args ?? '';
  // A JSON array quotes every element, so a "|" in it may be a literal
  // argument: leave those to the refusal.
  if (maybeParseJsonArrayArgs(argsString)) {return null;}
  // Same split run_command does: the whole line may be in cmd.
  let tokens = shellTokenize(argsString ? `${rawCmd} ${argsString}` : rawCmd, dialect);
  if (tokens.length === 0) {return null;}
  // shellTokenize strips quotes, so a quoted operator ("|" as a literal
  // argument) would look like a real one. A shell would not pipe there:
  // leave such lines to the usual refusal.
  if (/(["'])\s*(?:\|\||\||&&|;|>>?|2>(?:&1|\/dev\/null)?)\s*\1/.test(`${rawCmd} ${argsString}`)) {return null;}

  const changes: string[] = [];
  const out: Record<string, string> = { ...params };

  // 1. `cd DIR && prog …`
  if (tokens[0] === 'cd') {
    const parts = splitOn(tokens, '&&');
    if (parts.length !== 2 || parts[0].length !== 2 || parts[1].length === 0) {return null;}
    if (params.cwd && params.cwd.trim()) {return null;}
    out.cwd = parts[0][1];
    tokens = parts[1];
    changes.push(`cd ${parts[0][1]} → cwd`);
  }
  // 2. Drop stderr redirects (stderr is returned separately already).
  const beforeDrop = tokens.length;
  tokens = tokens.filter((t, i) => {
    if (STDERR_DROPS.has(t)) {return false;}
    if (t === '2>' && tokens[i + 1] === '/dev/null') {return false;}
    if (t === '/dev/null' && tokens[i - 1] === '2>') {return false;}
    return true;
  });
  if (tokens.length !== beforeDrop) {changes.push('dropped stderr redirect');}

  // 3. Pipeline into grep/head/tail.
  const segments = splitOn(tokens, '|');
  const program = segments[0];
  if (program.length === 0) {return null;}
  const stages = segments.slice(1);
  const order = ['grep', 'head', 'tail'];
  let lastStage = -1;
  for (const seg of stages) {
    const name = seg[0];
    const idx = order.indexOf(name ?? '');
    if (idx < 0 || idx <= lastStage) {return null;}
    if (params[name] && params[name].trim()) {return null;}
    lastStage = idx;
    if (name === 'grep') {
      const pat = grepPattern(seg);
      if (pat === null) {return null;}
      out.grep = pat;
    } else {
      const n = lineCount(seg);
      if (n === null) {return null;}
      out[name] = n;
    }
    changes.push(`| ${seg.join(' ')} → ${name} param`);
  }

  // Anything shell-shaped left over means this is not a shape we express.
  const leftover = new Set(['|', '||', '&&', ';', '>', '>>', '<', '<<', '2>', '2>>', '&>', '&', '1>', '1>&2']);
  if (program.some((t) => leftover.has(t.trim()))) {return null;}
  if (changes.length === 0) {return null;}
  out.cmd = program[0];
  // A plain argument string (not a JSON array) so the permission card and the
  // audit log read like the command the model meant; shellTokenize reads it
  // back to exactly these tokens.
  out.args = program.slice(1).map((t) => quoteArg(t, dialect)).join(' ');
  return { params: out, changes };
}

/** Apply the rewrite to run_command calls in a batch; other calls pass through. */
export function rewriteShellShapedCalls(
  calls: ReadonlyArray<ParsedToolCall>,
  onRewrite?: (call: ParsedToolCall, rewrite: ShellShapeRewrite) => void,
  dialect: ShellArgsDialect = 'posix'
): ParsedToolCall[] {
  return calls.map((call) => {
    if (call.name !== 'run_command') {return call;}
    const rewrite = rewriteShellShapedRunCommand(call.params, dialect);
    if (!rewrite) {return call;}
    onRewrite?.(call, rewrite);
    return { ...call, params: rewrite.params };
  });
}
