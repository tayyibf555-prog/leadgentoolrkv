import Link from 'next/link'
import { ArrowRightIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

/** Pre-written briefs that show the co-pilot's range in one glance. */
const EXAMPLES = [
  'UK SaaS founders, 11-50 staff, London',
  'Dentists in Manchester with a website',
  'Head of Growth at UK fintechs',
]

export function StartSearch() {
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle className="text-[13px]">Start a search</CardTitle>
      </CardHeader>

      <CardContent className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          Describe who you want to reach. The co-pilot plans the sources, runs a small test
          batch, then scales.
        </p>

        <div className="flex flex-col gap-1.5">
          {EXAMPLES.map((example) => (
            <Button
              key={example}
              asChild
              variant="outline"
              size="sm"
              className="h-auto w-full justify-start py-1.5 text-left text-[13px] font-normal whitespace-normal"
            >
              <Link href={`/chat?q=${encodeURIComponent(example)}`}>{example}</Link>
            </Button>
          ))}
        </div>

        <Button asChild size="sm" className="w-full">
          <Link href="/chat">
            Open Co-Pilot
            <ArrowRightIcon data-icon="inline-end" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  )
}
