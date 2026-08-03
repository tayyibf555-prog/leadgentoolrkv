/**
 * Supabase session refresh + route protection.
 *
 * Next 16 renamed the `middleware` file convention to `proxy` (the exported
 * function is `proxy`, not `middleware`) — see
 * node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md.
 * The file sits at src/proxy.ts because `app/` lives under src/. Proxy defaults
 * to the Node.js runtime in v16; setting `runtime` here would throw.
 *
 * Two jobs:
 *   1. Refresh the Supabase auth cookies on every request, so server components
 *      never render against an expired token.
 *   2. Bounce unauthenticated traffic to /login. Signups are disabled, so
 *      /login is the only unauthenticated page.
 */

import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

import { isAuthBypassed } from '@/lib/auth/bypass'

/**
 * Machine-to-machine endpoints. Apify posts here with its own shared-secret
 * token and internal ingestion continuation calls carry INTERNAL_API_SECRET, so
 * they authenticate themselves and must never be redirected to a login page.
 * They skip session handling entirely — there is no cookie to refresh.
 */
const UNAUTHENTICATED_API_PREFIXES = ['/api/webhooks', '/api/ingest']

/** The only page reachable while signed out. */
const LOGIN_PATH = '/login'

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Dev-only escape hatch (see src/lib/auth/bypass.ts). Skips every auth check
  // and redirect below, and skips session handling entirely — the request goes
  // through with its headers untouched. Inert in a production build.
  if (isAuthBypassed()) {
    // Nothing to sign into while the wall is down, so the login page is a
    // dead end. Send it home instead.
    if (pathname === LOGIN_PATH) {
      const homeUrl = request.nextUrl.clone()
      homeUrl.pathname = '/'
      homeUrl.search = ''
      return NextResponse.redirect(homeUrl)
    }

    return NextResponse.next()
  }

  if (UNAUTHENTICATED_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next()
  }

  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value)
          }
          response = NextResponse.next({ request })
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options)
          }
          // @supabase/ssr >= 0.12 hands back the no-store headers that must
          // accompany a rotated auth cookie, so no CDN can serve one user's
          // fresh session token to somebody else.
          for (const [key, value] of Object.entries(headers)) {
            response.headers.set(key, value)
          }
        },
      },
    },
  )

  // Nothing may run between createServerClient and getUser: getUser is what
  // triggers the refresh, and any intervening await can drop the rotated cookies.
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const isLoginPage = pathname === LOGIN_PATH

  /**
   * Carries any cookies Supabase just rotated or cleared onto a response that
   * ends the request here.
   *
   * Only the cookies — never `response.headers` wholesale. `NextResponse.next()`
   * carries an internal `x-middleware-next: 1` header, and copying that onto a
   * redirect or a JSON body tells Next to ignore this response and carry on
   * routing (which silently turns a 401 into a 404).
   */
  function withRefreshedCookies(target: NextResponse): NextResponse {
    for (const cookie of response.cookies.getAll()) {
      target.cookies.set(cookie)
    }
    return target
  }

  if (!user && !isLoginPage) {
    // A redirect to an HTML login page is meaningless to a fetch() caller —
    // the SSE chat route and the grid's data calls need a status they can
    // branch on, so API routes get a 401 instead.
    if (pathname.startsWith('/api/')) {
      return withRefreshedCookies(
        NextResponse.json({ error: 'unauthenticated' }, { status: 401 }),
      )
    }

    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = LOGIN_PATH
    loginUrl.search = ''
    if (pathname !== '/') {
      loginUrl.searchParams.set('redirectTo', pathname + request.nextUrl.search)
    }
    return withRefreshedCookies(NextResponse.redirect(loginUrl))
  }

  if (user && isLoginPage) {
    const homeUrl = request.nextUrl.clone()
    homeUrl.pathname = '/'
    homeUrl.search = ''
    return withRefreshedCookies(NextResponse.redirect(homeUrl))
  }

  return response
}

export const config = {
  matcher: [
    /*
     * Everything except:
     *   - _next/static  (build output)
     *   - _next/image   (image optimiser)
     *   - favicon.ico and other static image assets
     */
    '/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
}
