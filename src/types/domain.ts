/**
 * Domain types.
 *
 * `src/types/db.ts` mirrors what `supabase gen types` emits, which means every
 * CHECK-constrained `text` column arrives as a plain `string`. The unions below
 * are the semantic counterparts — they must stay in lockstep with the CHECK
 * constraints in `supabase/migrations/0001_core.sql`.
 */

import type { Tables, TablesInsert } from './db'

// --- enum-ish columns (CHECK constraints in 0001_core.sql) ------------------

/** `profiles.role` */
export type ProfileRole = 'client' | 'builder'

/** `messages.role` */
export type MessageRole = 'user' | 'assistant'

/** `segments.status` — the approval state machine `start_run` enforces. */
export type SegmentStatus =
  | 'proposed'
  | 'test_approved'
  | 'test_running'
  | 'test_done'
  | 'full_approved'
  | 'full_running'
  | 'complete'
  | 'failed'
  | 'archived'

/** `runs.kind` */
export type RunKind = 'scrape' | 'verification'

/** `runs.mode` */
export type RunMode = 'test' | 'full'

/** `runs.status` */
export type RunStatus =
  | 'starting'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'timed_out'
  | 'aborted'
  | 'ingesting'
  | 'ingested'
  | 'ingest_failed'

/** Run statuses that still need polling / a webhook to land. */
export const ACTIVE_RUN_STATUSES = ['starting', 'running', 'ingesting'] as const

/** Scrape sources — the subset of `runs.source` that produces leads. */
export type SourceKey =
  | 'leads_finder'
  | 'linkedin_search'
  | 'linkedin_employees'
  | 'google_places'
  | 'instagram'

/** Verification sources — the subset of `runs.source` that checks leads. */
export type VerificationSourceKey =
  | 'verify_email'
  | 'verify_linkedin'
  | 'verify_website'

/** `runs.source` in full. */
export type RunSource = SourceKey | VerificationSourceKey

/** `leads.kind` — Maps places and IG business accounts with no named person. */
export type LeadKind = 'person' | 'company'

/** `leads.verification_status` */
export type VerificationStatus =
  | 'unverified'
  | 'verifying'
  | 'verified'
  | 'mismatch'

/** `leads.email_status` */
export type EmailStatus = 'unknown' | 'valid' | 'invalid' | 'risky' | 'catch_all'

/** `verification_results.kind` */
export type VerificationKind = 'linkedin_identity' | 'email' | 'website'

// --- row aliases ------------------------------------------------------------

/**
 * What a source mapper produces for one raw dataset item.
 *
 * The leads insert minus everything the ingest layer owns: identity columns,
 * provenance links (`run_id`, `segment_id`) and the whole verification block,
 * which only the verification pipeline may write. Mappers fill identity,
 * company, and the three dedupe keys — nothing else.
 */
export type CanonicalLeadInsert = Omit<
  TablesInsert<'leads'>,
  | 'id'
  | 'created_at'
  | 'updated_at'
  | 'run_id'
  | 'segment_id'
  | 'verification_status'
  | 'verification_score'
  | 'email_status'
  | 'website_live'
  | 'verified_at'
> & {
  // Narrowed from the generated `string` and made mandatory: a mapper must
  // always state what kind of record it produced and where it came from.
  kind: LeadKind
  source: SourceKey
}

// --- row aliases ------------------------------------------------------------

export type Profile = Tables<'profiles'>
export type Chat = Tables<'chats'>
export type Message = Tables<'messages'>
export type Segment = Tables<'segments'>
export type Run = Tables<'runs'>
export type Lead = Tables<'leads'>
export type LeadSource = Tables<'lead_sources'>
export type VerificationResult = Tables<'verification_results'>
export type AppSettings = Tables<'app_settings'>
export type DashboardStats = Tables<'dashboard_stats'>
