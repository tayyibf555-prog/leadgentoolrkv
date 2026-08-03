-- 0001_core.sql — Lead Gen Co-Pilot core schema
--
-- Single workspace: there is no tenant/org column anywhere. Access control is
-- binary — a signed-in user sees everything, `anon` sees nothing.
--
-- RLS is enabled on every table with exactly one policy granting `authenticated`
-- full access. `anon` deliberately gets no policy at all, so anonymous reads
-- through the Data API return zero rows rather than erroring. Server-side code
-- that must bypass RLS (Apify webhooks, ingestion, tool executors) uses the
-- service-role client, which carries BYPASSRLS.
--
-- Conventions:
--   * every table has `id uuid primary key default gen_random_uuid()`
--     (exception: `app_settings`, a single-row table keyed on `id int = 1`)
--   * every table has `created_at timestamptz not null default now()`
--   * mutable tables additionally have `updated_at` maintained by the shared
--     `public.set_updated_at()` trigger

-- ---------------------------------------------------------------------------
-- Shared helpers
-- ---------------------------------------------------------------------------

-- Touches `updated_at` on every UPDATE. SECURITY INVOKER (the default): it only
-- reads/writes the NEW record and never resolves an unqualified object name, so
-- an empty search_path is safe and blocks search_path injection.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  'Shared BEFORE UPDATE trigger: stamps updated_at = now().';

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  full_name  text,
  role       text not null default 'client' check (role in ('client', 'builder'))
);

comment on table public.profiles is
  'Application profile per auth user. Signups are disabled; users are seeded via scripts/seed-users.ts.';

alter table public.profiles enable row level security;

create policy "profiles: authenticated full access"
  on public.profiles
  for all
  to authenticated
  using (true)
  with check (true);

-- Mirrors every new auth.users row into public.profiles.
--
-- SECURITY DEFINER is required: the insert happens in the context of the
-- GoTrue signup transaction, which cannot write to `public`. search_path is
-- pinned to '' and every object is schema-qualified. The function is not a
-- usable public API surface despite living in `public` — Postgres rejects a
-- direct call to a trigger function ("can only be called as a trigger"), so the
-- default EXECUTE grant to PUBLIC confers nothing.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;
  return new;
end;
$$;

comment on function public.handle_new_user() is
  'AFTER INSERT trigger on auth.users: creates the matching public.profiles row.';

drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- chats / messages — the co-pilot conversation
-- ---------------------------------------------------------------------------

create table public.chats (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  title      text not null default 'New chat',
  created_by uuid references public.profiles (id)
);

alter table public.chats enable row level security;

create policy "chats: authenticated full access"
  on public.chats
  for all
  to authenticated
  using (true)
  with check (true);

create trigger chats_set_updated_at
  before update on public.chats
  for each row
  execute function public.set_updated_at();

create table public.messages (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  chat_id    uuid not null references public.chats (id) on delete cascade,
  role       text not null check (role in ('user', 'assistant')),
  content    jsonb not null
);

comment on column public.messages.content is
  'The exact Anthropic content-block array for this turn (text / thinking / tool_use / tool_result), stored verbatim so it can be replayed to the API and rendered by the UI without transformation.';

alter table public.messages enable row level security;

create policy "messages: authenticated full access"
  on public.messages
  for all
  to authenticated
  using (true)
  with check (true);

create index messages_chat_id_created_at_idx
  on public.messages (chat_id, created_at);

-- ---------------------------------------------------------------------------
-- segments — one proposed campaign: ICP + source plan + approval state
-- ---------------------------------------------------------------------------

create table public.segments (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  chat_id           uuid references public.chats (id) on delete set null,
  name              text not null,
  icp               jsonb not null default '{}',
  source_plans      jsonb not null default '{}',
  status            text not null default 'proposed'
                      check (status in (
                        'proposed',
                        'test_approved',
                        'test_running',
                        'test_done',
                        'full_approved',
                        'full_running',
                        'complete',
                        'failed',
                        'archived'
                      )),
  stage_estimates   jsonb,
  match_rate        numeric,
  quality_report    jsonb,
  test_approved_at  timestamptz,
  test_approved_by  uuid references public.profiles (id),
  full_approved_at  timestamptz,
  full_approved_by  uuid references public.profiles (id)
);

