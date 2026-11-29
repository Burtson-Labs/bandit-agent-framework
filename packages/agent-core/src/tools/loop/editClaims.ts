/**
 * Which files does a final answer CLAIM it edited?
 *
 * Feeds the partial-completion detector in ToolUseLoop (claims edits to
 * N files, only M < N edit calls succeeded). Before 2026-11-29 the
 * detector counted every file-like token in the answer, so prose that
 * merely MENTIONED files read as edit claims. Mark's overnight CLI
 * session (2026-11-28/29, bv3c) hit it three times:
 *
 * - "describes edits to 5 files (machine_id.rs, heartbeat.rs,
 *   policy_service.rs, wx.sh, guest-ps.py)" — wx.sh and guest-ps.py were
 *   scripts the model had RUN, not edited.
 * - "describes edits to 5 files (tasks.json, vm-e2e.mjs, run-e2e.mjs,
 *   site.mjs, fakeollama.mjs)" — the answer said the .mjs files "were
 *   descriptions of files already staged on the hypervisor … I never
 *   edited them". Only tasks.json was edited and the answer said so.
 *
 * A file now counts only when an edit verb sits next to it in the same
 * clause (up to ~80 chars before or ~40 after), and the clause does not
 * disclaim it ("already", "unchanged", "descriptions of", "I never edited
 * them", "ran wx.sh"). Paths inside fenced code blocks are ignored: those
 * are commands or quoted output, not claims. Under-counting is the safe
 * direction here — it can only make the nudge fire less often.
 */

