import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { DevRunForm } from '@/components/dev/dev-run-form'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Dev run · Lead Gen Co-Pilot',
}

/**
 * Dev-only harness for the Apify pipeline.
 *
 * `notFound()` runs before anything renders, so in a production build this page
 * is a 404 no matter how it is linked. The matching route handler repeats the
 * guard — a page guard alone would leave the endpoint itself reachable.
 */
export default function DevRunPage() {
  if (process.env.NODE_ENV === 'production') notFound()

  return (
    <>
      <PageHeader
        title="Dev run"
        description="Start a capped leads-finder run to exercise the ingest pipeline."
      />
      <DevRunForm />
    </>
  )
}
