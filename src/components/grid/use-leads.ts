'use client'

import { useQuery } from '@tanstack/react-query'

import { getDemoLeads, type LeadRow } from '@/lib/demo-data'
import { createClient } from '@/lib/supabase/client'

export type LeadsResult = {
  rows: LeadRow[]
  /** True when the rows came from `src/lib/demo-data.ts` rather than Postgres. */
  isDemo: boolean
}

/** Hard ceiling on a single browser fetch; the grid is virtualised well past this. */
const PAGE_SIZE = 2000

/**
 * Loads leads for the grid.
 *
 * Supabase is always tried first. Today the browser reads as the anon role and
 * RLS returns zero rows, so the demo set takes over — but the moment real keys
 * and a session exist, the same query starts returning data and the sample
 * fallback (plus its amber chip) disappears on its own.
 */
export function useLeads() {
  return useQuery<LeadsResult>({
    queryKey: ['leads'],
    queryFn: async () => {
      try {
        const supabase = createClient()
        const { data, error } = await supabase
          .from('leads')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(PAGE_SIZE)

        if (!error && data && data.length > 0) {
          return { rows: data as LeadRow[], isDemo: false }
        }
      } catch {
        // Missing env vars or a network failure land here; the fallback below
        // keeps the demo alive either way.
      }

      return { rows: getDemoLeads(), isDemo: true }
    },
  })
}
