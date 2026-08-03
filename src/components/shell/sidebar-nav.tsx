'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  ActivityIcon,
  LayoutDashboardIcon,
  MessageSquareIcon,
  SettingsIcon,
  UsersIcon,
  type LucideIcon,
} from 'lucide-react'

import { cn } from '@/lib/utils'

type NavItem = {
  href: string
  label: string
  icon: LucideIcon
}

const NAV_ITEMS: NavItem[] = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboardIcon },
  { href: '/chat', label: 'Chat', icon: MessageSquareIcon },
  { href: '/leads', label: 'Leads', icon: UsersIcon },
  { href: '/runs', label: 'Runs', icon: ActivityIcon },
  { href: '/settings', label: 'Settings', icon: SettingsIcon },
]

export function SidebarNav() {
  const pathname = usePathname()

  return (
    <nav aria-label="Main" className="flex-1 overflow-y-auto p-2">
      <ul className="grid gap-0.5">
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          // '/' would prefix-match every route, so it has to match exactly.
          const isActive =
            href === '/' ? pathname === '/' : pathname.startsWith(href)

          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'flex h-7 items-center gap-2 rounded-md px-2 text-[13px] font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  isActive
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                    : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                {label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
