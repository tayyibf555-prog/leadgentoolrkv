/**
 * Supabase browser client.
 *
 * For client components: auth UI, realtime, and reads that should run under the
 * signed-in user's RLS. Never import this from server code — use `./server`.
 */

import { createBrowserClient } from '@supabase/ssr'

import type { Database } from '@/types/db'

export function createClient() {
  return createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  )
}
