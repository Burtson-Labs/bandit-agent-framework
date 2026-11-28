/**
 * The home folder as a workspace.
 *
 * Opened in the home folder, a workspace's `.bandit` IS `~/.bandit`: the
 * user's own settings, next to the trust store only the user writes. Before
 * 2026-11-28 `loadHookSettings` read `~/.bandit/settings.json` there twice,
 * once as the global file and once as an untrusted workspace file, so every
 * host warned that the user's own allow rules were ignored, and a trusted
 * home would have run each hook twice. `isHomeFolder` is how the loaders
 * recognise that one folder.
 *
 * Only the home folder itself: a folder under it is a workspace like any
 * other (a project in `~/code/app` with its own `.bandit` stays untrusted
 * until trusted), and no loader walks up from the workspace into `~`.
 *
 * "The same folder" means the same folder on disk, so the comparison
 * survives the ways one folder gets spelled differently: symlinks, a
 * trailing separator, `.` segments, case on case-insensitive volumes
 * (macOS, Windows), and Windows 8.3 short names (`C:\Users\HOMEUS~1`). The
 * spelling is compared first (normalizeWorkspaceRoot resolves symlinks and,
 * on Windows, long names and case); when that differs, the folders are the
 * same if they have one inode on one device.
 *
 * A bare Windows drive (`C:`) means the current folder on that drive to
 * `path.resolve`; here it means the drive's root, because that is what a
 * user who opens or trusts `C:` is pointing at.
 *
 * Ported from the Stealth CLI (bandit-stealth 72f7ecef, CLI 1.7.557), so the
 * CLI, the VS Code extension and every other host agree.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { normalizeWorkspaceRoot } from './workspaceTrust';

/**
 * Path rules to apply. Defaults to this process's platform; tests pass
 * `win32` to check Windows spellings on any machine. A platform other than
 * the running one compares spellings only (there is no disk to ask).
 */
export interface FolderPathOptions {
  platform?: NodeJS.Platform;
}

const BARE_DRIVE = /^[a-zA-Z]:$/;

function flavor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** Absolute spelling of a folder; a bare `C:` is the root of drive C. */
function absoluteFolder(p: string, platform: NodeJS.Platform): string {
  if (platform === 'win32' && BARE_DRIVE.test(p)) {return p + '\\';}
  return flavor(platform).resolve(p);
}

/**
 * One spelling per folder. On this machine that is normalizeWorkspaceRoot
 * (symlinks resolved, no trailing separator, lower-case on Windows). For
 * another platform's rules: resolved, trailing separators trimmed except a
 * root's, lower-case on Windows.
 */
function folderKey(p: string, platform: NodeJS.Platform): string {
  const abs = absoluteFolder(p, platform);
  if (platform === process.platform) {return normalizeWorkspaceRoot(abs);}
  const P = flavor(platform);
  const root = P.parse(abs).root;
  const trimmed = abs.length > root.length ? abs.replace(/[\\/]+$/, '') : abs;
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/** Trailing separators off, for comparing a root with its own spelling. */
function trimSeparators(p: string): string {
  return p.replace(/[\\/]+$/, '');
}

function sameInode(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a, { bigint: true });
    const sb = fs.statSync(b, { bigint: true });
    return sa.isDirectory() && sa.ino !== 0n && sa.ino === sb.ino && sa.dev === sb.dev;
  } catch {
    return false;
  }
}

/** Same folder on disk: one spelling after normalising, or one inode. */
export function isSameFolder(a: string, b: string, opts: FolderPathOptions = {}): boolean {
  const platform = opts.platform ?? process.platform;
  if (folderKey(a, platform) === folderKey(b, platform)) {return true;}
  // Case on a case-insensitive volume, an 8.3 short name, a hard-linked or
  // bind-mounted path: the spelling differs, the folder does not.
  if (platform !== process.platform) {return false;}
  return sameInode(absoluteFolder(a, platform), absoluteFolder(b, platform));
}

/**
 * True when `dir` is the home folder, whose `.bandit` holds the user's own
 * settings. `homeDir` defaults to `os.homedir()`; hosts that override the
 * global settings location (tests) pass the same value here.
 */
export function isHomeFolder(dir: string, homeDir?: string, opts: FolderPathOptions = {}): boolean {
  return isSameFolder(dir, homeDir ?? os.homedir(), opts);
}

/** A drive or volume root: `/`, `C:\`, a bare `C:`, a UNC share root. */
export function isFilesystemRoot(dir: string, opts: FolderPathOptions = {}): boolean {
  const platform = opts.platform ?? process.platform;
  const key = folderKey(dir, platform);
  return trimSeparators(flavor(platform).parse(key).root) === trimSeparators(key);
}

/**
 * True for a folder whose trust would cover the home folder or a whole
 * drive: the home folder, any folder above it, or a filesystem root.
 * Trusting one would trust every repository under it, so hosts refuse it
 * and `trustWorkspace` throws. The home folder needs no trust anyway: its
 * `.bandit` is the user's own settings and always loads in full.
 */
export function isTooBroadToTrust(dir: string, homeDir?: string, opts: FolderPathOptions = {}): boolean {
  const platform = opts.platform ?? process.platform;
  const home = homeDir ?? os.homedir();
  if (isFilesystemRoot(dir, opts)) {return true;}
  if (isHomeFolder(dir, home, opts)) {return true;}
  // A folder above home: compare `dir` with each of home's parents, so the
  // same spellings count here as for home itself (`/users` on macOS,
  // `C:\DOCUME~1`).
  const P = flavor(platform);
  let parent = folderKey(home, platform);
  for (let next = P.dirname(parent); next !== parent; next = P.dirname(parent)) {
    parent = next;
    if (isSameFolder(dir, parent, opts)) {return true;}
  }
  return false;
}
