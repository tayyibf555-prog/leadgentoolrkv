'use client'

import { useQuery } from '@tanstack/react-query'

import type { LeadRow } from '@/lib/demo-data'
import { createClient } from '@/lib/supabase/client'

export type LeadsResult = {
  rows: LeadRow[]
  /** Kept for chip compatibility; live mode never sets it. */
  isDemo: boolean
}

/** Hard ceiling on a single browser fetch; the grid is virtualised well past this. */
const PAGE_SIZE = 2000

/** Loads leads for the grid — live data only. */
export function useLeads() {
  return useQuery<LeadsResult>({
    queryKey: ['leads'],
    queryFn: async () => {
      const supabase = createClient()
      const { data, error } = await supabase
        .from('leads')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE)

      if (error) throw error
      return { rows: (data ?? []) as LeadRow[], isDemo: false }
    },
  })
}
