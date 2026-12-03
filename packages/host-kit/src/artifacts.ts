/**
 * Bandit Stash (cloud; formerly Bandit Artifacts) — save a file to the user's Stash
 * via S3Api and get back a link to it. The exported names (publishArtifact,
 * artifactKeyFromUrl, …) and the `/api/artifact/*` routes keep the old word on
 * purpose: they are published API and wire contract.
 *
 * Auth: S3Api (like every [BurtsonAuthorize] service) validates a gateway JWT,
 * NOT the opaque `bai_` device key the CLI/extension hold. So a host with a
 * `bai_` key must first exchange it for a short-lived gateway token via AuthApi
 * — exactly what BLFlow's GatewayTokenResolver does for the same S3Api calls.
 * publishArtifact does that exchange automatically (see resolveGatewayToken); a
 * caller that already has a gateway JWT (a signed-in web/extension session)
 * passes it straight through. The upload is per-user/team scoped and
 * quota-bounded server-side (see S3Api's ArtifactController).
 *
 * Host-agnostic (fetch + FormData/Blob, standard in the Node the CLI and
 * extension run on), so both hosts share one implementation. Local-only users
 * never call this — it requires a cloud token, keeping the offline path offline.
 */

/** AuthApi base URL used for the `bai_` → gateway-JWT exchange. */
export const DEFAULT_AUTH_BASE_URL = 'https://auth.burtson.ai';

export interface PublishArtifactOptions {
  /** S3Api base URL, e.g. https://s3.burtson.ai (no trailing slash needed). */
  s3ApiBaseUrl: string;
  /**
   * The user's Bandit cloud credential — either a `bai_` device key (exchanged
   * for a gateway JWT automatically) or an already-minted gateway JWT.
   */
  token: string;
  /** Artifact bytes (a report, a file) or text. */
  content: Uint8Array | string;
  /** File name — its extension drives how the artifact renders when shared. */
  filename: string;
  /** MIME type; defaults by extension, else application/octet-stream. */
  contentType?: string;
  /** Visibility: 'private' (default, only you list/manage) or 'team' (shared with
   *  your team's artifact space). The shareable link works for anyone either way. */
  scope?: 'private' | 'team';
  /** Short human title shown in link previews (Slack, Teams, iMessage, …). Sent as the
   *  `Title` form field only when non-empty after trimming; the server caps it at 90 chars. */
  title?: string;
  /** One-sentence summary shown in link previews. Sent as `Description` only when
   *  non-empty after trimming; the server caps it at 200 chars. */
  description?: string;
  /** AuthApi base for the `bai_`→JWT exchange; defaults to auth.burtson.ai. */
  authBaseUrl?: string;
  /** Total upload attempts before giving up on a transient 5xx. Default 3. */
  maxAttempts?: number;
  /** Base backoff between retries (ms), multiplied by attempt#. Default 300. */
  retryDelayMs?: number;
  /** Injectable for tests / non-global-fetch runtimes. */
  fetchImpl?: typeof fetch;
}

export interface PublishedArtifact {
  /** Absolute shareable URL (open in any browser). */
  url: string;
  /** Server object key (owner-prefixed). */
  key: string;
  size: number;
}

/** Best-effort MIME guess from a filename extension. */
export function guessContentType(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.html': case '.htm': return 'text/html';
    case '.md': return 'text/markdown';
    case '.txt': case '.log': return 'text/plain';
    case '.json': return 'application/json';
    case '.csv': return 'text/csv';
    case '.pdf': return 'application/pdf';
    case '.png': return 'image/png';
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.svg': return 'image/svg+xml';
    default: return 'application/octet-stream';
  }
}

/**
 * Exchange a Bandit `bai_` device key for a short-lived gateway JWT, so a host
 * holding only the opaque device key can call a [BurtsonAuthorize] service that
 * validates JWTs (S3Api, Ollama, …). POSTs the key to AuthApi `/api/keys/validate`
 * and returns `gatewayToken`. A token that is not a `bai_` key (i.e. already a
 * gateway JWT) passes straight through untouched — no network call.
 *
 * Mirrors BLFlow's GatewayTokenResolver; kept here so both the CLI and the VS
 * Code extension share one exchange path.
 */
