/**
 * Rename-leftovers check for the final-answer branch of ToolUseLoop.
 *
 * Bench miss ag-holdout-07 ("false completion on a cross-file rename"):
 * the model renamed a symbol at its definition and one call site, then
 * declared the rename done while other files still used the old name.
 * None of the claim detectors fire on that shape — edits DID land, and the
 * answer names only files that were edited. The one cheap ground truth is
 * a search for the old identifier after the model says it is finished.
 *
 * Pure helpers only: the loop owns the search call, the once-per-turn flag
 * and the nudge message.
 */

export interface RenameGoal {
  oldName: string;
  newName: string;
}

const KIND_WORDS = new Set([
  'the', 'function', 'method', 'class', 'variable', 'symbol', 'type', 'field',
  'prop', 'property', 'file', 'module', 'interface', 'const', 'constant',
  'component', 'hook', 'it', 'this', 'that', 'all'
]);

const IDENT = "[`'\"]?([A-Za-z_][\\w.$-]{2,})[`'\"]?";
const RENAME_GOAL_RE = new RegExp(
  '\\brename\\s+(?:the\\s+)?(?:(?:function|method|class|variable|symbol|type|field|prop(?:erty)?|file|module|interface|const(?:ant)?|component|hook)\\s+)?' +
    IDENT +
    '\\s+(?:to|->|→|as|into)\\s+' +
    IDENT,
  'i'
);

function cleanIdent(raw: string): string {
  // "[\w.$-]" lets a sentence's closing punctuation ride along ("to fetchUser.").
  return raw.replace(/[.-]+$/, '');
}

/**
 * Extract the (old, new) identifiers from a rename request such as
 * "rename the function `getUser` to `fetchUser`" or "rename OldThing → NewThing".
 * Returns null when the goal is not a rename or the names are not identifiers.
 */
export function parseRenameGoal(goal: string | undefined): RenameGoal | null {
  if (!goal) {return null;}
  const m = RENAME_GOAL_RE.exec(goal);
  if (!m) {return null;}
  const oldName = cleanIdent(m[1]);
  const newName = cleanIdent(m[2]);
  if (oldName.length < 3 || newName.length < 3) {return null;}
  if (KIND_WORDS.has(oldName.toLowerCase())) {return null;}
  if (oldName === newName) {return null;}
  return { oldName, newName };
}

/** Escape a string for use inside a RegExp source. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Files whose mentions of the old name are history or generated, not code. */
function isIgnoredPath(path: string): boolean {
  const norm = path.replace(/\\/g, '/');
  if (/(?:^|\/)\.git\//.test(norm)) {return true;}
  const leaf = norm.split('/').pop() ?? norm;
  if (/^(?:CHANGELOG|CHANGES|HISTORY|README)(?:\.[\w]+)?$/i.test(leaf)) {return true;}
  if (/(?:^|\/)docs?\/.*\.mdx?$/i.test(norm)) {return true;}
  if (/^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum|packages\.lock\.json)$/i.test(leaf)) {return true;}
  if (/\.lock$/i.test(leaf)) {return true;}
  return false;
}

const MAX_INSPECT_CHARS = 4096;

/**
 * Parse `search_code`-style output (`path:line:text`, ripgrep/grep -n
 * format) and return `path:line` entries whose text still contains the old
 * identifier as a whole word, skipping changelogs, READMEs, docs markdown,
 * lock files and the .git directory. Only the first 4 KB is inspected.
 * `workspaceRoot`, when given, is stripped from absolute paths for display.
 */
export function renameLeftoverHits(searchOutput: string, oldName: string, workspaceRoot?: string): string[] {
  if (!searchOutput || !oldName) {return [];}
  const word = new RegExp(`(?<![\\w$])${escapeRegExp(oldName)}(?![\\w$])`);
  const root = workspaceRoot ? workspaceRoot.replace(/[\\/]+$/, '') : '';
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const line of searchOutput.slice(0, MAX_INSPECT_CHARS).split(/\r?\n/)) {
    const m = /^(.+?):(\d+)[:-](.*)$/.exec(line);
    if (!m) {continue;}
    let path = m[1].trim();
    if (root && (path.startsWith(root + '/') || path.startsWith(root + '\\'))) {
      path = path.slice(root.length + 1);
    }
    if (isIgnoredPath(path)) {continue;}
    if (!word.test(m[3])) {continue;}
    const entry = `${path}:${m[2]}`;
    if (seen.has(entry)) {continue;}
    seen.add(entry);
    hits.push(entry);
  }
  return hits;
}
