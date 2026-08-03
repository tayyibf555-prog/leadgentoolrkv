import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { RadarIcon } from 'lucide-react'

import { LoginForm } from '@/components/auth/login-form'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { createClient } from '@/lib/supabase/server'

export const metadata: Metadata = {
  title: 'Sign in · Lead Gen Co-Pilot',
}

/**
 * Only same-origin, non-protocol-relative paths are honoured, so a crafted
 * ?redirectTo= cannot bounce a freshly signed-in user off to another host.
 */
function safeRedirect(target: string | undefined): string {
  if (!target) return '/'
  if (!target.startsWith('/') || target.startsWith('//')) return '/'
  return target
}

export default async function LoginPage({
  searchParams,
}: {
  // Next 16: searchParams is a promise.
  searchParams: Promise<{ redirectTo?: string }>
}) {
  const { redirectTo } = await searchParams
  const destination = safeRedirect(redirectTo)

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (user) redirect(destination)

  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <Card>
          <CardHeader>
            <div
              aria-hidden
              className="mb-1 grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground"
            >
              <RadarIcon className="size-4" />
            </div>
            <CardTitle className="text-base">Lead Gen Co-Pilot</CardTitle>
            <CardDescription>Sign in to continue.</CardDescription>
          </CardHeader>
          <CardContent>
            <LoginForm redirectTo={destination} />
          </CardContent>
        </Card>

        <p className="mt-4 text-center text-xs text-muted-foreground">
          Accounts are provisioned by your administrator.
        </p>
      </div>
    </main>
  )
}
