import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatFeedLanding } from '../../src/components/ChatFeedLanding';
import { playSeasonal, resetSeasonalForTests } from '../../src/seasonal/playSeasonal';
import { seasonalEffectAt } from '../../src/seasonal/seasonalRule';

const SNOWY = new Date(2026, 11, 10, 12);
let frames: Map<number, FrameRequestCallback>;
let reduced: boolean;
let hidden: boolean;

beforeEach(() => {
  frames = new Map();
  reduced = false;
  hidden = false;
  let next = 1;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(next, cb);
    return next++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);
  vi.useFakeTimers({ toFake: ['Date'], now: SNOWY });
  resetSeasonalForTests();
});
afterEach(() => {
  cleanup();
  document.body.className = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const landing = (seasonalEffects?: boolean) =>
  render(
    <ChatFeedLanding
      heroLogoSrc="logo.png"
      ollamaStatus="ready"
      providerKind="bandit"
      ollamaModelMissing={undefined}
      onSuggestPrompt={() => undefined}
      seasonalEffects={seasonalEffects}
    />
  );
const canvas = () => document.querySelector('canvas');

describe('the seasonal effect on the empty chat', () => {
  it('shows behind the text, hidden from the mouse and from assistive tools', () => {
    landing(true);
    expect(canvas()?.dataset.seasonal).toBe('snow');
    expect(canvas()?.style.pointerEvents).toBe('none');
    expect(canvas()?.style.zIndex).toBe('-1');
    expect(canvas()?.getAttribute('aria-hidden')).toBe('true');
    expect(frames.size).toBe(1);
  });

  it('is gone, frames and all, once a message replaces the landing, and does not come back', () => {
    const first = landing(true);
    first.unmount();
    expect(canvas()).toBeNull();
    expect(frames.size).toBe(0);
    landing(true);
    expect(canvas()).toBeNull();
  });

  it('ends on the first key', () => {
    landing(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    expect(canvas()).toBeNull();
    expect(frames.size).toBe(0);
  });

  it('waits while the window is hidden', () => {
    hidden = true;
    landing(true);
    expect(frames.size).toBe(0);
  });

  it('is off unless the host says it is on', () => {
    landing(false);
    landing(undefined);
    expect(canvas()).toBeNull();
  });

  it.each(['vscode-using-screen-reader', 'vscode-reduce-motion'])('never with %s', (name) => {
    document.body.classList.add(name);
    landing(true);
    expect(canvas()).toBeNull();
  });

  it('never with the system set to reduced motion', () => {
    reduced = true;
    landing(true);
    expect(canvas()).toBeNull();
  });

  it('shows nothing on an ordinary day', () => {
    playSeasonal(document.body, new Date(2026, 5, 1));
    expect(canvas()).toBeNull();
  });
});

describe('the dates', () => {
  const at = (mo: number, d: number, h = 0, mi = 0) => seasonalEffectAt(new Date(2026, mo - 1, d, h, mi));
  it('snow 1 December to 5 January, fireworks from 18:00 on the 31st through 1 January', () => {
    expect(at(11, 30, 23, 59)).toBeNull();
    expect(at(12, 1)).toBe('snow');
    expect(at(12, 31, 17, 59)).toBe('snow');
    expect(at(12, 31, 18)).toBe('fireworks');
    expect(at(1, 1, 23, 59)).toBe('fireworks');
    expect(at(1, 2)).toBe('snow');
    expect(at(1, 5, 23, 59)).toBe('snow');
    expect(at(1, 6)).toBeNull();
  });

  it('are the same files as in bandit-stealth (change both, then both digests)', () => {
    const sha = (file: string) =>
      createHash('sha256').update(readFileSync(path.resolve(__dirname, '../../src/seasonal', file))).digest('hex');
    expect(sha('seasonalRule.ts')).toBe('cd615618010a1d768f8d419d27a10ac6d463babd59d97e319a0b97d9ef1e4e77');
    expect(sha('seasonalCanvas.ts')).toBe('2d4ad2f90c969649048db2ecfd874ebbb755bd596b547f25f66dc90ddd673d0a');
  });
});
