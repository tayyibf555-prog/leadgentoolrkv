/**
 * Supabase server client.
 *
 * For server components, route handlers, and server actions. Reads and writes
 * the auth cookies through `next/headers`, so RLS sees the signed-in user.
 *
 * A new client per request — never hoist this into a module-level singleton, or
 * one user's session leaks into another's render.
 */

import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

import type { Database } from '@/types/db'

export async function createClient() {
  // Next 16: cookies() is async.
  const cookieStore = await cookies()

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options)
            }
          } catch {
            // Server Components cannot set cookies. Safe to swallow: src/proxy.ts
            // refreshes the session on every request, so the rotated tokens are
            // already on their way back to the browser.
          }
        },
      },
    },
  )
}
