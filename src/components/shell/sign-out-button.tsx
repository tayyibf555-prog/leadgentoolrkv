'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2Icon, LogOutIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'

export function SignOutButton() {
  const router = useRouter()
  const [isSigningOut, setIsSigningOut] = useState(false)

  async function handleSignOut() {
    setIsSigningOut(true)

    const supabase = createClient()
    const { error } = await supabase.auth.signOut()

    if (error) {
      toast.error('Could not sign out', { description: error.message })
      setIsSigningOut(false)
      return
    }

    router.replace('/login')
    router.refresh()
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={handleSignOut}
      disabled={isSigningOut}
      aria-label="Sign out"
      title="Sign out"
      // Ghost's neutral hover (light grey fill, dark text) reads as a hole
      // punched in the forest-green sidebar, so it is restated in white alpha.
      className="text-white/70 hover:bg-white/10 hover:text-white focus-visible:border-white/40 focus-visible:ring-white/30 dark:hover:bg-white/10"
    >
      {isSigningOut ? (
        <Loader2Icon className="animate-spin" />
      ) : (
        <LogOutIcon />
      )}
    </Button>
  )
}
