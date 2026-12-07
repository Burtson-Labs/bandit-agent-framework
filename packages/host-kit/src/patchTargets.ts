import { toolPathTargets } from '@burtson-labs/agent-core';

/**
 * Every path a write-family call could land on.
 *
 * `write_file` / `apply_edit` / `replace_range` / `delete_file` name their
 * target in `path`. `apply_patch` does not have to: it accepts a whole patch
 * whose targets live in `+++ b/<path>` headers (unified diff) or
 * `*** Update|Add|Delete File: <path>` lines (Codex envelope), with `path` as
 * an optional override. Reading only `params.path` would leave a patch-shaped
 * bypass wide open — for the privileged-config guard and for the risk
 * classifier alike — so the patch body is parsed for targets too. Shared so
 * the two never disagree about what a patch touches.
 */
export function patchTargets(params: Record<string, string>): string[] {
  // The shared parser (agent-core security/pathCanon.ts) also reads
  // `--- a/<path>` (a unified-diff delete names its file only there),
  // `*** Move to:` and a patch passed as `input`.
  return toolPathTargets('apply_patch', {
    path: params.path,
    patch: params.patch,
    input: params.input
  });
}
