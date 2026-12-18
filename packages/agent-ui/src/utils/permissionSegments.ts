import type { BanditPermissionPayload } from "../components/PermissionCard.js";

// Matches the fenced markdown block the extension injects for permission
// prompts: ````bandit-permission\n{...json...}\n```` (four backticks since
// the fence hardening; three-backtick cards from older hosts still match).
// The closing run has the opener's own length (\1, not followed by another
// backtick), so a ``` inside the payload cannot end the block.
const PERMISSION_BLOCK_RE = /(`{3,4})bandit-permission\n([\s\S]*?)\n\1(?!`)/g;

export interface PermissionSegment { kind: "permission"; payload: BanditPermissionPayload }
export interface TextSegment { kind: "text"; text: string }
export type ContentSegment = PermissionSegment | TextSegment;

/** Split content into an ordered list of markdown-text and permission-card
 * segments so we can render each in-line in the correct position. */
export function splitPermissionSegments(content: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  let cursor = 0;
  PERMISSION_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PERMISSION_BLOCK_RE.exec(content)) !== null) {
    if (m.index > cursor) {
      segments.push({ kind: "text", text: content.slice(cursor, m.index) });
    }
    try {
      const payload = JSON.parse(m[2]) as BanditPermissionPayload;
      if (payload && payload.type === "bandit:permission" && typeof payload.id === "string") {
        segments.push({ kind: "permission", payload });
      } else {
        segments.push({ kind: "text", text: m[0] });
      }
    } catch {
      segments.push({ kind: "text", text: m[0] });
    }
    cursor = m.index + m[0].length;
  }
  if (cursor < content.length) {
    segments.push({ kind: "text", text: content.slice(cursor) });
  }
  return segments.length ? segments : [{ kind: "text", text: content }];
}