// Same extension list the detector has always used.
const FILE_REF_RE =
  /[`"']?([\w./\\-]+\.(?:cs|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|cpp|cc|c|h|hpp|md|json|ya?ml|html|css|scss|sql|toml|sh|bash))(?!\w|\.\w)[`"']?/gi;

// Edit verbs, word-boundaried, with past / -ing / -s forms.
const EDIT_VERB_RE = new RegExp(
  '\\b(?:' +
    [
      'edit(?:ed|ing|s)?',
      'updat(?:e|ed|es|ing)',
      'modif(?:y|ied|ies|ying)',
      'chang(?:e|ed|es|ing)',
      'wr(?:ite|ote|itten|ites|iting)',
      'rewr(?:ite|ote|itten|ites|iting)',
      'creat(?:e|ed|es|ing)',
      'add(?:ed|ing|s)?',
      'patch(?:ed|es|ing)?',
      'fix(?:ed|es|ing)?',
      'sav(?:e|ed|es|ing)',
      'replac(?:e|ed|es|ing)',
      'remov(?:e|ed|es|ing)',
      'delet(?:e|ed|es|ing)',
      'renam(?:e|ed|es|ing)',
      'mov(?:e|ed|es|ing)',
      'implement(?:ed|ing|s)?',
      'refactor(?:ed|ing|s)?',
      'touch(?:ed|es|ing)?',
      'appl(?:ied|ying)',
      'append(?:ed|ing|s)?',
      'insert(?:ed|ing|s)?'
    ].join('|') +
    ')\\b',
  'gi'
);

// A verb directly negated ("did not edit", "never touched", "wasn't changed").
const VERB_NEGATOR_RE = /\b(?:not|never|didn'?t|did\s+not|wasn'?t|weren'?t|hasn'?t|haven'?t|no)\s+(?:\w+\s+)?$/i;

// Clause-level disclaimers: anything in the clause that says the file was
// left alone or only described.
const CLAUSE_DISCLAIMER_RE =
  /\b(?:no\s+changes?|unchanged|untouched|already|descriptions?\s+of|staged\s+on|left\s+(?:as\s+is|alone))\b/i;

// Sentence-level pronoun disclaimer: "I never edited them", "didn't touch
// those". Spans the whole sentence because the referent usually sits in an
// earlier clause.
const PRONOUN_DISCLAIMER_RE = new RegExp(
  "\\b(?:not|never|didn'?t|did\\s+not)\\s+(?:\\w+\\s+){0,2}?" +
    EDIT_VERB_RE.source.slice(2, -2) +
    '\\s+(?:them|those|these|it|any(?:\\s+of\\s+them)?)\\b',
  'i'
);

// Short-window disclaimers: the file was executed or only referenced
// ("ran wx.sh", "used guest-ps.py", "references foo.ts").
// The lookahead keeps "run" inside a file name like run-e2e.mjs from
// counting as the verb.
const NEAR_DISCLAIMER_RE =
  /\b(?:ran|run|running|runs|executed|executing|invoked|used|using|references?|referenced|mentioned|mentions)(?![\w./-])/gi;
const NEAR_DISCLAIMER_WINDOW = 40;

const VERB_WINDOW_BEFORE = 80;
const VERB_WINDOW_AFTER = 40;

function stripNonClaims(text: string): string {
  return text
    // URLs identify publications/references, not filesystem edits; strip so
    // ".com" cannot parse as ".c" or an artifact path count as a file.
    .replace(/https?:\/\/[^\s<>"'`]+/gi, '')
    // Fenced code blocks hold commands / quoted output. Replace with a line
    // break so the block also ends the surrounding sentence.
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/```[\s\S]*$/g, '\n');
}

function splitSentences(text: string): string[] {
  // Sentence ends on .!? followed by whitespace, or on a line break. A dot
  // inside "a.ts" is followed by a letter, so file names never split.
  return text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim().length > 0);
}

interface VerbHit {
  start: number;
  end: number;
  negated: boolean;
}

function verbHits(clause: string): VerbHit[] {
  const hits: VerbHit[] = [];
  const re = new RegExp(EDIT_VERB_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(clause)) !== null) {
    const before = clause.slice(Math.max(0, m.index - 24), m.index);
    hits.push({ start: m.index, end: m.index + m[0].length, negated: VERB_NEGATOR_RE.test(before) });
  }
  return hits;
}

function lastNearDisclaimer(clause: string, fileStart: number): number {
  const from = Math.max(0, fileStart - NEAR_DISCLAIMER_WINDOW);
  const re = new RegExp(NEAR_DISCLAIMER_RE.source, 'gi');
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clause)) !== null && m.index < fileStart) {
    if (m.index >= from) {last = m.index;}
  }
  return last;
}

function leafOf(path: string): string {
  const segments = path.split(/[/\\]/);
  return segments[segments.length - 1].toLowerCase();
}

/**
 * Leaf basenames (lowercased) of the files `text` claims were edited.
 * See the module comment for the rules.
 */
export function claimedEditedFiles(text: string): Set<string> {
  const claimed = new Set<string>();
  if (!text) {return claimed;}
  for (const sentence of splitSentences(stripNonClaims(text))) {
    // "… I never edited them" disclaims the whole sentence: the referent
    // usually sits in an earlier clause.
    if (PRONOUN_DISCLAIMER_RE.test(sentence)) {continue;}
    for (const clause of sentence.split(/;\s*/)) {
      if (CLAUSE_DISCLAIMER_RE.test(clause)) {continue;}
      const verbs = verbHits(clause);
      const re = new RegExp(FILE_REF_RE.source, 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(clause)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        // Nearest edit verb inside the window decides; a negated nearest
        // verb ("updated a.ts but never touched b.ts") disclaims.
        let nearest: VerbHit | undefined;
        let nearestDist = Infinity;
        for (const v of verbs) {
          let dist: number;
          if (v.end <= start) {
            dist = start - v.end;
            if (dist > VERB_WINDOW_BEFORE) {continue;}
          } else if (v.start >= end) {
            dist = v.start - end;
            if (dist > VERB_WINDOW_AFTER) {continue;}
          } else {
            continue;
          }
          if (dist < nearestDist) {
            nearest = v;
            nearestDist = dist;
          }
        }
        if (!nearest || nearest.negated) {continue;}
        // "ran wx.sh" / "used guest-ps.py": an execute/reference word close
        // before the file wins unless an edit verb sits between them.
        const disclaimerAt = lastNearDisclaimer(clause, start);
        if (disclaimerAt >= 0 && !(nearest.end <= start && nearest.start > disclaimerAt)) {continue;}
        claimed.add(leafOf(m[1]));
      }
    }
  }
  return claimed;
}
