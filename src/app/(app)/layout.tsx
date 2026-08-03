import { redirect } from 'next/navigation'
import { RadarIcon } from 'lucide-react'

import { Providers } from '@/components/providers'
import { SidebarNav } from '@/components/shell/sidebar-nav'
import { SignOutButton } from '@/components/shell/sign-out-button'
import { Badge } from '@/components/ui/badge'
import { isAuthBypassed } from '@/lib/auth/bypass'
import { createClient } from '@/lib/supabase/server'

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const supabase = await createClient()

  // src/proxy.ts already bounces signed-out traffic, but this is the check that
  // actually guards the data: proxy matchers can be edited or bypassed, and
  // every render below assumes a real user.
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const bypassed = isAuthBypassed()

  if (!user && !bypassed) redirect('/login')

  // Bypassed and signed out means there is no id to look a profile up by.
  const { data: profile } = user
    ? await supabase
        .from('profiles')
        .select('full_name, role')
        .eq('id', user.id)
        .maybeSingle()
    : { data: null }

  // The email is always on screen: as the secondary line when we know the
  // person's name, and as the primary line when we don't. With no session it is
  // a stand-in dev identity, treated as a builder.
  const fullName = profile?.full_name?.trim() || null
  const email = user?.email ?? 'dev@local'
  const role = user ? profile?.role : 'builder'
  const primaryLine = fullName ?? email
  const secondaryLine = fullName ? email : role === 'builder' ? 'Builder' : 'Client'

  return (
    <Providers>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
            <div
              aria-hidden
              className="grid size-6 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground"
            >
              <RadarIcon className="size-3.5" />
            </div>
            <span className="truncate text-[13px] font-semibold tracking-tight">
              Lead Gen Co-Pilot
            </span>
          </div>

          <SidebarNav />

          <div className="shrink-0 border-t p-2">
            {bypassed ? (
              <Badge
                variant="outline"
                className="mb-1 w-full justify-start font-normal text-[11px] text-muted-foreground"
                title="DISABLE_AUTH=true — the login wall is off in this dev build"
              >
                Auth off (dev)
              </Badge>
            ) : null}

            <div className="flex items-center gap-1.5 rounded-md px-1.5 py-1">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium" title={primaryLine}>
                  {primaryLine}
                </p>
                <p
                  className="truncate text-[11px] text-muted-foreground"
                  title={secondaryLine}
                >
                  {secondaryLine}
                </p>
              </div>
              <SignOutButton />
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </Providers>
  )
}
