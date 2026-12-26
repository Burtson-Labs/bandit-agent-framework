/**
 * The project's `.bandit/` folder holds two kinds of things: files a team may
 * want in git (settings.json, mcp-servers.json, skills, memory) and per-user
 * logs and state that should never be committed (turn logs with prompt text,
 * tool arguments and excerpts of file contents; edit checkpoints; backups).
 *
 * Before 2026-10-21 nothing kept the second kind out of git: `git status`
 * showed `?? .bandit/`, and a routine `git add -A && git push` published the
 * turn logs. Now, when Bandit creates `.bandit/` or one of its per-user
 * folders, it also writes `.bandit/.gitignore` for those folders, unless a
 * `.gitignore` is already there. A file that a person edited is never changed.
 */
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * A new entry starts with `/`: it holds for the top of `.bandit` only, and a
 * skill or memory folder may use the same name. Stealth IDE keeps this text
 * word for word (bandit-stealth `src/local/banditGitignore.ts`).
 */
export const PROJECT_GITIGNORE = [
  '# Written by Bandit. Once you edit this file, Bandit leaves it alone. Empty',
  '# it to ignore nothing; if you delete it, Bandit can write it again.',
  '# Per-user logs and local state. They can contain prompts, tool arguments',
  '# and excerpts of file contents, so they are kept out of git.',
  '# Not listed, so that a team can share them: settings.json, skills, memory',
  '# and the like. Look for access tokens in mcp-servers.json before you commit',
  '# it.',
  'turns/',
  'checkpoints/',
  'sessions/',
  'backups/',
  'artifacts/',
  'tmp/',
  'cache/',
  'pastes/',
  'graph-run.json',
  '*.log',
  '*.local.json',
  '*.tmp',
  '*.tmp-*',
  '/tool-details/',
  '/active-turns/',
  '/plans/',
  '/migration-preview/',
  '/agent-report.json',
  '/embeddings.json',
  '/workspace-index-v1.json',
  ''
].join('\n');

/** Windows' rules on Windows, else this system's. */
const rules = (): path.PlatformPath => (process.platform === 'win32' ? path.win32 : path);

/**
 * The same path without Windows' extended-length or device prefix. A recursive
 * mkdir there names the first folder it made as `\\?\W:\x` or
 * `\\?\UNC\server\share\x`, which no plain path equals.
 */
