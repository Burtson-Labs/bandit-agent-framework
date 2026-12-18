/**
 * bandit-* fences, read the CommonMark way.
 *
 * Hosts wrap the model's thinking (and UI cards) in ```bandit-reasoning
 * fences. Models write literal ``` inside them (a code sample in their
 * thinking), and a lazy `[\s\S]*?```` regex closed the block at that inner
 * fence, leaking the rest of the reasoning into the visible answer. Hosts now
 * emit four backticks (BANDIT_FENCE); old transcripts and
 * other hosts still use three. The CommonMark rule covers both: an opening
 * run of N >= 3 backticks at the start of a line is closed only by a line
 * holding N or more backticks and nothing else. A fence with no closing line
 * runs to the end of the text (a turn cut off mid-thought).
 */

/** Fence opener: N >= 3 backticks at the start of a line, then the info string. */
const OPENER_RE = /(^|\n)[ ]{0,3}(`{3,})[ \t]*(bandit-[a-z0-9-]+)\b[^\n]*(?:\n|$)/gi;

export interface BanditFence {
  /** Info-string word, lower-cased: `bandit-reasoning`, `bandit-tl`, … */
  kind: string;
  /** Backtick count of the opener. */
  ticks: number;
  /** Text between the opener line and the closing line (or the end). */
  body: string;
  /** Start offset of the opener (after its leading newline, if any). */
  start: number;
  /** Offset just past the closing line (or the text's end). */
  end: number;
  /** False when the fence ran to the end of the text with no closing line. */
  closed: boolean;
}

/** Every bandit-* fence in `text`, in order (non-overlapping). */
export function findBanditFences(text: string, kinds?: readonly string[]): BanditFence[] {
  const wanted = kinds?.map((k) => k.toLowerCase());
  const out: BanditFence[] = [];
  OPENER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OPENER_RE.exec(text)) !== null) {
    const start = m.index + m[1].length;
    const ticks = m[2].length;
    const kind = m[3].toLowerCase();
    const bodyStart = m.index + m[0].length;
    // Closing line: indent <= 3, ticks >= N, then only whitespace.
    const closeRe = new RegExp(`(^|\\n)[ ]{0,3}\`{${ticks},}[ \\t]*(?=\\n|$)`, 'g');
    closeRe.lastIndex = bodyStart > 0 && text[bodyStart - 1] === '\n' ? bodyStart - 1 : bodyStart;
    const close = closeRe.exec(text);
    let fence: BanditFence;
    if (close) {
      const closeLineStart = close.index + close[1].length;
      const end = close.index + close[0].length;
      fence = {
        kind,
        ticks,
        body: text.slice(bodyStart, Math.max(bodyStart, closeLineStart - 1)),
        start,
        end,
        closed: true,
      };
    } else {
      fence = { kind, ticks, body: text.slice(bodyStart), start, end: text.length, closed: false };
    }
    if (!wanted || wanted.includes(kind)) out.push(fence);
    OPENER_RE.lastIndex = Math.max(fence.end, OPENER_RE.lastIndex);
  }
  return out;
}

/**
 * Replace each bandit-* fence (all kinds, or only `kinds`) with what `fn`
 * returns for it; `raw` is the fence's full text, opener to closing line.
 */
export function replaceBanditFences(
  text: string,
  kinds: readonly string[] | undefined,
  fn: (fence: BanditFence, raw: string) => string,
): string {
  const fences = findBanditFences(text, kinds);
  if (fences.length === 0) return text;
  let out = '';
  let at = 0;
  for (const f of fences) {
    out += text.slice(at, f.start) + fn(f, text.slice(f.start, f.end));
    at = f.end;
  }
  return out + text.slice(at);
}

/**
 * Remove bandit-* fences (all kinds, or only `kinds`), replacing each with
 * `replacement`. Closed or not, a fence is removed whole.
 */
export function stripBanditFenceBlocks(
  text: string,
  kinds?: readonly string[],
  replacement = '',
): string {
  return replaceBanditFences(text, kinds, () => replacement);
}

/**
 * Backticks a host writes around its own bandit-* fences. Four, so a model's
 * ``` inside its thinking (or a tool's output) cannot close the block early;
 * readers still accept three (findBanditFences).
 */
export const BANDIT_FENCE = '````';

/** Opening line of a host-emitted bandit-* fence, e.g. "````bandit-tl\n". */
export function openBanditFence(kind: string): string {
  return `${BANDIT_FENCE}${kind}\n`;
}

/** A whole host-emitted bandit-* fence holding `body`. */
export function banditFence(kind: string, body: string): string {
  return `${BANDIT_FENCE}${kind}\n${body}\n${BANDIT_FENCE}`;
}

/**
 * True when the last `kind` fence in `text` is still open (no closing line
 * yet). Used by streaming code that must close the fence before appending.
 */
export function hasOpenBanditFence(text: string, kind: string): boolean {
  const fences = findBanditFences(text, [kind]);
  const last = fences[fences.length - 1];
  return !!last && !last.closed;
}

/**
 * If the last `kind` fence in `text` is still open, close it with a line of
 * the opener's own backtick count (trailing whitespace trimmed first);
 * otherwise return `text` unchanged. Streaming hosts call this before they
 * append a card, so the card does not land inside an open reasoning block.
 */
export function closeOpenBanditFence(text: string, kind: string): string {
  const fences = findBanditFences(text, [kind]);
  const last = fences[fences.length - 1];
  if (!last || last.closed) return text;
  return `${text.replace(/\s*$/, '')}\n${'`'.repeat(last.ticks)}\n`;
}

/** Remove ```bandit-reasoning fences (three or more backticks, closed or not). */
export function stripReasoningFences(text: string, replacement = ''): string {
  return stripBanditFenceBlocks(text, ['bandit-reasoning'], replacement);
}
