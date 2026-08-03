-- 0003_hardening.sql — advisor-driven hardening
--
-- handle_new_user() is a SECURITY DEFINER trigger function. Postgres already
-- rejects direct calls to trigger functions, but revoking EXECUTE removes the
-- RPC surface entirely and silences the security advisor.

revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Supabase default privileges auto-grant anon SELECT on new views. With
-- security_invoker the view only ever shows RLS-filtered zeros to anon, but
-- there is no reason for it to be reachable at all.
revoke select on public.dashboard_stats from anon;