comment on column public.segments.source_plans is
  'Exact per-source actor inputs the agent proposed. Never trusted for cost — the server recomputes stage_estimates.';
comment on column public.segments.status is
  'Approval state machine. start_run fails closed unless this is test_approved / full_approved for the stage being started.';

alter table public.segments enable row level security;

create policy "segments: authenticated full access"
  on public.segments
  for all
  to authenticated
  using (true)
  with check (true);

create trigger segments_set_updated_at
  before update on public.segments
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- runs — one row per Apify actor run (scrape or verification)
-- ---------------------------------------------------------------------------

create table public.runs (
  id                  uuid primary key default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  segment_id          uuid references public.segments (id) on delete set null,
  kind                text not null check (kind in ('scrape', 'verification')),
  source              text not null
                        check (source in (
                          'leads_finder',
                          'linkedin_search',
                          'linkedin_employees',
                          'google_places',
                          'instagram',
                          'verify_email',
                          'verify_linkedin',
                          'verify_website'
                        )),
  actor_id            text not null,
  mode                text not null check (mode in ('test', 'full')),
  apify_run_id        text unique,
  apify_dataset_id    text,
  input               jsonb not null,
  status              text not null default 'starting'
                        check (status in (
                          'starting',
                          'running',
                          'succeeded',
                          'failed',
                          'timed_out',
                          'aborted',
                          'ingesting',
                          'ingested',
                          'ingest_failed'
                        )),
  item_count          int not null default 0,
  leads_new           int not null default 0,
  leads_merged        int not null default 0,
  ingest_cursor       int not null default 0,
  cost_estimated      numeric,
  cost_actual         numeric,
  error               text,
  started_at          timestamptz,
  finished_at         timestamptz,
  ingested_at         timestamptz,
  webhook_received_at timestamptz
);

comment on column public.runs.apify_run_id is
  'Unique so the webhook can atomically claim a run (UPDATE ... WHERE apify_run_id = $1 AND status IN (...)) and stay idempotent against duplicate deliveries and webhook-vs-poll races.';
comment on column public.runs.ingest_cursor is
  'Dataset offset already ingested. Lets chunked ingestion resume across invocations.';

alter table public.runs enable row level security;

create policy "runs: authenticated full access"
  on public.runs
  for all
  to authenticated
  using (true)
  with check (true);

create trigger runs_set_updated_at
  before update on public.runs
  for each row
  execute function public.set_updated_at();

create index runs_status_idx     on public.runs (status);
create index runs_segment_id_idx on public.runs (segment_id);

-- ---------------------------------------------------------------------------
-- leads — the canonical, deduplicated lead record
-- ---------------------------------------------------------------------------

create table public.leads (
  id                  uuid primary key default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  -- identity
  first_name          text,
  last_name           text,
  full_name           text,
  title               text,
  email               text,
  phone               text,
  company             text,
  company_domain      text,
  company_size        text,
  industry            text,
  linkedin_url        text,
  location            text,
  kind                text not null default 'person'
                        check (kind in ('person', 'company')),

  -- provenance
  source              text not null,
  source_payload      jsonb,
  segment_id          uuid references public.segments (id) on delete set null,
  run_id              uuid references public.runs (id) on delete set null,

  -- dedupe keys (computed app-side in lib/normalize.ts)
  email_norm          text,
  linkedin_slug       text,
  name_company_key    text,

  -- denormalized verification state (source of truth: verification_results)
  verification_status text not null default 'unverified'
                        check (verification_status in (
                          'unverified',
                          'verifying',
                          'verified',
                          'mismatch'
                        )),
  verification_score  int,
  email_status        text not null default 'unknown'
                        check (email_status in (
                          'unknown',
                          'valid',
                          'invalid',
                          'risky',
                          'catch_all'
                        )),
  website_live        boolean,
  verified_at         timestamptz
);

comment on column public.leads.kind is
  'Google Maps places and Instagram business accounts with no named person are stored as kind = company.';

