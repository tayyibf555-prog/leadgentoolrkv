-- 0002_views.sql — reporting views
--
-- `security_invoker = true` is load-bearing. Postgres views default to
-- SECURITY DEFINER semantics, which would run this view as its owner
-- (postgres, BYPASSRLS) and leak aggregate counts to any role that can
-- select from it. With security_invoker the underlying tables' RLS applies
-- to the caller, so `anon` can never read totals through the view.

-- ---------------------------------------------------------------------------
-- dashboard_stats — single row powering the dashboard KPI cards
-- ---------------------------------------------------------------------------

create or replace view public.dashboard_stats
with (security_invoker = true)
as
with lead_totals as (
  select
    count(*)                                                              as total_leads,
    count(*) filter (where verification_status = 'verified')              as verified_leads,
    count(*) filter (where created_at >= now() - interval '7 days')       as leads_7d
  from public.leads
),
run_totals as (
  select
    count(*) filter (
      where status in ('starting', 'running', 'ingesting')
    ) as active_runs,
    coalesce(
      sum(cost_actual) filter (
        where finished_at >= date_trunc('month', now())
      ),
      0
    )::numeric as mtd_spend
  from public.runs
)
select
  lead_totals.total_leads,
  lead_totals.verified_leads,
  case
    when lead_totals.total_leads = 0 then 0::numeric
    else round(
      (lead_totals.verified_leads::numeric * 100) / lead_totals.total_leads::numeric,
      1
    )
  end as verified_pct,
  run_totals.active_runs,
  run_totals.mtd_spend,
  lead_totals.leads_7d
from lead_totals
cross join run_totals;

comment on view public.dashboard_stats is
  'One row of workspace KPIs: lead totals, verified share, in-flight runs, month-to-date Apify spend, and 7-day lead adds. SECURITY INVOKER — respects the caller RLS.';

-- `anon` is deliberately not granted: it has no policy on the underlying
-- tables either, so there is nothing meaningful to expose.
grant select on public.dashboard_stats to authenticated;
grant select on public.dashboard_stats to service_role;
