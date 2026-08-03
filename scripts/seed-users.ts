/**
 * Seed the two accounts this single-workspace build ships with.
 *
 * Signups are disabled in Supabase Auth, so accounts are created here with the
 * service-role key instead.
 *
 *   pnpm seed:users --builder you@agency.com:s3cret --client ritesh@client.com:s3cret
 *
 * Optional display names (otherwise derived from the email local-part):
 *
 *   --builder-name "Your Name"  --client-name "Ritesh Patel"
 *
 * Idempotent: re-running skips users that already exist but still reconciles
 * their profiles.role, so it is safe to run after a partial failure.
 *
 * Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local.
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '../src/types/db'
import type { ProfileRole } from '../src/types/domain'

// ---------------------------------------------------------------------------
// .env.local
// ---------------------------------------------------------------------------

/**
 * Minimal dotenv-compatible parser — enough for KEY=value files with optional
 * quoting, `export ` prefixes, and trailing `# comments`. Avoids taking on a
 * dependency for fifteen lines of string handling.
 *
 * Values already present in the real environment win, so CI can override.
 */
function loadEnvFile(path: string): void {
  if (!existsSync(path)) return

  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const separator = line.indexOf('=')
    if (separator === -1) continue

    let key = line.slice(0, separator).trim()
    if (key.startsWith('export ')) key = key.slice('export '.length).trim()
    if (!key) continue

    let value = line.slice(separator + 1).trim()

    const isQuoted =
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)

    if (isQuoted) {
      value = value.slice(1, -1)
    } else {
      // Strip a trailing comment, but only when whitespace separates it, so a
      // '#' inside a password or key survives.
      value = value.replace(/\s+#.*$/, '')
    }

    if (process.env[key] === undefined) process.env[key] = value
  }
}

// ---------------------------------------------------------------------------
// args
// ---------------------------------------------------------------------------

type SeedSpec = {
  role: ProfileRole
  email: string
  password: string
  fullName: string
}

const USAGE = `
Usage:
  pnpm seed:users --builder <email:password> --client <email:password>
                  [--builder-name "Full Name"] [--client-name "Full Name"]

Both --builder and --client are required.
`.trim()

function getFlag(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag)
  if (index === -1) return undefined

  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} needs a value.`)
  }
  return value
}

/** Splits on the FIRST colon only, so passwords may contain colons. */
function parseCredentials(flag: string, value: string): { email: string; password: string } {
  const separator = value.indexOf(':')
  if (separator === -1) {
    throw new Error(`${flag} must look like email:password (got "${value}").`)
  }

  const email = value.slice(0, separator).trim()
  const password = value.slice(separator + 1)

  if (!email.includes('@')) throw new Error(`${flag}: "${email}" is not an email address.`)
  if (!password) throw new Error(`${flag}: password is empty.`)

  return { email, password }
}

/** "ritesh.patel@x.com" -> "Ritesh Patel" */
function deriveFullName(email: string): string {
  return email
    .split('@')[0]
    .split(/[._\-+]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function parseArgs(argv: string[]): SeedSpec[] {
  const builder = getFlag(argv, '--builder')
  const client = getFlag(argv, '--client')

  if (!builder || !client) throw new Error(USAGE)

  const builderCredentials = parseCredentials('--builder', builder)
  const clientCredentials = parseCredentials('--client', client)

  return [
    {
      role: 'builder',
      ...builderCredentials,
      fullName:
        getFlag(argv, '--builder-name') ?? deriveFullName(builderCredentials.email),
    },
    {
      role: 'client',
      ...clientCredentials,
      fullName:
        getFlag(argv, '--client-name') ?? deriveFullName(clientCredentials.email),
    },
  ]
}

// ---------------------------------------------------------------------------
// seeding
// ---------------------------------------------------------------------------

type Admin = SupabaseClient<Database>

/** The admin API has no lookup-by-email, so page through until we find a match. */
async function findUserIdByEmail(admin: Admin, email: string): Promise<string | null> {
  const perPage = 200
  const needle = email.toLowerCase()

  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage })
    if (error) throw new Error(`listUsers failed: ${error.message}`)

    const match = data.users.find((user) => user.email?.toLowerCase() === needle)
    if (match) return match.id

    if (data.users.length < perPage) return null
  }

  return null
}

/**
 * The handle_new_user trigger already inserted a profile with role 'client'.
 * Reconcile it without clobbering a full_name the user may have changed.
 */
async function ensureProfile(
  admin: Admin,
  userId: string,
  spec: SeedSpec,
): Promise<'created' | 'role updated' | 'already correct'> {
  const { data: existing, error: selectError } = await admin
    .from('profiles')
    .select('id, role')
    .eq('id', userId)
    .maybeSingle()

  if (selectError) throw new Error(`profiles lookup failed: ${selectError.message}`)

  if (!existing) {
    const { error } = await admin
      .from('profiles')
      .insert({ id: userId, full_name: spec.fullName, role: spec.role })
    if (error) throw new Error(`profiles insert failed: ${error.message}`)
    return 'created'
  }

  if (existing.role !== spec.role) {
    const { error } = await admin
      .from('profiles')
      .update({ role: spec.role })
      .eq('id', userId)
    if (error) throw new Error(`profiles update failed: ${error.message}`)
    return 'role updated'
  }

  return 'already correct'
}

type Result = {
  email: string
  role: ProfileRole
  userAction: 'created' | 'existed'
  profileAction: 'created' | 'role updated' | 'already correct'
}

async function seedUser(admin: Admin, spec: SeedSpec): Promise<Result> {
  let userId = await findUserIdByEmail(admin, spec.email)
  let userAction: Result['userAction'] = 'existed'

  if (!userId) {
    const { data, error } = await admin.auth.admin.createUser({
      email: spec.email,
      password: spec.password,
      email_confirm: true,
      user_metadata: { full_name: spec.fullName },
    })

    if (error) throw new Error(`createUser(${spec.email}) failed: ${error.message}`)
    if (!data.user) throw new Error(`createUser(${spec.email}) returned no user.`)

    userId = data.user.id
    userAction = 'created'
  }

  const profileAction = await ensureProfile(admin, userId, spec)

  return { email: spec.email, role: spec.role, userAction, profileAction }
}

async function main(): Promise<void> {
  loadEnvFile(resolve(process.cwd(), '.env.local'))

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url) throw new Error('NEXT_PUBLIC_SUPABASE_URL is missing from .env.local.')
  if (!serviceRoleKey) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY is missing from .env.local. Copy it from Supabase → Project Settings → API → service_role.',
    )
  }

  const specs = parseArgs(process.argv.slice(2))

  const admin = createClient<Database>(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  console.log(`Seeding ${specs.length} users into ${url}\n`)

  const results: Result[] = []
  for (const spec of specs) {
    process.stdout.write(`  ${spec.role.padEnd(7)} ${spec.email} … `)
    const result = await seedUser(admin, spec)
    console.log(`user ${result.userAction}, profile ${result.profileAction}`)
    results.push(result)
  }

  console.log('\nSummary')
  console.log('-------')
  for (const result of results) {
    console.log(
      `  ${result.role.padEnd(7)} ${result.email.padEnd(34)} ${
        result.userAction === 'created' ? 'new account' : 'existing account'
      }, role ${result.profileAction}`,
    )
  }
  console.log(
    `\nDone. ${results.filter((r) => r.userAction === 'created').length} created, ` +
      `${results.filter((r) => r.userAction === 'existed').length} already present.`,
  )
  console.log('Sign in at /login — signups stay disabled in Supabase Auth.')
}

main().catch((error: unknown) => {
  console.error(`\nSeeding failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