alter table public.leads enable row level security;

create policy "leads: authenticated full access"
  on public.leads
  for all
  to authenticated
  using (true)
  with check (true);

create trigger leads_set_updated_at
  before update on public.leads
  for each row
  execute function public.set_updated_at();

-- Partial unique indexes: they enforce dedupe on the keys we actually have
-- while allowing unlimited rows where the key is unknown (NULL).
create unique index leads_email_norm_uq
  on public.leads (email_norm)
  where email_norm is not null;

create unique index leads_linkedin_slug_uq
  on public.leads (linkedin_slug)
  where linkedin_slug is not null;

create index leads_name_company_key_idx    on public.leads (name_company_key);
create index leads_verification_status_idx on public.leads (verification_status);
create index leads_source_idx              on public.leads (source);
create index leads_segment_id_idx          on public.leads (segment_id);
create index leads_created_at_idx          on public.leads (created_at desc);

-- ---------------------------------------------------------------------------
-- lead_sources — provenance row for every ingested item, even merges
-- ---------------------------------------------------------------------------

create table public.lead_sources (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  lead_id        uuid not null references public.leads (id) on delete cascade,
  run_id         uuid references public.runs (id) on delete set null,
  source         text not null,
  source_payload jsonb not null
);

comment on table public.lead_sources is
  'Raw payload archive. Preserved on merge so a mapper fix can re-map historical items without re-scraping.';

alter table public.lead_sources enable row level security;

create policy "lead_sources: authenticated full access"
  on public.lead_sources
  for all
  to authenticated
  using (true)
  with check (true);

create index lead_sources_lead_id_idx on public.lead_sources (lead_id);

-- ---------------------------------------------------------------------------
-- verification_results — per-check audit trail behind the grid chips
-- ---------------------------------------------------------------------------

create table public.verification_results (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  lead_id    uuid not null references public.leads (id) on delete cascade,
  run_id     uuid references public.runs (id) on delete set null,
  kind       text not null check (kind in ('linkedin_identity', 'email', 'website')),
  status     text not null,
  score      int,
  details    jsonb,
  checked_at timestamptz not null default now()
);

comment on column public.verification_results.details is
  'Claimed vs found values plus per-criterion similarities, rendered in the score popover.';

alter table public.verification_results enable row level security;

create policy "verification_results: authenticated full access"
  on public.verification_results
  for all
  to authenticated
  using (true)
  with check (true);

create index verification_results_lead_id_idx on public.verification_results (lead_id);

-- ---------------------------------------------------------------------------
-- app_settings — single row (id = 1) of workspace-wide configuration
-- ---------------------------------------------------------------------------

create table public.app_settings (
  id                     int primary key default 1 check (id = 1),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  monthly_budget_cap_usd numeric  not null default 100,
  per_run_cap_usd        numeric  not null default 25,
  website_check_enabled  boolean  not null default false,
  default_test_size      int      not null default 40
);

comment on table public.app_settings is
  'Exactly one row, enforced by the id = 1 check constraint.';

alter table public.app_settings enable row level security;

create policy "app_settings: authenticated full access"
  on public.app_settings
  for all
  to authenticated
  using (true)
  with check (true);

create trigger app_settings_set_updated_at
  before update on public.app_settings
  for each row
  execute function public.set_updated_at();

insert into public.app_settings (id) values (1)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
--
-- Supabase's default privileges normally cover this, but stating it explicitly
-- keeps the migration correct on a project whose Data API defaults differ.
-- RLS still gates every row; these grants only make the tables reachable.
--
-- `anon` is intentionally absent from the grants below AND has no policy, so
-- anonymous Data API reads return zero rows.

grant select, insert, update, delete on
  public.profiles,
  public.chats,
  public.messages,
  public.segments,
  public.runs,
  public.leads,
  public.lead_sources,
  public.verification_results,
  public.app_settings
to authenticated;

grant all on
  public.profiles,
  public.chats,
  public.messages,
  public.segments,
  public.runs,
  public.leads,
  public.lead_sources,
  public.verification_results,
  public.app_settings
to service_role;
