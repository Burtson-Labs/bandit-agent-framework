/**
 * `calculate`: exact arithmetic for graph steps, with no shell.
 *
 * Graph synthesis steps combine numbers from upstream results, and models
 * get multi-step arithmetic wrong (the 2026-12-07 graph bench: a summary
 * stated an invoice total of 10109 where the code gives 9492). Graph steps
 * have no run_command, so this is their calculator: a small recursive-descent
 * parser over numbers, + - * / % ^, parentheses, unary minus and a few
 * functions. No identifiers, no property access, no eval: an expression that
 * is not plain arithmetic is refused with the position it stopped at.
 */
import type { AgentTool, ToolResult } from '../tools/tool-types';

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  round: (x, digits = 0) => {
    const f = 10 ** digits;
    // Half away from zero, like money code usually means by "round".
    return (x < 0 ? -Math.round(-x * f) : Math.round(x * f)) / f;
  },
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  sqrt: Math.sqrt,
};

export class CalculationError extends Error {}

/** Evaluate a plain arithmetic expression. Throws CalculationError. */
export function evaluateExpression(source: string): number {
  // Thousands separators ("147,000") are common in model-written numbers;
  // a comma between digits that is not a function-argument separator is
  // dropped. Arguments need a space or are inside min()/max() anyway.
  const text = source.replace(/(\d),(\d{3})(?!\d)/g, '$1$2');
  let pos = 0;
  const peek = (): string => {
    while (pos < text.length && /\s/.test(text[pos])) {
      pos += 1;
    }
    return text[pos] ?? '';
  };
  const fail = (what: string): never => {
    throw new CalculationError(`${what} at position ${pos + 1} of "${source}"`);
  };
  const expect = (ch: string): void => {
    if (peek() !== ch) {
      fail(`expected "${ch}"`);
    }
    pos += 1;
  };

  function primary(): number {
    const ch = peek();
    if (ch === '(') {
      pos += 1;
      const v = additive();
      expect(')');
      return v;
    }
    if (ch === '-' || ch === '+') {
      pos += 1;
      const v = power();
      return ch === '-' ? -v : v;
    }
    const num = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?%?/i.exec(text.slice(pos));
    if (num) {
      pos += num[0].length;
      const raw = num[0];
      return raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
    }
    const name = /^[a-z]+/i.exec(text.slice(pos));
    if (name && FUNCTIONS[name[0].toLowerCase()]) {
      pos += name[0].length;
      expect('(');
      const args: number[] = [];
      if (peek() !== ')') {
        args.push(additive());
        while (peek() === ',') {
          pos += 1;
          args.push(additive());
        }
      }
      expect(')');
      return FUNCTIONS[name[0].toLowerCase()](...args);
    }
    return fail(ch ? `unexpected "${ch}"` : 'unexpected end');
  }

  function power(): number {
    const base = primary();
    if (peek() === '^') {
      pos += 1;
      return base ** unary();
    }
    return base;
  }

  function unary(): number {
    return power();
  }

  function multiplicative(): number {
    let v = unary();
    for (;;) {
      const ch = peek();
      if (ch === '*' || ch === '×') {
        pos += 1;
        v *= unary();
      } else if (ch === '/' || ch === '÷') {
        pos += 1;
        const d = unary();
        if (d === 0) {
          fail('division by zero');
        }
        v /= d;
      } else if (ch === '%') {
        pos += 1;
        v %= unary();
      } else {
        return v;
      }
    }
  }

  function additive(): number {
    let v = multiplicative();
    for (;;) {
      const ch = peek();
      if (ch === '+') {
        pos += 1;
        v += multiplicative();
      } else if (ch === '-' || ch === '−') {
        pos += 1;
        v -= multiplicative();
      } else {
        return v;
      }
    }
  }

  if (!peek()) {

    fail('empty expression');

  }
  const value = additive();
  if (peek()) {
    fail(`unexpected "${peek()}"`);
  }
  if (!Number.isFinite(value)) {
    fail('result is not a finite number');
  }
  return value;
}

/** Format without float noise: 9492.000000001 → 9492, 0.1+0.2 → 0.3. */
export function formatCalculation(value: number): string {
  const rounded = Number(value.toPrecision(12));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export const CALCULATE_TOOL_NAME = 'calculate';

/** The tool. Read-only, no host contact; safe in any graph envelope. */
export function buildCalculateTool(): AgentTool {
  return {
    name: CALCULATE_TOOL_NAME,
    description:
      'Exact arithmetic. Use it for every calculation instead of working numbers out yourself. ' +
      'expression: numbers with + - * / % ^ and parentheses, percentages like 6.5%, and round(x, digits), floor, ceil, abs, min, max, sqrt. ' +
      'One expression per call, e.g. "round(9492 * 6.5 / 100)". Several lines (one expression each) are evaluated in order.',
    parameters: [{ name: 'expression', description: 'The arithmetic to evaluate', required: true }],
    risk: { tier: 'routine', readOnly: true, network: false, why: 'Evaluates arithmetic; touches nothing.' },
    async execute(params): Promise<ToolResult> {
      const lines = (params.expression ?? '')
        .split(/\n|;/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) {
        return { output: 'No expression given.', isError: true };
      }
      const out: string[] = [];
      for (const line of lines.slice(0, 20)) {
        try {
          out.push(`${line} = ${formatCalculation(evaluateExpression(line))}`);
        } catch (err) {
          return {
            output: [...out, `${line}: ${err instanceof Error ? err.message : String(err)}`].join('\n'),
            isError: true,
          };
        }
      }
      return { output: out.join('\n') };
    },
  };
}
