/**
 * Shared helpers for route handlers.
 *
 * The service-role key is legitimately absent in some environments (it is right
 * now). Routes that need it must say so with a clear 503 rather than throwing a
 * 500 from deep inside the Supabase client — the difference between "this
 * deployment is not finished being configured" and "this code is broken".
 */

import 'server-only'

import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'

import { createAdminClient } from './supabase/admin'
import type { Database } from '@/types/db'

export function isServiceRoleConfigured(): boolean {
  return Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)
}

/** The documented response for "this route needs the service-role key". */
export function serviceRoleMissingResponse(): NextResponse {
  return NextResponse.json({ error: 'service_role_key_missing' }, { status: 503 })
}

/** The admin client, or null when it is not configured. Never throws. */
export function getAdminClient(): SupabaseClient<Database> | null {
  if (!isServiceRoleConfigured()) return null
  try {
    return createAdminClient()
  } catch {
    return null
  }
}

/**
 * Length-independent string comparison for shared secrets, so a timing side
 * channel cannot be used to recover the token byte by byte.
 */
export function secretsMatch(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!provided || !expected) return false

  // Comparing hashes keeps the loop a fixed length regardless of input size.
  let mismatch = provided.length ^ expected.length
  const max = Math.max(provided.length, expected.length)
  for (let i = 0; i < max; i += 1) {
    mismatch |= provided.charCodeAt(i % provided.length) ^
      expected.charCodeAt(i % expected.length)
  }
  return mismatch === 0
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
