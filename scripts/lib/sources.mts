// scripts/lib/sources.ts — the ONE place that knows where product facts live.
//
// WHY THIS FILE EXISTS
// --------------------
// Until 2026-11-30 every generator that fed this site lived in the product repo
// (backbencher-brain) and wrote to `ROOT/website/src/data/…`. That directory was
// removed when the site became its own repository, so all six generators failed
// with "website/… missing" and nobody noticed for two weeks: the committed data
// froze at product 0.1.4 while npm shipped 0.2.4, and nothing in this repo could
// regenerate it.
//
// The fix is to move the READING here, where it survives the site being its own
// repository, and to make every derived fact traceable to a product file or a
// product command. The product is located through BB_BRAIN_ROOT (default: the
// sibling checkout) and nowhere else — there is exactly one directory that can
// be the source of truth.
//
// WHAT IS DERIVED AND FROM WHERE
// ------------------------------
//   version          package.json
//   tools            docs/data/public-tools.json  (cross-checked vs the registry)
//   tables           src/brain/schema-ddl.ts + src/intelligence/search/content-search.ts
//   languages        src/ast/engine.ts SUPPORTED_LANGUAGES
//   cliCommands      `node bin/bb <cmd> --help`  (cross-checked vs .command() lines)
//
// Every reader FAILS CLOSED: a missing file or an empty parse exits non-zero
// rather than writing a partial file. A generator that can only fail is as dead
// as one that can only pass, so each reader also cross-checks its own result
// against a second, independent declaration.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

// `import.meta.dirname` is not populated by every runner this repo uses (tsx
// leaves it undefined), so the site root is derived from this module's own file
// URL — that is unambiguous under both tsx and plain node.
const HERE = path.dirname(fileURLToPath(import.meta.url))

/** The site repo root (…/backbencher-site). */
export const SITE_ROOT = path.resolve(HERE, "../..")

/** The product checkout. Override with BB_BRAIN_ROOT for a non-sibling layout. */
export const BRAIN_ROOT = path.resolve(process.env.BB_BRAIN_ROOT ?? path.join(SITE_ROOT, "../backbencher-brain"))

// Checked once, at import, so EVERY entry point reports the same actionable
// message. Without this a bad BB_BRAIN_ROOT surfaced as whichever `scandir`
// ENOENT the first generator happened to reach.
if (!existsSync(BRAIN_ROOT) || !existsSync(path.join(BRAIN_ROOT, "package.json"))) {
  fail(
    `no product checkout at ${BRAIN_ROOT}\n` +
      "  the site's data is generated from backbencher-brain; point BB_BRAIN_ROOT at it:\n" +
      "    BB_BRAIN_ROOT=/path/to/backbencher-brain npm run data",
  )
}

export function fail(msg: string): never {
  console.error(`\n  FAIL — ${msg}\n`)
  process.exit(1)
}

/** Read a product file, failing closed if it is missing. */
export function readProduct(rel: string): string {
  const abs = path.join(BRAIN_ROOT, rel)
  if (!existsSync(abs)) {
    fail(
      `product file missing: ${rel}\n` +
        `  looked in ${BRAIN_ROOT}\n` +
        `  set BB_BRAIN_ROOT to the product checkout if it lives elsewhere`,
    )
  }
  return readFileSync(abs, "utf8")
}

export function readProductJson<T>(rel: string): T {
  const raw = readProduct(rel)
  try {
    return JSON.parse(raw) as T
  } catch (e) {
    fail(`product file is not valid JSON: ${rel} (${(e as Error).message})`)
  }
}

/** Write a generated file with its provenance header, or diff it in --check. */
export function emit(opts: {
  outRel: string
  header: string
  body: string
  check: boolean
  sourceNote: string
}): void {
  const out = opts.header ? `${opts.header}\n\n${opts.body.trimEnd()}\n` : `${opts.body.trimEnd()}\n`
  const outAbs = path.join(SITE_ROOT, opts.outRel)
  if (opts.check) {
    if (!existsSync(outAbs)) fail(`${opts.outRel} missing — run: npm run data`)
    const current = readFileSync(outAbs, "utf8")
    if (current !== out) {
      fail(
        `${opts.outRel} is STALE against ${opts.sourceNote}\n` +
          "  the site data no longer matches the product it describes.\n" +
          "  Run: npm run data   (then commit the regenerated files)",
      )
    }
    console.log(`  ok  ${opts.outRel}`)
    return
  }
  mkdirSync(path.dirname(outAbs), { recursive: true })
  writeFileSync(outAbs, out)
  console.log(`  wrote ${opts.outRel}`)
}
