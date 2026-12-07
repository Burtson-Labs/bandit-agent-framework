/**
 * Synthesis coverage: does a combining step carry its inputs' findings?
 *
 * A graph's synthesis (or verify) step sees each upstream step's result and
 * writes the answer. On the 2026-12-07 graph bench the commonest graph
 * failure was a synthesis that silently dropped something an upstream step
 * had found (the endpoints a research step listed, a rounding rule). This is
 * the zero-inference check for that: from each upstream result take its
 * salient facts (numbers that are not list counters, `code` spans, HTTP
 * routes, paths, CONSTANT_NAMES), and report the upstream steps whose facts
 * mostly do not appear in the synthesis. wrapLoopAsNode uses it for a bounded
 * retry that names the missing facts (see LoopNodeDeps.coverage).
 *
 * Deliberately lenient: it only flags an upstream step when it has several
 * facts and fewer than `threshold` of them appear, so a synthesis that
 * reasonably leaves out incidental details passes.
 */
import type { NodeResult } from './types';

export interface CoverageOptions {
  /** Fraction of an upstream step's facts that must appear. Default 0.35. */
  threshold?: number;
  /** Upstream steps with fewer facts than this are not checked. Default 3. */
  minFacts?: number;
  /** Facts taken per upstream step. Default 15. */
  maxFacts?: number;
}

export interface CoverageGap {
  nodeId: string;
  /** How many of the step's facts appear in the synthesis. */
  covered: number;
  total: number;
  /** Facts that do not appear (first few). */
  missing: string[];
}

const normalize = (s: string): string =>
  s
    .replace(/[`*_]/g, '')
    .replace(/(\d),(\d{3})(?!\d)/g, '$1$2')
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** Salient facts in a step's result, most specific first, deduplicated. */
export function keyFacts(text: string, max = 15): string[] {
  const facts: string[] = [];
  const add = (f: string): void => {
    const t = f.trim();
    if (t.length < 2 || facts.some((x) => normalize(x) === normalize(t))) {
      return;
    }
    facts.push(t);
  };
  // HTTP routes: GET /health, POST /rates
  for (const m of text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\/[\w\-./{}:]*)/g)) {
    add(`${m[1]} ${m[2]}`);
  }
  // `code` spans (identifiers, values) that are not whole sentences
  for (const m of text.matchAll(/`([^`\n]{2,60})`/g)) {
    if (!/\s{2,}/.test(m[1]) && m[1].split(' ').length <= 4) {
      add(m[1]);
    }
  }
  // CONSTANT_NAMES
  for (const m of text.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) {
    add(m[0]);
  }
  // Numbers with a decimal point, a percent, a unit, or at least two digits;
  // not list counters ("1." / "2)" at the start of a line) and not digits
  // inside identifiers or versions (a word character or "." just before).
  for (const m of text.matchAll(/(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?%|\s?(?:ms|kg|g|mb|gb|cents?|¢)\b)?/gi)) {
    const idx = m.index ?? 0;
    const prev = idx > 0 ? text[idx - 1] : '';
    if (/[\w.]/.test(prev)) {
      continue;
    }
    const lineBefore = text.slice(text.lastIndexOf('\n', idx - 1) + 1, idx);
    const next = text[idx + m[0].length] ?? '';
    if (/^\s*$/.test(lineBefore) && (next === '.' || next === ')') && !m[1].includes('.')) {
      continue;
    }
    if (!m[2] && !m[1].includes('.') && m[1].replace(/,/g, '').length < 2) {
      continue;
    }
    add(m[1]);
  }
  return facts.slice(0, max);
}

/** Upstream steps whose facts mostly do not appear in `synthesis`. */
export function coverageGaps(
  synthesis: string,
  upstream: Record<string, NodeResult>,
  opts: CoverageOptions = {}
): CoverageGap[] {
  const threshold = opts.threshold ?? 0.35;
  const minFacts = opts.minFacts ?? 3;
  const hay = normalize(synthesis);
  const gaps: CoverageGap[] = [];
  for (const [id, r] of Object.entries(upstream)) {
    if (typeof r.output !== 'string') {
      continue;
    }
    const facts = keyFacts(r.output, opts.maxFacts ?? 15);
    if (facts.length < minFacts) {
      continue;
    }
    const missing = facts.filter((f) => !hay.includes(normalize(f)));
    const covered = facts.length - missing.length;
    if (covered / facts.length < threshold) {
      gaps.push({ nodeId: id, covered, total: facts.length, missing: missing.slice(0, 8) });
    }
  }
  return gaps;
}

/** The follow-up a retry sends: what was left out, and from which step. */
export function coverageRetryPrompt(previous: string, gaps: CoverageGap[]): string {
  const lines = gaps.map(
    (g) => `- from "${g.nodeId}" (${g.covered} of ${g.total} of its findings used): ${g.missing.join('; ')}`
  );
  return [
    'Your answer below leaves out most of what some upstream steps found:',
    ...lines,
    '',
    'Write the complete answer again. Keep everything that was correct, include the findings above where the task needs them (check each against the upstream results), and recompute any figure that depends on them.',
    '',
    '## Your previous answer',
    previous.slice(0, 6000),
  ].join('\n');
}
