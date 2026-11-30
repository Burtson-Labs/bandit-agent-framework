/**
 * A typed client for the Bandit gateway's learned-skills API (`/api/skills`).
 *
 * Host-agnostic: global `fetch` (or an injected one) and a `getToken`
 * callback, so the CLI (bai_ key exchanged for a gateway JWT), the desktop
 * (signed-in session) and the IDE webview all share it. The host chooses the
 * gateway and the credentials; this module never stores either and never
 * puts a token in an error message.
 *
 * Degradation is part of the contract: an old gateway without the route
 * (404), a network failure, or `enabled: false` all come back from
 * `status()` as `{ enabled: false, reason }`, never as a throw, so a host can
 * decide once whether to offer the skills tools at all.
 */

import type {
  DistillRequest,
  DistillResult,
  ImportResult,
  SkillDetail,
  SkillDiffEntry,
  SkillDraft,
  SkillDto,
  SkillForUse,
  SkillProposal,
  SkillSearchHit,
  SkillsApiError,
  SkillsList,
  SkillsStatus,
  SkillHintResult,
} from './types';

export interface GatewaySkillsClientOptions {
  /** The gateway's API root, ending in `/api` (e.g. https://api.burtson.ai/api). */
  apiBase: string;
  /** A bearer token for this request; may refresh. Called per request. */
  getToken: () => Promise<string>;
  /** Called after a 401 so the host can drop a cached token; the call is retried once. */
  onUnauthorized?: () => void;
  fetchImpl?: typeof fetch;
  /** X-Bandit-Surface header (cli, desktop, ide, ...). */
  surface?: string;
  /** Per-request timeout. Default 20 s. */
  timeoutMs?: number;
}

/** A failed call. `status` 0 means no response (network, timeout). */
export class SkillsApiFailure extends Error implements SkillsApiError {
  readonly status: number;
  readonly code?: string;
  readonly findings?: unknown;
  constructor(err: SkillsApiError) {
    super(err.message);
    this.name = 'SkillsApiFailure';
    this.status = err.status;
    this.code = err.code;
    this.findings = err.findings;
  }
}

/** What `status()` returns: the server's answer, or why skills are off here. */
export type SkillsAvailability =
  | (SkillsStatus & { enabled: true; reason?: undefined })
  | (Partial<SkillsStatus> & { enabled: false; reason: 'unsupported' | 'disabled' | 'workspace_policy' | 'unauthorized' | 'unreachable'; message: string });

