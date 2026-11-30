/**
 * Learned skills: the shapes of the Bandit gateway's `/api/skills` API.
 *
 * A learned skill is a saved procedure: something the agent did well once,
 * distilled into a goal, inputs, steps, gotchas and checks, so the next run
 * can follow it instead of rediscovering it. It is DATA. Nothing in this
 * module runs a skill, and a skill never changes what the agent is allowed
 * to do: the tools hand it to the model as reference material.
 *
 * These types mirror the GatewayApi contract (feat/learned-skills-1129). Every
 * field the server may leave out is optional here, so an older or newer
 * gateway never crashes a client.
 */

export type SkillScope = 'user' | 'team';
export type SkillStatus = 'active' | 'pending_review' | 'archived';
export type SkillSource = 'distilled' | 'manual' | 'imported' | 'refined' | 'local';

export interface SkillInput {
  name: string;
  description?: string;
  required?: boolean;
}

export interface SkillProvenance {
  conversationId?: string;
  surface?: string;
  model?: string;
  importedFrom?: string;
}

export interface SkillStats {
  uses?: number;
  successes?: number;
  failures?: number;
  lastUsedAt?: string;
  avgDurationMs?: number;
}

/** The editable part of a skill. */
export interface SkillDraft {
  name: string;
  title?: string;
  description?: string;
  goal?: string;
  inputs?: SkillInput[];
  steps?: string[];
  tools?: string[];
  gotchas?: string[];
  verification?: string[];
  tags?: string[];
}

export interface SkillDto extends SkillDraft {
  id: string;
  version?: number;
  scope?: SkillScope;
  status?: SkillStatus;
  source?: SkillSource;
  provenance?: SkillProvenance;
  stats?: SkillStats;
  createdAt?: string;
  updatedAt?: string;
  ownerUserId?: string;
  mine?: boolean;
  canEdit?: boolean;
  warnings?: string[];
}

export interface SkillVersionEntry {
  version: number;
  createdAt?: string;
  changeNote?: string;
  author?: string;
}

export interface SkillDetail extends SkillDto {
  versions?: SkillVersionEntry[];
}

export interface SkillsStatus {
  enabled: boolean;
  allowed?: boolean;
  blockedBy?: null | 'workspace_policy' | string;
  workspace?: 'team' | 'personal' | string;
  canWriteTeam?: boolean;
  teamSharing?: boolean;
  reviewRequired?: boolean;
  /** Tool steps a successful run needs before the host offers "Save as a skill". */
  offerAfterSteps?: number;
  cohort?: string;
}

export interface SkillsList {
  skills: SkillDto[];
  total?: number;
  workspace?: string;
  canWriteTeam?: boolean;
  pendingReviews?: number;
}

export interface SkillDiffEntry {
  field: string;
  before: string;
  after: string;
}

export interface SkillProposal {
  id: string;
  skillId: string;
  kind: 'refine' | 'share' | string;
  fromVersion?: number;
  draft: SkillDraft;
  diff: SkillDiffEntry[];
  note?: string;
  createdAt?: string;
  createdBy?: string;
  status?: string;
}

export interface DistillTurn {
  user: string;
  assistant: string;
  tools?: Array<{ name: string; ok?: boolean }>;
}

export interface DistillRequest {
  conversationId?: string;
  surface?: string;
  turns: DistillTurn[];
  outcome?: { thumbsUp?: boolean; steps?: number; succeeded?: boolean; durationMs?: number };
  hint?: string;
}

export interface DistillResult {
  draft: SkillDraft;
  redactions?: number;
  warnings?: string[];
  similar?: Array<{ id: string; name: string; title?: string; score?: number }>;
}

export interface ImportResult {
  draft?: SkillDraft;
  warnings?: string[];
  findings?: Array<string | { rule?: string; severity?: string; message?: string }>;
  skill?: SkillDto;
}

/** A search hit from the chat tool endpoint. */
export interface SkillSearchHit {
  id: string;
  name: string;
  title?: string;
  description?: string;
  version?: number;
  score?: number;
  /** Where it came from: the signed-in account, or a SKILL.md on this machine. */
  origin?: 'cloud' | 'local';
}

/** What `skills_use` hands the model. */
export interface SkillForUse {
  id: string;
  name: string;
  title?: string;
  version?: number;
  goal?: string;
  description?: string;
  inputs?: SkillInput[];
  steps?: string[];
  tools?: string[];
  gotchas?: string[];
  verification?: string[];
  origin?: 'cloud' | 'local';
  /** Free-form body for a local SKILL.md whose sections did not map. */
  body?: string;
}

/** `POST /skills/tools/hint`: a nudge appended to the user's message when a skill strongly fits. */
export interface SkillHintResult {
  ok: boolean;
  hint: string | null;
  skill?: { id: string; name: string; title?: string; score?: number } | null;
  message?: string;
}

/** Normalise the gateway's `{error, message}` into one line. */
export interface SkillsApiError {
  status: number;
  code?: string;
  message: string;
  findings?: unknown;
}

/** Valid skill slug: `[a-z0-9][a-z0-9._-]*`, at most 64 characters. */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Turn any title into a valid slug. */
export function slugifySkillName(input: string): string {
  const slug = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+/, '')
    .replace(/-+/g, '-')
    .replace(/-+$/, '')
    .slice(0, 64);
  return slug || 'skill';
}

/** Default when the gateway does not say. */
export const DEFAULT_OFFER_AFTER_STEPS = 4;
