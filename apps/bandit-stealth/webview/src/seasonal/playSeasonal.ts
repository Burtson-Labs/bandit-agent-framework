import { playSeasonalShow } from "./seasonalCanvas";
import { seasonalEffectAt } from "./seasonalRule";

let shown = false;

/**
 * Today's seasonal effect behind the empty chat, if there is one: once each
 * time the panel loads. VS Code says in the body's classes when it uses a
 * screen reader or its own reduced-motion setting; the system's reduced-motion
 * setting is checked by the show itself.
 */
export function playSeasonal(host: HTMLElement, now = new Date()): () => void {
  const body = document.body.classList;
  const quiet = body.contains("vscode-using-screen-reader") || body.contains("vscode-reduce-motion");
  const effect = shown || quiet ? null : seasonalEffectAt(now);
  if (!effect) {
    return () => undefined;
  }
  shown = true;
  return playSeasonalShow(host, effect);
}

export function resetSeasonalForTests(): void {
  shown = false;
}
