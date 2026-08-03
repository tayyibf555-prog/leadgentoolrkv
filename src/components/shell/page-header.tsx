import type { ReactNode } from 'react'

/**
 * The sticky bar at the top of every app page. Kept deliberately shallow (h-12)
 * so the leads grid gets as much vertical room as possible.
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: string
  actions?: ReactNode
}) {
  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-4 border-b bg-background/80 px-4 backdrop-blur-sm">
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-sm font-semibold tracking-tight">{title}</h1>
        {description ? (
          <p className="truncate text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex items-center gap-1.5">{actions}</div> : null}
    </header>
  )
}
