/**
 * Node side of the shared path canonicaliser (agent-core security/pathCanon.ts):
 * the `fs` it resolves symlinks through, and the options a Node host passes to
 * every matcher so they agree on which file a path names.
 */
import * as fs from 'fs';
import * as os from 'os';
import { defaultCaseInsensitive, toolPathTargets, type PathCanonOptions, type PathFsOps } from '@burtson-labs/agent-core';
import { PATH_PERMISSION_TOOLS, type PermissionPathContext } from './permissions';

/** lstat/readlink/readdir on the real disk. Never throws. */
export const nodePathFs: PathFsOps = {
  lstat(p) {
    try {
      const s = fs.lstatSync(p);
      if (s.isSymbolicLink()) return 'symlink';
      if (s.isDirectory()) return 'dir';
      if (s.isFile()) return 'file';
      return 'other';
    } catch {
      return null;
    }
  },
  readlink(p) {
    try {
      return fs.readlinkSync(p);
    } catch {
      return null;
    }
  },
  readdir(p) {
    try {
      return fs.readdirSync(p);
    } catch {
      return null;
    }
  }
};

/**
 * Canonicalisation options for a Node host: the workspace root, the home
 * directory, case folding where the platform's filesystems ignore case
 * (macOS, Windows), Windows path rules on Windows, and symlink resolution.
 */
export function nodePathCanonOptions(
  workspaceRoot: string | undefined,
  platform: NodeJS.Platform = process.platform
): PathCanonOptions {
  return {
    workspaceRoot,
    homeDir: os.homedir(),
    caseInsensitive: defaultCaseInsensitive(platform),
    windows: platform === 'win32',
    fs: nodePathFs
  };
}

/**
 * The 5th argument of `evaluatePermission` for one call: canonicalisation for
 * this host plus every path a path tool touches (`apply_patch` bodies included;
 * other tools keep their ordinary primary matching).
 */
export function permissionPathContext(
  call: { name: string; params?: Record<string, unknown> },
  workspaceRoot: string | undefined,
  platform: NodeJS.Platform = process.platform
): PermissionPathContext {
  const paths = PATH_PERMISSION_TOOLS.has(call.name) ? toolPathTargets(call.name, call.params ?? {}) : [];
  return { ...nodePathCanonOptions(workspaceRoot, platform), ...(paths.length ? { paths } : {}) };
}
