/**
 * Marketplace metadata is treated as untrusted (the listing is remote data
 * in the real marketplace): a link is rendered only for an absolute http(s)
 * URL, so a `javascript:` or `data:` value can never become a clickable href.
 */
export const safeHttpUrl = (raw: string | null | undefined): string | undefined => {
  if (typeof raw !== "string" || raw.trim() === "") {
    return undefined;
  }
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
};
