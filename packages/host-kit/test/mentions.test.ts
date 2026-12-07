/**
 * @-mentions: a mention at the end of a sentence or inside brackets still
 * attaches its file (trailing punctuation is not part of the path), an
 * email address is never a mention, and nothing outside the workspace is
 * read, a sibling folder sharing the workspace's name prefix included.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { expandMentions } from "../src/mentions";

// 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
  "base64",
);

let root: string;
let ws: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-"));
  ws = path.join(root, "repo");
  fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
  fs.writeFileSync(path.join(ws, "docs", "shot.png"), PNG);
  fs.writeFileSync(path.join(ws, "notes.md"), "hello notes\n");
  fs.writeFileSync(
    path.join(ws, "odd."),
    "a file whose name ends in a period\n",
  );
  // A sibling whose path starts with the workspace's.
  fs.mkdirSync(path.join(root, "repo2"));
  fs.writeFileSync(path.join(root, "repo2", "secret.txt"), "outside\n");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("expandMentions", () => {
  it.each([
    "look at @docs/shot.png.",
    "look at @docs/shot.png,",
    "what does @docs/shot.png; show",
    "is it @docs/shot.png?",
    "see @docs/shot.png!",
    "shown here: @docs/shot.png:",
    "(see @docs/shot.png)",
    "(see @docs/shot.png).",
    "[@docs/shot.png]",
    "{@docs/shot.png}",
    '"@docs/shot.png"',
    "'@docs/shot.png'",
    "`@docs/shot.png`",
    "the screenshot @docs/shot.png… no wait @docs/shot.png.",
  ])("attaches the image in %j", async (input) => {
    const r = await expandMentions(input, ws);
    expect(r.images).toHaveLength(1);
    expect(r.mentions[0]).toMatchObject({
      path: "docs/shot.png",
      ok: true,
      kind: "image",
    });
    expect(r.prompt).toContain("[Image attached: docs/shot.png");
  });

  it("inlines a text file named at the end of a sentence", async () => {
    const r = await expandMentions("Summarise @notes.md.", ws);
    expect(r.mentions).toEqual([
      { path: "notes.md", bytes: 12, ok: true, kind: "text" },
    ]);
    expect(r.prompt).toContain("[File: notes.md]");
    expect(r.prompt).toContain("hello notes");
  });

  it("keeps a trailing period that is really part of the file name", async () => {
    const r = await expandMentions("read @odd.", ws);
    expect(r.mentions[0]).toMatchObject({ path: "odd.", ok: true });
  });

  it("reports a missing file without its punctuation, and attaches nothing", async () => {
    const r = await expandMentions("look at @docs/missing.png.", ws);
    expect(r.images).toEqual([]);
    expect(r.mentions).toEqual([
      { path: "docs/missing.png", bytes: 0, ok: false },
    ]);
  });

  it("counts one file named twice once", async () => {
    const r = await expandMentions("@notes.md and again @notes.md.", ws);
    expect(r.mentions).toHaveLength(1);
  });

  it("never treats an email address as a mention", async () => {
    const r = await expandMentions("mail lab@acme.example about it", ws);
    expect(r.mentions).toEqual([]);
    expect(r.prompt).toBe("mail lab@acme.example about it");
  });

  it("reads nothing outside the workspace, a prefix-sharing sibling included", async () => {
    const r = await expandMentions(
      `compare @../repo2/secret.txt and @${path.join(root, "repo2", "secret.txt")}.`,
      ws,
    );
    expect(r.mentions.every((m) => !m.ok)).toBe(true);
    expect(r.prompt).not.toContain("outside");
  });
});
