import type { Metadata } from 'next'
import { SettingsIcon } from 'lucide-react'

import { EmptyState } from '@/components/shell/empty-state'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Settings · Lead Gen Co-Pilot',
}

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Budget caps, test batch size and the website check toggle."
      />
      <EmptyState
        icon={SettingsIcon}
        title="Settings are not editable yet"
        description="Coming in a later phase."
      />
    </>
  )
}