function plainPath(p: string): string {
  if (process.platform !== 'win32') return path.resolve(p);
  const bare = p
    .replace(/\//g, '\\')
    .replace(/^\\\\[?.]\\(?:(UNC)\\|(?=[a-z]:))/i, (_, unc?: string) => (unc ? '\\\\' : ''));
  return path.win32.resolve(bare);
}

/** Whether `created` is `<workspace>/.bandit` or a folder directly in it. */
function isTopLevel(workspaceRoot: string, created: string): boolean {
  const p = rules();
  // On Windows `relative` takes upper and lower case for the same.
  const rest = p.relative(p.join(plainPath(workspaceRoot), '.bandit'), plainPath(created));
  return !rest.includes(p.sep);
}

/** Projects this process has looked at. */
const looked = new Set<string>();

function firstUse(workspaceRoot: string): boolean {
  const root = plainPath(workspaceRoot);
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  if (looked.has(key)) return false;
  looked.add(key);
  return true;
}

/**
 * Only into the project's own `.bandit`: not through a link (or a junction)
 * that leads elsewhere, and not over or through anything named .gitignore.
 */
function writeProjectGitignore(workspaceRoot: string): boolean {
  const p = rules();
  const banditDir = p.join(p.resolve(workspaceRoot), '.bandit');
  const file = p.join(banditDir, '.gitignore');
  try {
    if (!fs.lstatSync(banditDir).isDirectory()) return false;
    if (fs.lstatSync(file, { throwIfNoEntry: false })) return false;
    fs.writeFileSync(file, PROJECT_GITIGNORE, { encoding: 'utf-8', flag: 'wx' });
    return true;
  } catch {
    // EEXIST (keep the user's file) or an unwritable folder.
    return false;
  }
}

/**
 * Write `<workspace>/.bandit/.gitignore` unless one exists. Never throws:
 * a read-only workspace must not break the agent.
 */
export async function ensureProjectGitignore(workspaceRoot: string): Promise<boolean> {
  return writeProjectGitignore(workspaceRoot);
}

/**
 * SHA-256 of each list that a released version wrote, the present one not
 * among them. When PROJECT_GITIGNORE changes, the one before it goes here.
 */
const EARLIER_LISTS = new Set([
  // host-kit 0.4.73 to 0.4.98, CLI 1.7.501, extension 1.7.455, Stealth IDE 0.2.143
  'b766ad8da4dac5f203de1e671b68dba742e934c3811367a1f8927bd92bc4bde0',
  // The same with CRLF: out of git on Windows, with core.autocrlf.
  '10be2b179606b28af3b3a60919a3109ad745c4f22cec6bb9c5fb932b26e348d3'
]);

/**
 * Exchange a `.gitignore` that is byte for byte a list Bandit wrote earlier
 * for the present one, with the line ends it had. Any other file is a person's and stays: an edited or
 * empty one, a link, one with a second name, a read-only one, another
 * account's. The write is whole or not at all.
 */
function updateProjectGitignore(workspaceRoot: string): void {
  const p = rules();
  const banditDir = p.join(p.resolve(workspaceRoot), '.bandit');
  const file = p.join(banditDir, '.gitignore');
  // A name that every list ignores, should a crash leave it.
  const temporary = p.join(banditDir, `gitignore.${randomUUID()}.tmp.local.json`);
  try {
    if (!fs.lstatSync(banditDir).isDirectory()) return;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink > 1 || stat.size > 4096) return;
    if (process.getuid && stat.uid !== process.getuid()) return;
    const isEarlier = () =>
      EARLIER_LISTS.has(createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    if (!isEarlier()) return;
    const crlf = fs.readFileSync(file).includes('\r\n');
    const list = crlf ? PROJECT_GITIGNORE.replace(/\n/g, '\r\n') : PROJECT_GITIGNORE;
    fs.accessSync(file, fs.constants.W_OK);
    try {
      fs.writeFileSync(temporary, list, { encoding: 'utf-8', flag: 'wx' });
      fs.chmodSync(temporary, stat.mode & 0o777);
      // Edited in the meantime: that stays.
      if (isEarlier()) fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  } catch {
    // No file, or a folder that cannot be written: the next session tries again.
  }
}

/**
 * Up to host-kit 0.4.98 the file was never written on Windows. So there, the
 * first use of a project in a session adds it when it is missing. A file that
 * exists is kept, an empty one too. On every system the first use brings a
 * list from an older version up to date.
 */
function afterMkdir(workspaceRoot: string, created: string | undefined): void {
  const first = firstUse(workspaceRoot);
  const add = first && process.platform === 'win32';
  if (add || (created && isTopLevel(workspaceRoot, created))) writeProjectGitignore(workspaceRoot);
  if (first) updateProjectGitignore(workspaceRoot);
}

/**
 * `mkdir -p` for a folder inside `<workspace>/.bandit/`. When this call
 * creates `.bandit/` itself or one of its top-level folders (turns/,
 * checkpoints/, ...), it also writes `.bandit/.gitignore` (see above).
 * Creating a deeper folder under an existing one does not, so a user who
 * deleted the file is not overruled on every turn. On Windows the first use
 * of a project in a session writes it too.
 */
export async function mkdirInProjectBandit(workspaceRoot: string, dir: string): Promise<void> {
  afterMkdir(workspaceRoot, await fs.promises.mkdir(dir, { recursive: true }));
}

/** Synchronous `mkdirInProjectBandit`, for callers that cannot await. */
export function mkdirInProjectBanditSync(workspaceRoot: string, dir: string): void {
  afterMkdir(workspaceRoot, fs.mkdirSync(dir, { recursive: true }));
}
