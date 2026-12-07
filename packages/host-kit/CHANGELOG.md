# Changelog

## 0.4.83

- An @-mention at the end of a sentence or inside brackets or quotes attaches its file: `look at @shot.png.`, `(@a.ts)`, `"@a.ts"`, `@a.ts, @b.ts`. Trailing `. , ; : ! ? ) ] } > " ' ` …` were part of the path, so the file was not found and an image was silently not sent. A file whose name really ends in one of them is still found as written.
- A mention after an opening bracket or quote counts; one inside a word (an email address) still never does.
- The workspace check no longer lets a sibling folder that shares the workspace's name prefix through (`/repo2` is not inside `/repo`).

## 0.4.82

- Download PDF, image and other binary Stash artifacts byte for byte so saved files remain readable. Text artifacts retain their UTF-8 content.
