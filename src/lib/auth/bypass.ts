/**
 * Dev-only auth bypass.
 *
 * Temporary convenience while no auth users exist yet: with `DISABLE_AUTH=true`
 * in `.env.local`, the login wall is skipped so the app shell is reachable
 * locally. Production always enforces login — the `NODE_ENV` guard makes the
 * flag inert in a production build no matter how the environment is set, so
 * this cannot be switched on by accident on a deployed instance.
 *
 * Delete the flag (and its call sites) once real users can be seeded.
 *
 * Server-only: `DISABLE_AUTH` is not a `NEXT_PUBLIC_` variable, so never import
 * this from a client component — it would read as `undefined` there.
 */
export function isAuthBypassed(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.DISABLE_AUTH === 'true'
}