export interface GatewaySkillsClient {
  status(opts?: { timeoutMs?: number }): Promise<SkillsAvailability>;
  list(opts?: { q?: string; includeArchived?: boolean }): Promise<SkillsList>;
  get(id: string): Promise<SkillDetail>;
  getVersion(id: string, version: number): Promise<SkillDto>;
  create(draft: SkillDraft & { scope?: 'user' | 'team'; changeNote?: string }): Promise<SkillDto>;
  update(id: string, patch: Partial<SkillDraft> & { changeNote?: string }): Promise<SkillDto>;
  remove(id: string): Promise<void>;
  restore(id: string, version: number): Promise<SkillDto>;
  share(id: string, scope: 'team' | 'user'): Promise<SkillDto>;
  feedback(id: string, outcome: 'success' | 'failure', durationMs?: number): Promise<void>;
  exportSkillMd(id: string): Promise<string>;
  exportJsonl(): Promise<string>;
  importSkill(content: string, opts?: { format?: 'skill-md' | 'json'; save?: boolean }): Promise<ImportResult>;
  distill(req: DistillRequest): Promise<DistillResult>;
  refine(id: string, turns: DistillRequest['turns'], note?: string): Promise<SkillProposal>;
  proposals(status?: string): Promise<SkillProposal[]>;
  approveProposal(pid: string, edits?: Partial<SkillDraft>): Promise<SkillDto>;
  rejectProposal(pid: string): Promise<void>;
  toolSearch(query: string, limit?: number): Promise<{ ok: boolean; results: SkillSearchHit[]; note?: string; message?: string }>;
  toolUse(ref: { id?: string; name?: string }): Promise<{ ok: boolean; skill?: SkillForUse; note?: string; message?: string }>;
  toolSuggestUpdate(id: string, note: string): Promise<{ ok: boolean; message?: string }>;
  /** A one-line nudge for this user message when a saved skill strongly fits, else hint null. */
  toolHint(query: string, opts?: { timeoutMs?: number }): Promise<SkillHintResult>;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function enc(id: string): string {
  return encodeURIComponent(id);
}

export function createGatewaySkillsClient(opts: GatewaySkillsClientOptions): GatewaySkillsClient {
  const base = `${opts.apiBase.replace(/\/+$/, '')}/skills`;
  const fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function send(method: string, path: string, body?: unknown, accept = 'application/json', callTimeoutMs = timeoutMs): Promise<Response> {
    const attempt = async (): Promise<Response> => {
      let token: string;
      try {
        token = await opts.getToken();
      } catch (err) {
        throw new SkillsApiFailure({
          status: 401,
          code: 'no_session',
          message: `Not signed in to Bandit Cloud (${err instanceof Error ? err.message : String(err)}).`,
        });
      }
      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: accept };
      if (opts.surface) {headers['X-Bandit-Surface'] = opts.surface;}
      if (body !== undefined) {headers['Content-Type'] = 'application/json';}
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
      const timer = controller ? setTimeout(() => controller.abort(), callTimeoutMs) : undefined;
      try {
        return await fetchImpl(`${base}${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller?.signal,
        });
      } catch (err) {
        const aborted = (err as { name?: string })?.name === 'AbortError';
        throw new SkillsApiFailure({
          status: 0,
          code: aborted ? 'timeout' : 'network',
          message: aborted ? `Bandit Cloud did not answer within ${Math.round(callTimeoutMs / 100) / 10} s.` : `Could not reach Bandit Cloud (${err instanceof Error ? err.message : String(err)}).`,
        });
      } finally {
        if (timer) {clearTimeout(timer);}
      }
    };
    let res = await attempt();
    if (res.status === 401 && opts.onUnauthorized) {
      opts.onUnauthorized();
      res = await attempt();
    }
    return res;
  }

  async function fail(res: Response): Promise<never> {
    let code: string | undefined;
    let message = `${res.status} ${res.statusText || ''}`.trim();
    let findings: unknown;
    try {
      const data = (await res.json()) as { error?: unknown; message?: unknown; findings?: unknown; title?: unknown };
      if (typeof data?.error === 'string') {code = data.error;}
      if (typeof data?.message === 'string' && data.message.trim()) {message = data.message;}
      else if (typeof data?.title === 'string') {message = data.title;}
      else if (code) {message = code;}
      findings = data?.findings;
    } catch {
      // not JSON
    }
    if (res.status === 404 && !code) {code = 'not_found';}
    throw new SkillsApiFailure({ status: res.status, code, message, findings });
  }

  async function json<T>(method: string, path: string, body?: unknown, callTimeoutMs?: number): Promise<T> {
    const res = await send(method, path, body, 'application/json', callTimeoutMs ?? timeoutMs);
    if (!res.ok) {return fail(res);}
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  async function text(path: string, accept: string): Promise<string> {
    const res = await send('GET', path, undefined, accept);
    if (!res.ok) {return fail(res);}
    return res.text();
  }

  const unwrap = (r: { skill?: SkillDto } & Partial<SkillDto>): SkillDto => (r.skill ?? (r as SkillDto));

  return {
    async status(o = {}) {
      let res: Response;
      try {
        res = await send('GET', '/status', undefined, 'application/json', o.timeoutMs ?? timeoutMs);
      } catch (err) {
        const f = err as SkillsApiFailure;
        return f.status === 401
          ? { enabled: false, reason: 'unauthorized', message: f.message }
          : { enabled: false, reason: 'unreachable', message: f.message ?? String(err) };
      }
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        return { enabled: false, reason: 'unsupported', message: 'This Bandit gateway does not offer learned skills yet.' };
      }
      if (res.status === 401) {return { enabled: false, reason: 'unauthorized', message: 'Sign in to Bandit Cloud to use skills.' };}
      let data: Partial<SkillsStatus> & { error?: string; message?: string } = {};
      try {
        data = (await res.json()) as typeof data;
      } catch {
        data = {};
      }
      if (res.status === 403) {
        const byWorkspace = data.error === 'skills_disabled_by_workspace';
        return {
          enabled: false,
          reason: byWorkspace ? 'workspace_policy' : 'disabled',
          message: byWorkspace ? 'Your workspace admin has turned off skills.' : 'Skills are not enabled for this account yet.',
        };
      }
      if (!res.ok) {return { enabled: false, reason: 'unreachable', message: `Bandit Cloud answered ${res.status}.` };}
      if (data.enabled !== true) {
        const byWorkspace = data.blockedBy === 'workspace_policy';
        return {
          ...data,
          enabled: false,
          reason: byWorkspace ? 'workspace_policy' : 'disabled',
          message: byWorkspace ? 'Your workspace admin has turned off skills.' : 'Skills are not enabled for this account yet.',
        };
      }
      return { ...(data as SkillsStatus), enabled: true };
    },
    list(o = {}) {
      const qs = new URLSearchParams();
      if (o.includeArchived) {qs.set('includeArchived', 'true');}
      if (o.q) {qs.set('q', o.q);}
      const suffix = qs.toString() ? `?${qs}` : '';
      return json<SkillsList>('GET', suffix).then((r) => ({ ...r, skills: Array.isArray(r.skills) ? r.skills : [] }));
    },
    get: (id) => json<SkillDetail>('GET', `/${enc(id)}`),
    getVersion: (id, v) => json<SkillDto>('GET', `/${enc(id)}/versions/${v}`),
    create: (draft) => json<{ skill?: SkillDto }>('POST', '', draft).then(unwrap),
    update: (id, patch) => json<{ skill?: SkillDto }>('PATCH', `/${enc(id)}`, patch).then(unwrap),
    remove: (id) => json<unknown>('DELETE', `/${enc(id)}`).then(() => undefined),
    restore: (id, version) => json<{ skill?: SkillDto }>('POST', `/${enc(id)}/restore`, { version }).then(unwrap),
    share: (id, scope) => json<{ skill?: SkillDto }>('POST', `/${enc(id)}/share`, { scope }).then(unwrap),
    feedback: (id, outcome, durationMs) =>
      json<unknown>('POST', `/${enc(id)}/feedback`, { outcome, ...(durationMs !== undefined ? { durationMs } : {}) }).then(() => undefined),
    exportSkillMd: (id) => text(`/${enc(id)}/export?format=skill-md`, 'text/markdown, text/plain, */*'),
    exportJsonl: () => text('/export?format=jsonl', 'application/x-ndjson, application/jsonl, text/plain, */*'),
    importSkill: (content, o = {}) => json<ImportResult>('POST', '/import', { content, format: o.format, save: o.save ?? false }),
    distill: (req) => json<DistillResult>('POST', '/distill', req),
    refine: (id, turns, note) =>
      json<{ proposal: SkillProposal }>('POST', `/${enc(id)}/refine`, { turns, note }).then((r) => r.proposal),
    proposals: (status = 'pending') =>
      json<{ proposals?: SkillProposal[] }>('GET', `/proposals?status=${encodeURIComponent(status)}`).then((r) =>
        (Array.isArray(r.proposals) ? r.proposals : []).map((p) => ({ ...p, diff: Array.isArray(p.diff) ? p.diff : ([] as SkillDiffEntry[]) })),
      ),
    approveProposal: (pid, edits) =>
      json<{ skill?: SkillDto }>('POST', `/proposals/${enc(pid)}/approve`, edits ? { edits } : {}).then(unwrap),
    rejectProposal: (pid) => json<unknown>('POST', `/proposals/${enc(pid)}/reject`, {}).then(() => undefined),
    toolSearch: (query, limit) => json('POST', '/tools/search', { query, ...(limit ? { limit } : {}) }),
    toolUse: (ref) => json('POST', '/tools/use', ref),
    toolSuggestUpdate: (id, note) => json('POST', '/tools/suggest_update', { id, note }),
    toolHint: (query, o = {}) => json<SkillHintResult>('POST', '/tools/hint', { query }, o.timeoutMs),
  };
}
