# Fixtures

| File | Committed | What it is |
|---|---|---|
| `leads-finder.raw.local.json` | No (gitignored) | Every raw item from a real `code_crafter/leads-finder` run. Full fidelity, including real personal data — keep it local. |
| `leads-finder.sample.json` | Yes | Three items from that same real run, **sanitized**: emails, phones, personal names and LinkedIn URLs replaced with synthetic values. Field names and structure are untouched, so it documents the actor's real output shape. |
| `leads-finder.synthetic.json` | Yes | **Hand-written, not actor output.** Exercises the mapper's edge cases: field-name variants, junk placeholders, company-vs-person LinkedIn URLs, and items that must map to `null`. |

The first two are produced by `pnpm tsx scripts/capture-fixture.ts`, which starts
one real (paid) actor run. It refuses to run twice — pass `--dataset <id>` to
rebuild both files from an existing dataset for free.

`pnpm check` prefers the raw fixture, falls back to the sanitized sample, and
falls back again to the synthetic one, printing which it used. Coverage
assertions ("≥90% of items map") only apply to real actor output; the synthetic
file is checked against exact per-case expectations instead.

## Status

`leads-finder.raw.local.json` and `leads-finder.sample.json` are **not yet
captured**. Apify rejects the run with
`full-permission-actor-not-approved`: this actor requests *full access to the
Apify account*, which needs a one-time human approval in the Apify Console
before any API run will start.
