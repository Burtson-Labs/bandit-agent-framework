import { describe, expect, it } from 'vitest';

import { splitPermissionSegments } from '../src/utils/permissionSegments';

const card = JSON.stringify({ type: 'bandit:permission', id: 'perm-1', tool: 'run_command', primary: 'x' });

describe('bandit-permission fences', () => {
  it('reads a four-backtick card and leaves no stray backticks', () => {
    const segs = splitPermissionSegments(`Before\n\n\`\`\`\`bandit-permission\n${card}\n\`\`\`\`\nAfter`);
    expect(segs.map((s) => s.kind)).toEqual(['text', 'permission', 'text']);
    expect(segs[0]).toEqual({ kind: 'text', text: 'Before\n\n' });
    expect(segs[2]).toEqual({ kind: 'text', text: '\nAfter' });
  });

  it('still reads a three-backtick card from an older host', () => {
    const segs = splitPermissionSegments(`\`\`\`bandit-permission\n${card}\n\`\`\``);
    expect(segs).toHaveLength(1);
    expect(segs[0].kind).toBe('permission');
  });
});
