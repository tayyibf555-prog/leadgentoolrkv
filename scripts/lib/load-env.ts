/**
 * Minimal dotenv-compatible parser — enough for KEY=value files with optional
 * quoting, `export ` prefixes, and trailing `# comments`. Avoids taking on a
 * dependency for thirty lines of string handling.
 *
 * Values already present in the real environment win, so CI can override.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function loadEnvFile(path: string): void {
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

/** Loads `.env.local` from the repo root (scripts always run via pnpm from there). */
export function loadLocalEnv(): void {
  loadEnvFile(resolve(process.cwd(), '.env.local'))
}
