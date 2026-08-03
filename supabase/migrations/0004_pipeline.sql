-- 0004_pipeline.sql — ingestion idempotency and provenance
--
-- NOT YET APPLIED to the live project at the time of writing. `src/lib/ingest.ts`
-- writes the columns below, so this must be applied BEFORE the first real
-- ingestion run, and `src/types/db.ts` regenerated afterwards:
--
--   supabase gen types typescript --project-id xztdlnoyqtfbghvypwnr --schema public > src/types/db.ts
--
-- Three problems this fixes:
--
--   1. Replaying a batch (crash, lost continuation, manual resume) inserted a
--      SECOND lead_sources row for every item it had already recorded. The
--      payload archive is meant to be an audit trail, so duplicates there are
--      not harmless — they inflate provenance counts and would mislead any
--      future re-mapping pass.
--   2. Nothing recorded WHICH mapper version produced a run's leads, so a
--      mapper fix could not be replayed selectively over the runs that needed it.
--   3. Items the mapper could not use were counted in memory and then thrown
--      away, so "25 items, 23 leads" had no stored explanation.

-- ---------------------------------------------------------------------------
-- lead_sources.item_index + replay idempotency
-- ---------------------------------------------------------------------------

alter table public.lead_sources
  add column if not exists item_index int;

comment on column public.lead_sources.item_index is
  'Zero-based offset of this item within its run''s Apify dataset. Stable across replays, which is what makes re-ingesting a batch idempotent.';

-- The dedupe key is (run_id, item_index, lead_id), not (run_id, item_index):
-- one dataset item may legitimately produce SEVERAL leads. A Google Maps place
-- becomes a `company` lead plus one `person` lead per enrichment contact, and
-- each of those needs its own provenance row pointing at the same raw payload.
--
-- Partial, so the rows written before this migration (item_index null, and any
-- run_id-less rows) are simply not covered rather than blocking the index.
create unique index if not exists lead_sources_run_item_lead_uq
  on public.lead_sources (run_id, item_index, lead_id)
  where run_id is not null and item_index is not null;

-- ---------------------------------------------------------------------------
-- runs: mapper version + skipped counter
-- ---------------------------------------------------------------------------

alter table public.runs
  add column if not exists mapper_version int;

comment on column public.runs.mapper_version is
  'Version of the source mapper that produced this run''s leads. Lets a mapper fix be replayed over exactly the runs it affects, using the archived lead_sources.source_payload, without re-scraping.';

alter table public.runs
  add column if not exists items_skipped int not null default 0;

comment on column public.runs.items_skipped is
  'Dataset items the mapper returned null for (no name, no email, no LinkedIn). item_count = leads_new + leads_merged + items_skipped + any lost items.';
