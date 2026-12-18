import { describe, expect, it } from 'vitest';
import {
  BANDIT_FENCE,
  banditFence,
  closeOpenBanditFence,
  findBanditFences,
  hasOpenBanditFence,
  stripBanditFenceBlocks,
  stripReasoningFences
} from '../src/tools/banditFences';
import { stripReasoningChannels } from '../src/tools/tool-use-parser';

const FOUR_WITH_INNER =
  'Before\n````bandit-reasoning\nI could run:\n```bash\nls -la\n```\nthen check it.\n````\nAfter';

describe('bandit-* fences', () => {
  it('hosts emit four backticks', () => {
    expect(BANDIT_FENCE).toBe('````');
    expect(banditFence('bandit-tl', '{}')).toBe('````bandit-tl\n{}\n````');
  });

  it('a four-backtick block holding a literal ``` fence parses whole', () => {
    const [f] = findBanditFences(FOUR_WITH_INNER);
    expect(f).toMatchObject({ kind: 'bandit-reasoning', ticks: 4, closed: true });
    expect(f.body).toBe('I could run:\n```bash\nls -la\n```\nthen check it.');
    expect(stripReasoningFences(FOUR_WITH_INNER)).toBe('Before\n\nAfter');
    expect(stripReasoningChannels(FOUR_WITH_INNER)).toBe('Before\n\nAfter');
  });

  it('old three-backtick blocks still parse', () => {
    const text = 'intro\n```bandit-reasoning\nhidden\n```\nouter';
    expect(findBanditFences(text)[0]).toMatchObject({ ticks: 3, body: 'hidden', closed: true });
    expect(stripReasoningFences(text)).toBe('intro\n\nouter');
  });

  it('an unterminated block runs to the end; hasOpenBanditFence sees it', () => {
    const text = 'shown\n````bandit-reasoning\nthinking\n```\nmore';
    expect(hasOpenBanditFence(text, 'bandit-reasoning')).toBe(true);
    expect(stripReasoningFences(text)).toBe('shown\n');
    expect(hasOpenBanditFence(text + '\n````\n', 'bandit-reasoning')).toBe(false);
  });

  it('strips only the named kinds', () => {
    const text = 'a\n````bandit-tl\n{"x":1}\n````\nb\n```ts\nx\n```\nc';
    expect(stripBanditFenceBlocks(text, ['bandit-tl'])).toBe('a\n\nb\n```ts\nx\n```\nc');
    expect(stripBanditFenceBlocks(text, ['bandit-run'])).toBe(text);
  });

  it('closeOpenBanditFence closes with the opener\'s own tick count', () => {
    expect(closeOpenBanditFence('a\n````bandit-reasoning\nx\n```\n', 'bandit-reasoning')).toBe(
      'a\n````bandit-reasoning\nx\n```\n````\n'
    );
    expect(closeOpenBanditFence('```bandit-reasoning\nx  ', 'bandit-reasoning')).toBe('```bandit-reasoning\nx\n```\n');
    const closed = '````bandit-reasoning\nx\n````\n';
    expect(closeOpenBanditFence(closed, 'bandit-reasoning')).toBe(closed);
  });
});
