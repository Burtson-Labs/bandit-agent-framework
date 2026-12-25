/**
 * The seasonal effect on an empty start surface: a few falling flakes, or a
 * few small bursts, on a canvas behind the text. One short show, ended early
 * by any key, never repeated; nothing is left running or in the page after it.
 *
 * Plain DOM, no framework. This file is kept byte-identical in bandit-stealth
 * and bandit-agent-framework, and a test in each pins its SHA-256: change both
 * together.
 */
export const SEASONAL_SHOW_MS = 20_000;
const FADE_MS = 1_500;
/** About 30 frames a second is enough for something this slow. */
const FRAME_MS = 33;
const FIREWORK_COLOURS = ['#c49a3a', '#b8604a', '#5f86b0'];

interface Flake {
  x: number;
  y: number;
  radius: number;
  speed: number;
  sway: number;
}

function drawSnow(
  g: CanvasRenderingContext2D,
  flakes: Flake[],
  t: number,
  width: number,
  height: number,
  colour: string,
): void {
  g.fillStyle = colour;
  for (const f of flakes) {
    const y = ((f.y * height + (f.speed * t) / 1000) % (height + 8)) - 4;
    const x = f.x * width + Math.sin(t / 1400 + f.sway) * 8;
    g.beginPath();
    g.arc(x, y, f.radius, 0, Math.PI * 2);
    g.fill();
  }
}

const BURST_EVERY_MS = 1_100;
const BURST_MS = 1_900;
const SPARKS = 18;

function drawFireworks(
  g: CanvasRenderingContext2D,
  t: number,
  width: number,
  height: number,
  alpha: number,
): void {
  for (let n = Math.max(0, Math.floor((t - BURST_MS) / BURST_EVERY_MS)); ; n++) {
    const age = (t - n * BURST_EVERY_MS) / BURST_MS;
    if (age < 0) {
      break;
    }
    if (age >= 1) {
      continue;
    }
    // Spread by the golden ratio: neighbours in time are far apart in place.
    const x = width * (0.12 + 0.76 * ((n * 0.618 + 0.3) % 1));
    const y = height * (0.12 + 0.3 * ((n * 0.382 + 0.1) % 1));
    const reach = Math.min(width, height) * 0.16 * (1 - (1 - age) ** 3);
    g.globalAlpha = alpha * (1 - age * age);
    g.fillStyle = FIREWORK_COLOURS[n % FIREWORK_COLOURS.length];
    for (let s = 0; s < SPARKS; s++) {
      const angle = (s / SPARKS) * Math.PI * 2;
      const r = s % 2 ? reach : reach * 0.62;
      g.beginPath();
      g.arc(x + Math.cos(angle) * r, y + Math.sin(angle) * r + age * age * 14, 1.6, 0, Math.PI * 2);
      g.fill();
    }
  }
}

/**
 * Run one show inside `host` (a positioned element). It ends by itself after
 * SEASONAL_SHOW_MS, or when `host` leaves the page; the returned function ends
 * it at once, and calling that again does nothing. Does nothing at all when the
 * person asked for reduced motion or the page has no canvas.
 */
export function playSeasonalShow(host: HTMLElement, effect: 'snow' | 'fireworks'): () => void {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const motion = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (!win || motion?.matches) {
    return () => undefined;
  }
  const canvas = doc.createElement('canvas');
  const g = canvas.getContext?.('2d');
  if (!g) {
    return () => undefined;
  }

  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.seasonal = effect;
  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    zIndex: '-1',
  });
  // Its own stacking context, so -1 is behind the text and above the background.
  const isolation = host.style.isolation;
  host.style.isolation = 'isolate';
  host.prepend(canvas);

  const colour = win.getComputedStyle(host).color || '#888';
  const flakes: Flake[] = Array.from({ length: 36 }, () => ({
    x: Math.random(),
    y: Math.random(),
    radius: 1 + Math.random() * 1.4,
    speed: 14 + Math.random() * 22,
    sway: Math.random() * Math.PI * 2,
  }));

  let frame = 0;
  let shown = 0; // time on screen; a hidden window does not use it up
  let last: number | null = null;
  let ended = false;

  const draw = (now: number): void => {
    frame = 0;
    if (ended) {
      return;
    }
    // The surface went away (a file opened): nothing to draw on.
    if (!canvas.isConnected) {
      end();
      return;
    }
    if (last === null) {
      last = now;
    }
    if (now - last >= FRAME_MS || shown === 0) {
      shown += now - last;
      last = now;
      if (shown >= SEASONAL_SHOW_MS) {
        end();
        return;
      }
      const ratio = win.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const w = Math.round(width * ratio);
      const h = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const alpha = 0.4 * Math.min(1, shown / FADE_MS, (SEASONAL_SHOW_MS - shown) / FADE_MS);
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, width, height);
      g.globalAlpha = alpha;
      if (effect === 'snow') {
        drawSnow(g, flakes, shown, width, height, colour);
      } else {
        drawFireworks(g, shown, width, height, alpha * 1.6);
      }
    }
    frame = win.requestAnimationFrame(draw);
  };
  const onVisibility = (): void => {
    if (doc.hidden) {
      if (frame) {
        win.cancelAnimationFrame(frame);
      }
      frame = 0;
      last = null;
    } else if (!frame && !ended) {
      frame = win.requestAnimationFrame(draw);
    }
  };
  function end(): void {
    if (ended) {
      return;
    }
    ended = true;
    if (frame) {
      win!.cancelAnimationFrame(frame);
    }
    frame = 0;
    win!.removeEventListener('keydown', end, true);
    doc.removeEventListener('visibilitychange', onVisibility);
    motion?.removeEventListener?.('change', end);
    canvas.remove();
    host.style.isolation = isolation;
  }
  // Capture: a key the composer or a dialog consumes still ends the show.
  win.addEventListener('keydown', end, true);
  doc.addEventListener('visibilitychange', onVisibility);
  motion?.addEventListener?.('change', end);
  onVisibility();
  return end;
}
