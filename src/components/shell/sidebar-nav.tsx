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
                  // The sidebar surface is a fixed forest green, so contrast is
                  // carried by white alpha rather than the neutral theme tokens.
                  'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-white/40',
                  isActive
                    ? 'bg-white/10 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]'
                    : 'text-white/70 hover:bg-white/5 hover:text-white',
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
