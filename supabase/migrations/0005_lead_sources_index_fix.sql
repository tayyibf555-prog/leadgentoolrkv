-- 0005_lead_sources_index_fix.sql
--
-- The replay-idempotency index from 0004 was PARTIAL
-- (`where run_id is not null and item_index is not null`), but Postgres only
-- matches a partial unique index to `ON CONFLICT (cols)` when the statement
-- repeats the predicate — which supabase-js `.upsert({onConflict})` cannot
-- express. First real ingestion failed with:
--   "there is no unique or exclusion constraint matching the ON CONFLICT specification"
--
-- Non-partial is safe here: the pre-0004 rows carry NULL item_index, and under
-- default NULLS DISTINCT semantics they can never conflict with each other or
-- with new fully-keyed rows.

drop index if exists public.lead_sources_run_item_lead_uq;

create unique index lead_sources_run_item_lead_uq
  on public.lead_sources (run_id, item_index, lead_id);
