/**
 * @-mentions — detect `@path/to/file` patterns in user input and inline the
 * file contents into the prompt so the model sees them in the first turn.
 *
 * user> explain @src/auth.ts
 * → prompt becomes: "explain @src/auth.ts\n\n[File: src/auth.ts]\n<content>"
 *
 * Images (png/jpg/etc.) are NOT inlined as text — doing so dumps raw binary
 * bytes decoded as UTF-8 into the prompt, and the model interprets the
 * resulting gibberish as corrupt data. Instead, image mentions are
 * collected into `images[]` as base64 data URLs so the caller can
 * forward them on the provider's `images` field (Ollama vision models
 * accept this; Bandit cloud forwards through to the gateway).
 */

import * as fs from "fs";
import * as path from "path";
import { redactSecretsString } from "@burtson-labs/agent-core";

// A mention starts at the beginning of the input, after whitespace, or after
// an opening bracket or quote: `(see @a.png)`, `"@a.png"`. An `@` inside a
// word (an email address) is never a mention.
const MENTION_REGEX = /(?:^|[\s([{"'`])@([^\s@]+)/g;

/**
 * Sentence punctuation and closing brackets/quotes a mention picks up when it
 * ends a sentence or a parenthesis: `look at @shot.png.`, `(@a.ts)`,
 * `@a.ts, @b.ts`. Until host-kit 0.4.83 the period stayed in the path, the
 * file was not found and the image or file was silently not attached.
 */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}>"'`…]+$/;

/**
 * The path a mention names: as written when that file exists (a file may
 * really end in `.`), else with trailing punctuation removed one character at
 * a time, else (nothing exists) with all of it removed, for a clean "not
 * found" report.
 */
async function resolveMentionPath(raw: string, cwd: string): Promise<string> {
  let candidate = raw;
  for (;;) {
    try {
      const abs = path.isAbsolute(candidate)
        ? candidate
        : path.resolve(cwd, candidate);
      if ((await fs.promises.stat(abs)).isFile()) {
        return candidate;
      }
    } catch {
      /* not there: try without the last punctuation character */
    }
    if (!TRAILING_PUNCTUATION.test(candidate)) {
      break;
    }
    candidate = candidate.slice(0, -1);
    if (!candidate) {
      break;
    }
  }
  return raw.replace(TRAILING_PUNCTUATION, "") || raw;
}

/** True when `abs` is `root` or inside it (not a sibling sharing its prefix). */
function isInside(root: string, abs: string): boolean {
  const rel = path.relative(root, abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * redact secrets from @-mentioned file content with the
 * same opt-out as the rest of the redactor (`BANDIT_NO_SECRET_REDACTION=1`).
 * Pulled into a helper so the env check happens once per mention pass.
 */
function applyMentionSecretRedaction(text: string): string {
  if (/^(1|true)$/i.test(process.env.BANDIT_NO_SECRET_REDACTION ?? "")) {
    return text;
  }
  if (!text || text.length === 0) {
    return text;
  }
  return redactSecretsString(text);
}
const MAX_FILE_BYTES = 64 * 1024; // 64 KB per mention
const MAX_MENTIONS = 8;
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|heic|bmp)$/i;

export interface ExpandedPrompt {
  prompt: string;
  mentions: {
    path: string;
    bytes: number;
    ok: boolean;
    kind?: "text" | "image";
  }[];
  /**
   * Base64-encoded payloads for any image mentions in the prompt, in the
   * order they appeared. Empty when no images were attached. Caller is
   * responsible for forwarding these to the provider — the prompt text
   * only contains a `[Image: path]` placeholder so the model has a label
   * to anchor references to.
   */
  images: string[];
}

export async function expandMentions(
  input: string,
  cwd: string,
): Promise<ExpandedPrompt> {
  const matches = [...input.matchAll(MENTION_REGEX)].slice(0, MAX_MENTIONS);
  if (matches.length === 0) {
    return { prompt: input, mentions: [], images: [] };
  }

  const seen = new Set<string>();
  const sections: string[] = [];
  const mentions: ExpandedPrompt["mentions"] = [];
  const images: string[] = [];

  for (const m of matches) {
    const rel = await resolveMentionPath(m[1], cwd);
    if (seen.has(rel)) {
      continue;
    }
    seen.add(rel);

    const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel);
    // Guard: don't read outside the workspace (`/repo2` is not inside `/repo`).
    if (!isInside(path.resolve(cwd), abs)) {
      mentions.push({ path: rel, bytes: 0, ok: false });
      continue;
    }

    try {
      const stat = await fs.promises.stat(abs);
      if (!stat.isFile()) {
        mentions.push({ path: rel, bytes: 0, ok: false });
        continue;
      }
      const raw = await fs.promises.readFile(abs);
      // Image branch: encode + register as attachment, emit a short
      // placeholder so the prompt doesn't contain binary gibberish.
      if (IMAGE_EXT.test(rel)) {
        images.push(raw.toString("base64"));
        sections.push(`[Image attached: ${rel} — ${raw.byteLength} bytes]`);
        mentions.push({
          path: rel,
          bytes: raw.byteLength,
          ok: true,
          kind: "image",
        });
        continue;
      }
      const truncated = raw.byteLength > MAX_FILE_BYTES;
      const rawContent = raw.subarray(0, MAX_FILE_BYTES).toString("utf-8");
      // redact secrets from @-mentioned file content before
      // it lands in the user message. @-mentions inline file content
      // into the prompt body verbatim; without this pass, dropping
      // `@.env` or `@~/.aws/credentials` into the composer would ship
      // every key in there to the model context and the session log.
      // Same redactor that runs on tool-result output, applied here
      // for parity. Opt-out via BANDIT_NO_SECRET_REDACTION env.
      const content = applyMentionSecretRedaction(rawContent);
      const suffix = truncated
        ? `\n… (truncated, full file is ${raw.byteLength} bytes)`
        : "";
      sections.push(`[File: ${rel}]\n\`\`\`\n${content}${suffix}\n\`\`\``);
      mentions.push({
        path: rel,
        bytes: raw.byteLength,
        ok: true,
        kind: "text",
      });
    } catch {
      mentions.push({ path: rel, bytes: 0, ok: false });
    }
  }

  const body =
    sections.length > 0 ? `${input}\n\n${sections.join("\n\n")}` : input;
  return { prompt: body, mentions, images };
}