export async function resolveGatewayToken(
  token: string,
  opts: { authBaseUrl?: string; fetchImpl?: typeof fetch } = {}
): Promise<string> {
  if (!token.startsWith('bai_')) return token; // already a gateway JWT
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.authBaseUrl ?? DEFAULT_AUTH_BASE_URL).replace(/\/$/, '');

  let res: Response;
  try {
    res = await fetchImpl(`${base}/api/keys/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: token }),
    });
  } catch (err) {
    throw new Error(`could not reach the auth service to sign in: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new Error(`token exchange failed: HTTP ${res.status}`);
  const body = (await res.json()) as { valid?: boolean; gatewayToken?: string; reason?: string };
  if (!body.valid || !body.gatewayToken) {
    throw new Error(`your API key was rejected${body.reason ? ` (${body.reason})` : ''} — sign in again with \`bandit login\``);
  }
  return body.gatewayToken;
}

/** Server-side caps for the link-preview fields (S3Api truncates to these too). */
export const ARTIFACT_TITLE_MAX = 90;
export const ARTIFACT_DESCRIPTION_MAX = 200;

/**
 * Normalize a link-preview field before it goes on the wire: CR, LF, NUL and the
 * other C0/C1 control characters become spaces (so a value can never start a new
 * multipart line, header, or part), whitespace collapses, the result is trimmed
 * and capped (by code point, so a surrogate pair is never split).
 */
export function normalizeArtifactMetaField(value: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : flat;
}

/** Percent-encode the characters that would break a quoted Content-Disposition
 *  parameter (the WHATWG multipart encoding for field names). */
function quoteHeaderParam(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\r\n"%\u0000]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

/** One file part for buildMultipartBody. */
export interface MultipartFilePart {
  fieldName: string;
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

/**
 * Build a multipart/form-data body by hand. We deliberately do NOT use
 * FormData + Blob: Bun's fetch encodes those WITHOUT a clean Content-Length
 * (it streams chunked), which makes S3Api's forwarded SigV4 upload signature
 * mismatch on MinIO (`SignatureDoesNotMatch` → 500). That's reproducible on the
 * Bun-compiled standalone CLI and INVISIBLE on Node (which is why it looked
 * intermittent). A hand-built body over a single Uint8Array is byte-identical
 * on Bun and Node, carries a real Content-Length, and is replayable across
 * retries. File field name must match S3Api's `UploadRequest.File`.
 *
 * `fields` adds plain text parts (e.g. `Title`, `Description`) ahead of the file.
 * Field names are percent-encoded inside the quoted header; values have CR/LF/NUL
 * and other control characters replaced with spaces, so no value can open a new
 * header line or a new part. An empty string is sent as an empty part (that's how
 * a PUT clears a field).
 */
export function buildMultipartBody(
  file: MultipartFilePart,
  fields: ReadonlyArray<readonly [name: string, value: string]> = []
): { body: Uint8Array; contentType: string } {
  const boundary = '----banditartifact' + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const enc = new TextEncoder();
  let textParts = '';
  for (const [name, value] of fields) {
    // eslint-disable-next-line no-control-regex
    const safeValue = String(value).replace(/[\r\n\u0000]/g, ' ');
    textParts +=
      `--${boundary}\r\n` +
      // No per-part Content-Type, same as a browser form: ASP.NET reads it as UTF-8.
      `Content-Disposition: form-data; name="${quoteHeaderParam(name)}"\r\n\r\n` +
      `${safeValue}\r\n`;
  }
  const safeName = file.filename.replace(/["\\\r\n]/g, '_'); // keep the header well-formed
  const safeType = file.contentType.replace(/[\r\n]/g, '');
  const head = enc.encode(
    textParts +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${quoteHeaderParam(file.fieldName)}"; filename="${safeName}"\r\n` +
    `Content-Type: ${safeType}\r\n\r\n`
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.bytes.length + tail.length);
  body.set(head, 0);
  body.set(file.bytes, head.length);
  body.set(tail, head.length + file.bytes.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * The Title/Description text fields for an upload. `clearOnEmpty` (PUT only): a
 * caller that explicitly passes '' (or whitespace) gets an empty field, which the
 * server reads as "clear it"; on POST an empty value is just omitted. `undefined`
 * is always omitted (server keeps the existing value on PUT).
 */
function metaFields(
  meta: { title?: string; description?: string },
  clearOnEmpty: boolean
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const add = (name: string, raw: string | undefined, max: number) => {
    if (typeof raw !== 'string') return;
    const v = normalizeArtifactMetaField(raw, max);
    if (v || clearOnEmpty) out.push([name, v]);
  };
  add('Title', meta.title, ARTIFACT_TITLE_MAX);
  add('Description', meta.description, ARTIFACT_DESCRIPTION_MAX);
  return out;
}

/**
 * Upload an artifact and return its shareable URL. Throws on a non-2xx (with
 * the status + server message) so callers can surface a clear failure — this
 * is user-initiated ("share this"), so silent failure would be worse than an
 * error.
 */
const MOBILE_BASELINE_MARKER = 'bandit-mobile-baseline';

/**
 * Models write desktop-shaped HTML: no viewport meta, bare wide tables.
 * On a phone the artifacts page rendered them clipped (field report:
 * table columns cut off mid-cell). The viewer can't fix it — its iframe
 * is sandboxed without allow-same-origin, deliberately — so the baseline
 * is baked at PUBLISH time: a viewport meta when none exists plus a tiny
 * containment stylesheet (tables/pre scroll inside themselves, media
 * bounded). Marker-guarded so re-publishing never stacks copies; a
 * document that brings its own viewport is left alone.
 */
export function ensureMobileFriendlyHtml(html: string): string {
  if (html.includes(MOBILE_BASELINE_MARKER)) return html;
  const hasViewport = /<meta[^>]+name=["']viewport/i.test(html);
  const inject =
    `${hasViewport ? '' : '<meta name="viewport" content="width=device-width, initial-scale=1">\n'}` +
    `<style data-${MOBILE_BASELINE_MARKER}>` +
    'body{word-wrap:break-word;-webkit-text-size-adjust:100%}' +
    'img,video,canvas,svg{max-width:100%;height:auto}' +
    'table{display:block;max-width:100%;overflow-x:auto}' +
    'pre{max-width:100%;overflow-x:auto}' +
    '</style>';
  const headMatch = /<head[^>]*>/i.exec(html);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return `${html.slice(0, at)}\n${inject}${html.slice(at)}`;
  }
  const htmlMatch = /<html[^>]*>/i.exec(html);
  if (htmlMatch) {
    const at = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, at)}\n<head>${inject}</head>${html.slice(at)}`;
  }
  return `${inject}\n${html}`;
}

export async function publishArtifact(opts: PublishArtifactOptions): Promise<PublishedArtifact> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const contentType = opts.contentType ?? guessContentType(opts.filename);
  const content =
    typeof opts.content === 'string' && /html/.test(contentType)
      ? ensureMobileFriendlyHtml(opts.content)
      : opts.content;
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;

  // S3Api validates a gateway JWT, not the `bai_` device key — trade up first.
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });

  // Hand-built multipart body (see buildMultipartBody) — runtime-agnostic, so the
  // Bun-compiled CLI uploads identically to Node. Built once; a Uint8Array is
  // replayable across retries.
  const { body, contentType: multipartContentType } = buildMultipartBody(
    { fieldName: 'File', filename: opts.filename, contentType, bytes },
    metaFields(opts, false)
  );
  const scopeQuery = opts.scope === 'team' ? '?scope=team' : ''; // default private

  // Retry 5xx + network errors with a short backoff (the S3Api→MinIO leg can
  // still transiently flake). 4xx (auth, too-large) are terminal — surface those.
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  const backoffMs = opts.retryDelayMs ?? 300;
  let lastError: Error = new Error('upload to Stash failed');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/api/artifact${scopeQuery}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': multipartContentType },
        body: body as unknown as BodyInit,
      });
    } catch (err) {
      // Network-level failure — transient, worth a retry.
      lastError = new Error(`upload to Stash failed: ${err instanceof Error ? err.message : String(err)}`);
      if (attempt < maxAttempts) { await sleep(backoffMs * attempt); continue; }
      throw lastError;
    }

    if (res.ok) {
      const body = (await res.json()) as Partial<PublishedArtifact>;
      if (!body.url) throw new Error('saved to Stash but no URL was returned');
      return { url: body.url, key: body.key ?? '', size: body.size ?? bytes.byteLength };
    }

    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    lastError = new Error(`upload to Stash failed: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
    // Only 5xx is retryable; 4xx is a terminal client error.
    if (res.status >= 500 && attempt < maxAttempts) { await sleep(backoffMs * attempt); continue; }
    throw lastError;
  }
  throw lastError;
}

/** Injectable-free small delay; skipped when the backoff is 0 (tests). */
function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** Common options for the artifact-management calls (list / delete / clear). */
export interface ArtifactManageOptions {
  s3ApiBaseUrl: string;
  /** `bai_` device key (exchanged for a gateway JWT) or an existing gateway JWT. */
  token: string;
  authBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface ArtifactListItem {
  key: string;
  url: string;
  size: number;
  lastModified: string;
  /** 'private' (only you) or 'team' (shared with your team). */
  scope?: string;
  /** Link-preview title, when one was set (absent on older artifacts). */
  title?: string;
  /** Link-preview description, when one was set. */
  description?: string;
}

/**
 * Path of the Stash page on the Stealth dashboard. Still `artifacts`: the web app's
 * `/stash` route ships separately, and `/artifacts` keeps working there as a redirect
 * that preserves `?a=`. Flip this to `'stash'` once `/stash` is live in production
 * (artifactKeyFromUrl already accepts both forms).
 */
export const STASH_DASHBOARD_PATH = 'artifacts';

/** Dashboard deep-link that opens one Stash item, e.g. `https://stealth.banditailabs.com/artifacts?a=<key>`. */
export function stashViewUrl(webBaseUrl: string, key: string): string {
  return `${webBaseUrl.replace(/\/$/, '')}/${STASH_DASHBOARD_PATH}?a=${encodeURIComponent(key)}`;
}

/**
 * Extract the object key from a share URL (everything after `/api/artifact/`),
 * decoding per-segment percent-encoding. Returns the input unchanged when it's
 * already a key (no marker), so callers can pass either a URL or a raw key.
 */
export function artifactKeyFromUrl(urlOrKey: string): string {
  const decodeSegs = (s: string) =>
    s.split('/').map((seg) => { try { return decodeURIComponent(seg); } catch { return seg; } }).join('/');
  // Dashboard deep-link — the link publish_artifact hands the user to VIEW/manage it,
  // e.g. https://stealth.banditailabs.com/stash?a=<url-encoded key> (Bandit Stash) or the
  // older …/artifacts?a=<key>. This is the URL people naturally paste back to revise, so
  // resolve the key straight from ?a= whatever the page path is.
  const aParam = /[?&]a=([^&#]+)/.exec(urlOrKey);
  if (aParam) {
    try { return decodeURIComponent(aParam[1]); } catch { return aParam[1]; }
  }
  // Raw owner S3 URL: …/api/artifact/<key> (key may contain slashes + encoded segments).
  const marker = '/api/artifact/';
  const mi = urlOrKey.indexOf(marker);
  if (mi >= 0) return decodeSegs(urlOrKey.slice(mi + marker.length).replace(/[?#].*$/, ''));
  // ANY other absolute URL — including a guessed/wrong host the model may have invented.
  // The key is just the path after the host; get_artifact/update_artifact always hit the
  // real S3 base, so the host in the pasted URL is irrelevant. This keeps a hallucinated
  // domain from causing a spurious 404.
  const asUrl = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(urlOrKey);
  if (asUrl) return decodeSegs(asUrl[1].replace(/[?#].*$/, ''));
  // Bare key (possibly with encoded segments).
  return decodeSegs(urlOrKey);
}

/** List the caller's own artifacts (server returns them most-recent first). */
export async function listArtifacts(opts: ArtifactManageOptions): Promise<ArtifactListItem[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/mine`, { headers: { authorization: `Bearer ${bearer}` } });
  if (!res.ok) throw new Error(`could not list your Stash: HTTP ${res.status}`);
  const body = (await res.json()) as { artifacts?: ArtifactListItem[] };
  return body.artifacts ?? [];
}

/** Delete one artifact by its share URL or object key (owner-scoped server-side). */
export async function deleteArtifact(opts: ArtifactManageOptions & { keyOrUrl: string }): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const encoded = key.split('/').map(encodeURIComponent).join('/');
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/${encoded}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) {
    if (res.status === 404) throw new Error(`no Stash item found for "${opts.keyOrUrl}" (or it isn't yours)`);
    throw new Error(`could not delete the Stash item: HTTP ${res.status}`);
  }
}

export interface ArtifactShareLink {
  url: string;
  token: string;
  expiresAt: string;
}

export interface ArtifactShareInfo {
  token: string;
  url: string;
  expiresAt: string;
  createdAt: string;
  views: number;
}

/**
 * Mint an EXTERNAL share link for an artifact — a revocable, expiring URL that
 * anyone (non-Bandit-users included) can open. Default expiry is the server's
 * default (~7 days); pass expiryMinutes to shorten it (capped server-side).
 */
export async function createShareLink(
  opts: ArtifactManageOptions & { keyOrUrl: string; expiryMinutes?: number }
): Promise<ArtifactShareLink> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/share`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key, expiryMinutes: opts.expiryMinutes }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not create share link: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
  const body = (await res.json()) as { url?: string; token?: string; expiresAt?: string };
  if (!body.url) throw new Error('share link created but no URL was returned');
  return { url: body.url, token: body.token ?? '', expiresAt: body.expiresAt ?? '' };
}

export interface RescopedArtifact {
  /** New object key after the move (scope is the key prefix). */
  key: string;
  /** New shareable URL for the artifact at its new scope. */
  url: string;
  scope: 'private' | 'team';
}

/**
 * Re-scope an artifact between private and team. The server moves the object to a
 * new key and repoints its live share links, returning the new key/url. Toggling
 * to 'team' requires the account to be on a team.
 */
export async function setArtifactScope(
  opts: ArtifactManageOptions & { keyOrUrl: string; scope: 'private' | 'team' }
): Promise<RescopedArtifact> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/scope`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key, scope: opts.scope }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not change scope: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
  const body = (await res.json()) as { key?: string; url?: string; scope?: string };
  return { key: body.key ?? key, url: body.url ?? '', scope: (body.scope as 'private' | 'team') ?? opts.scope };
}

/**
 * Restore an archived artifact from cold storage back to hot. Explicit, one-time —
 * a slow cold tier (the NAS) is fine because there's no per-read cost. Returns when
 * the artifact is hot again.
 */
export async function restoreArtifact(opts: ArtifactManageOptions & { keyOrUrl: string }): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/restore`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not restore the Stash item: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
}

/** Archive an artifact to cold storage (free up hot space). Owner-scoped; requires cold storage configured. */
export async function archiveArtifact(opts: ArtifactManageOptions & { keyOrUrl: string }): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/archive`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not archive the Stash item: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
}

export interface FetchedArtifact {
  key: string;
  contentType: string;
  /** Original response bytes, including binary formats that cannot round-trip through text. */
  bytes: Uint8Array;
  /** UTF-8 text view retained for callers revising text documents. */
  content: string;
}

/** Fetch an existing artifact's current content (owner-auth) so the model can revise it.
 *  Keep the original bytes for downloads; text callers retain the UTF-8 content view. */
export async function getArtifact(opts: ArtifactManageOptions & { keyOrUrl: string }): Promise<FetchedArtifact> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const path = key.split('/').map(encodeURIComponent).join('/');
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/${path}`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not fetch the Stash item: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
  const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
  const bytes = new Uint8Array(await res.arrayBuffer());
  const content = new TextDecoder().decode(bytes);
  return { key, contentType, bytes, content };
}

/** Overwrite an existing artifact's content IN PLACE (same key + URL) — the "revise this
 *  artifact" path, so the model iterates without minting a new link. HTML gets the same
 *  mobile-friendly pass as publish.
 *
 *  `title` / `description`: omit (undefined) to keep the stored value, pass a string to
 *  replace it, or pass '' to clear it (the server then falls back to the content). */
export async function updateArtifact(
  opts: ArtifactManageOptions & {
    keyOrUrl: string;
    content: string | Uint8Array;
    filename?: string;
    contentType?: string;
    title?: string;
    description?: string;
  }
): Promise<PublishedArtifact> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const path = key.split('/').map(encodeURIComponent).join('/');
  const filename = opts.filename ?? (key.split('/').pop() || 'artifact');
  const contentType = opts.contentType ?? guessContentType(filename);
  const raw = typeof opts.content === 'string' && /html/.test(contentType)
    ? ensureMobileFriendlyHtml(opts.content)
    : opts.content;
  const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw;
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const { body, contentType: multipartContentType } = buildMultipartBody(
    { fieldName: 'File', filename, contentType, bytes },
    metaFields(opts, true)
  );
  const res = await fetchImpl(`${base}/api/artifact/${path}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': multipartContentType },
    body: body as unknown as BodyInit,
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not update the Stash item: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
  const j = (await res.json()) as Partial<PublishedArtifact>;
  return { url: j.url ?? opts.keyOrUrl, key: j.key ?? key, size: j.size ?? bytes.byteLength };
}

export interface ArtifactMeta {
  key: string;
  title: string | null;
  description: string | null;
}

/**
 * Set or clear an artifact's link-preview title/description without re-uploading it
 * (POST /api/artifact/meta, owner-only). Same semantics as update: omit a field to
 * keep it, '' to clear it. At least one of the two must be given.
 */
export async function setArtifactMeta(
  opts: ArtifactManageOptions & { keyOrUrl: string; title?: string; description?: string }
): Promise<ArtifactMeta> {
  if (typeof opts.title !== 'string' && typeof opts.description !== 'string') {
    throw new Error('setArtifactMeta needs a title or a description (use \'\' to clear one)');
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const payload: { key: string; title?: string; description?: string } = { key };
  if (typeof opts.title === 'string') payload.title = normalizeArtifactMetaField(opts.title, ARTIFACT_TITLE_MAX);
  if (typeof opts.description === 'string') {
    payload.description = normalizeArtifactMetaField(opts.description, ARTIFACT_DESCRIPTION_MAX);
  }
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/meta`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    if (res.status === 404) throw new Error(`no artifact found for "${opts.keyOrUrl}" (or it isn't yours)`);
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not update artifact details: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
  const j = (await res.json()) as { key?: string; title?: string | null; description?: string | null };
  return { key: j.key ?? key, title: j.title ?? null, description: j.description ?? null };
}

export interface EmailedShareLink extends ArtifactShareLink {
  /** True if Postmark accepted the message; false when mail isn't configured or delivery failed
   *  (the link is still valid — email is best-effort). */
  emailed: boolean;
}

/**
 * Create an external share link AND email it to a recipient. The link is a normal
 * external token (expiring + revocable); this just adds delivery via S3Api's
 * Postmark sender. Email is best-effort — `emailed:false` means the link is good
 * but the message didn't go out (mail unconfigured / delivery failed).
 */
export async function emailShareLink(
  opts: ArtifactManageOptions & { keyOrUrl: string; to: string; expiryMinutes?: number; message?: string }
): Promise<EmailedShareLink> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/share/email`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key, to: opts.to, expiryMinutes: opts.expiryMinutes, message: opts.message }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json() as { message?: string })?.message ?? ''; } catch { /* non-JSON */ }
    throw new Error(`could not email share link: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
  }
  const body = (await res.json()) as { url?: string; token?: string; expiresAt?: string; emailed?: boolean };
  if (!body.url) throw new Error('share link created but no URL was returned');
  return { url: body.url, token: body.token ?? '', expiresAt: body.expiresAt ?? '', emailed: body.emailed ?? false };
}

/** Revoke an external share link by its token (kills it immediately). */
export async function revokeShareLink(opts: ArtifactManageOptions & { shareToken: string }): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/share/${encodeURIComponent(opts.shareToken)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) {
    if (res.status === 404) throw new Error('no matching share link (or it isn\'t yours)');
    throw new Error(`could not revoke share link: HTTP ${res.status}`);
  }
}

/** List the active external share links for an artifact. */
export async function listShareLinks(
  opts: ArtifactManageOptions & { keyOrUrl: string }
): Promise<ArtifactShareInfo[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const key = artifactKeyFromUrl(opts.keyOrUrl);
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/shares?key=${encodeURIComponent(key)}`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) throw new Error(`could not list share links: HTTP ${res.status}`);
  const body = (await res.json()) as { shares?: ArtifactShareInfo[] };
  return body.shares ?? [];
}

/**
 * Delete the caller's artifacts. Default clears their PRIVATE ones; pass
 * scope:'team' to clear the team's shared space (affects teammates). Returns how
 * many were removed.
 */
export async function clearArtifacts(opts: ArtifactManageOptions & { scope?: 'private' | 'team' }): Promise<number> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.s3ApiBaseUrl.replace(/\/$/, '');
  const scopeQuery = opts.scope === 'team' ? '?scope=team' : '';
  const bearer = await resolveGatewayToken(opts.token, { authBaseUrl: opts.authBaseUrl, fetchImpl });
  const res = await fetchImpl(`${base}/api/artifact/mine${scopeQuery}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) throw new Error(`could not clear your Stash: HTTP ${res.status}`);
  const body = (await res.json()) as { deleted?: number };
  return body.deleted ?? 0;
}
