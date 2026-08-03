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
        {/* Forest-green shell: the surface is a fixed brand colour rather than a
            theme token, so every child states its own white-alpha tint instead
            of inheriting the neutral foreground used by the rest of the app. */}
        <aside className="flex w-56 shrink-0 flex-col border-r border-black/20 bg-[#1d4230] text-white">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/10 px-3">
            <div
              aria-hidden
              className="grid size-6 shrink-0 place-items-center rounded-md bg-white/10 text-white ring-1 ring-white/15 ring-inset"
            >
              <RadarIcon className="size-3.5" />
            </div>
            <span className="truncate text-[13px] font-semibold tracking-tight text-white">
              Lead Gen Co-Pilot
            </span>
          </div>

          <SidebarNav />

          <div className="shrink-0 border-t border-white/10 p-2">
            {bypassed ? (
              <Badge
                variant="outline"
                className="mb-1 w-full justify-start border-white/25 font-normal text-[11px] text-white/70"
                title="DISABLE_AUTH=true — the login wall is off in this dev build"
              >
                Auth off (dev)
              </Badge>
            ) : null}

            <div className="flex items-center gap-1.5 rounded-md px-1.5 py-1">
              <div className="min-w-0 flex-1">
                <p
                  className="truncate text-xs font-medium text-white"
                  title={primaryLine}
                >
                  {primaryLine}
                </p>
                <p
                  className="truncate text-[11px] text-white/60"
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
