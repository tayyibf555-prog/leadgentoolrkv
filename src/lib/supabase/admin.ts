/**
 * Supabase service-role client. Bypasses RLS entirely.
 *
 * Only for trusted server-side paths that have no user session: the Apify
 * webhook, chunked ingestion, verification, and tool executors.
 *
 * Never hand this client user-supplied filters or ids without validating them
 * first — there is no RLS backstop.
 */

import 'server-only'

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/types/db'

let cached: SupabaseClient<Database> | null = null

/**
 * Env is read here, at call time, rather than at module scope. `SUPABASE_SERVICE_ROLE_KEY`
 * may legitimately be absent in some environments, and importing this module must
 * not be what blows up — only actually asking for an admin client should.
 */
export function createAdminClient(): SupabaseClient<Database> {
  if (cached) return cached

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL is not set. Add it to .env.local (and to the Vercel project env) before using the service-role client.',
    )
  }

  if (!serviceRoleKey) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY is not set. Copy it from Supabase → Project Settings → API → service_role, add it to .env.local (server-only, never NEXT_PUBLIC_), and restart the dev server.',
    )
  }

  cached = createSupabaseClient<Database>(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  return cached
}
