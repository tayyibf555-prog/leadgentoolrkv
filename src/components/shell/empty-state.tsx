import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon
  title: string
  description: string
  /** Optional call to action — an empty screen should offer a way forward. */
  action?: ReactNode
}) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="flex max-w-xs flex-col items-center gap-2 rounded-xl border border-dashed px-8 py-10 text-center">
        <div
          aria-hidden
          className="grid size-8 place-items-center rounded-lg bg-muted text-muted-foreground"
        >
          <Icon className="size-4" />
        </div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-balance text-muted-foreground">{description}</p>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </div>
  )
}
