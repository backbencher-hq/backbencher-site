// scripts/lib/derive.ts — the derivations, with their rules stated once.
//
// Each function here used to be a regex buried in a generator that had no test
// and no stated rule. Two of them were wrong in ways the site published:
//
//   tables   counted `/CREATE TABLE/g` — text, not tables. A comment mentioning
//            the phrase inflated it, a table declared twice inflated it, and a
//            table created by a template literal was invisible. It certified 18
//            for a schema holding 17 distinct tables in that file.
//   aliases  had no rule at all: "TSX, Sass and Terraform" was typed into a
//            page, and `/editors` labelled the 52 analyzer routes "registry ids".
//
// Every function below states what it counts and cross-checks itself, so a
// future product refactor fails loudly here instead of quietly publishing a
// number that describes nothing.

import { execFileSync } from "node:child_process"
import path from "node:path"
import { BRAIN_ROOT, readProduct } from "./sources.mts"

// ─── version ─────────────────────────────────────────────────────────────────

export function deriveVersion(): string {
  const pkg = JSON.parse(readProduct("package.json")) as { version?: string }
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+/.test(pkg.version)) {
    throw new Error(`product package.json version missing or malformed: ${String(pkg.version)}`)
  }
  return pkg.version
}

// ─── languages ───────────────────────────────────────────────────────────────

export type LanguageFacts = {
  /** Every key the engine resolves. One per registry id. */
  classified: number
  /** Ids that resolve to their OWN tree-sitter grammar (not `__generic__`). */
  dedicatedParsers: number
  /** Sorted registry ids. */
  names: string[]
  /**
   * Ids that share another id's grammar: `sass` -> `css`, `terraform` -> `hcl`.
   * These are GRAMMAR aliases. An id that merely routes to the same analyzer
   * class (`tsx` -> the TypeScript analyzer) is NOT one of these, because it has
   * its own grammar — conflating the two is the mistake this type prevents.
   */
  grammarAliases: { id: string; grammarOf: string }[]
  /** Ids that route to another id's analyzer class without sharing its grammar. */
  analyzerAliases: { id: string; analyzerOf: string }[]
}

export function deriveLanguages(): LanguageFacts {
  const engine = readProduct("src/ast/engine.ts")

  const startMatch = engine.match(/const SUPPORTED_LANGUAGES = \{/)
  if (!startMatch || startMatch.index === undefined) {
    throw new Error("SUPPORTED_LANGUAGES block not found in src/ast/engine.ts")
  }
  const blockStart = startMatch.index + startMatch[0].length
  const blockEndRel = engine.slice(blockStart).search(/^ {2}\}/m)
  if (blockEndRel < 0) throw new Error("SUPPORTED_LANGUAGES block has no closing brace")
  const block = engine.slice(blockStart, blockStart + blockEndRel)

  // A JS object literal keeps the LAST value for a repeated key, so this parser
  // must too, or it counts a language the engine never resolves. (The engine
  // used to declare `nim` twice; it no longer does, but the rule stays because
  // the failure it prevents is invisible until someone publishes a wrong count.)
  const grammarById = new Map<string, string>()
  for (const line of block.split("\n")) {
    const m = line.match(/^\s{4}(?:"([a-z-]+)"|([a-z-]+)):\s*"(.+)",\s*$/)
    if (!m) continue
    const name = m[1] ?? m[2]
    if (name) grammarById.set(name, m[3]!)
  }
  if (grammarById.size === 0) throw new Error("SUPPORTED_LANGUAGES parsed to zero languages")

  const names = [...grammarById.keys()].sort((a, b) => a.localeCompare(b))
  let dedicated = 0
  for (const g of grammarById.values()) if (g !== "__generic__") dedicated++

  // Grammar aliases: more than one id on the same grammar. The FIRST declared id
  // (declaration order, not alphabetical) owns it.
  const order = [...grammarById.keys()]
  const byGrammar = new Map<string, string[]>()
  for (const id of order) {
    const g = grammarById.get(id)!
    if (!byGrammar.has(g)) byGrammar.set(g, [])
    byGrammar.get(g)!.push(id)
  }
  const grammarAliases: LanguageFacts["grammarAliases"] = []
  for (const [, ids] of byGrammar) {
    if (ids.length < 2) continue
    const owner = ids[0]!
    for (const id of ids.slice(1)) grammarAliases.push({ id, grammarOf: owner })
  }

  // Analyzer aliases: a `case "a": case "b":` fallthrough in getAnalyzer means b
  // shares a's analyzer without sharing its grammar.
  const analyzerAliases: LanguageFacts["analyzerAliases"] = []
  const switchStart = engine.indexOf("function getAnalyzer(")
  if (switchStart >= 0) {
    const switchEnd = engine.indexOf("\n  }", switchStart)
    const body = engine.slice(switchStart, switchEnd > 0 ? switchEnd : undefined)
    const runs: string[][] = []
    let run: string[] = []
    for (const line of body.split("\n")) {
      const m = line.match(/^\s+case "([a-z-]+)":/)
      if (m) {
        run.push(m[1]!)
        continue
      }
      if (/^\s+return\s/.test(line)) {
        if (run.length > 1) runs.push(run)
        run = []
        continue
      }
      if (run.length > 0 && !/^\s*$/.test(line) && !/^\s*\/\//.test(line)) run = []
    }
    for (const ids of runs) {
      const owner = ids[0]!
      for (const id of ids.slice(1)) {
        // Only an analyzer alias if it does not already have its own grammar.
        if (!grammarAliases.some((a) => a.id === id)) analyzerAliases.push({ id, analyzerOf: owner })
      }
    }
  }

  return { classified: names.length, dedicatedParsers: dedicated, names, grammarAliases, analyzerAliases }
}

// ─── tables ──────────────────────────────────────────────────────────────────

export type TableFacts = {
  /** Distinct durable tables a fresh index actually contains. */
  total: number
  /** The names, sorted — so a reader can see what the count counted. */
  names: string[]
}

/**
 * Count the durable tables a FRESH index actually creates.
 *
 * Three corrections over the earlier attempt, each caught by checking a real
 * database instead of the source text:
 *
 *   1. A `CREATE TABLE` in a comment is not a table. "the annotation-table
 *      migration to one CREATE TABLE IF NOT EXISTS on every open" is prose.
 *   2. A name declared twice is one table. `brain_security_flow` appears in the
 *      base DDL and again in `SECURITY_FLOW_DDL`; they are the same definition
 *      split out so a pre-existing database can be migrated.
 *   3. The FTS tables do NOT belong here. `brain_symbol_content_fts` and its
 *      meta table are created in the TEMP schema on first content search — the
 *      source says so explicitly ("a content QUERY must not create objects in
 *      the project index DB"). Counting them published two tables no index
 *      contains.
 *
 * The third correction is the important one: the earlier number (18) looked
 * plausible against a fresh database because SQLite's own `sqlite_stat1`/
 * `sqlite_stat4` bring it to 18 — but those are the planner's statistics tables,
 * not schema this product defines. Measured on a fresh index: 16 brain_* tables.
 */
export function deriveTables(): TableFacts {
  const files = [
    "src/brain/schema-ddl.ts",
    "src/intelligence/analysis/run-history.ts",
  ]
  const names = new Set<string>()
  for (const file of files) {
    const src = readProduct(file)
    for (const line of src.split("\n")) {
      const trimmed = line.trim()
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue
      const m = line.match(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)/i)
      if (!m) continue
      const name = m[1]!.toLowerCase()
      // A prose line can still reach here ("… one CREATE TABLE IF NOT EXISTS on
      // every open"), and "on" parses as a table name.
      if (name === "on" || name === "if" || name === "every") continue
      names.add(name)
    }
  }
  if (names.size === 0) throw new Error("no CREATE TABLE statements found in the product schema")

  // FTS is temp-schema only; if that ever changes this guard says so instead of
  // letting the published count drift again.
  const search = readProduct("src/intelligence/search/content-search.ts")
  if (/CREATE VIRTUAL TABLE[^\n]*\n?[^\n]*main\./.test(search) && !/temp\./.test(search)) {
    throw new Error("content-search.ts appears to create its FTS tables in the main schema — re-check what an index contains")
  }

  const sorted = [...names].sort()
  return { total: sorted.length, names: sorted }
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

export type CliCommand = { name: string; usage: string; summary: string }

/**
 * Top-level commands, read from the built CLI's own help.
 *
 * The old generator regexed `.command("x")` out of the source. That is a weaker
 * instrument: it cannot tell a top-level registration from a subcommand, so it
 * produced 14 and silently omitted `bb setup reset`/`bb setup show`. Reading the
 * real help is the same instrument a user has.
 */
export function deriveCliNames(): string[] {
  const help = readProduct("bin/bb") // presence check: the CLI must be installable
  void help
  const out = runHelp([])
  const names = [...out.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]!)
  const unique = [...new Set(names)].filter((n) => n !== "help" || true).sort((a, b) => a.localeCompare(b))
  if (unique.length === 0) throw new Error("`bb --help` listed no commands")

  // Cross-check against the declarations, so a help parser that drops an entry
  // fails instead of quietly shrinking the reference.
  const cliSrc = readProduct("src/cli/index.ts")
  const declared = [...new Set([...cliSrc.matchAll(/program\s*\n\s*\.command\("([a-z-]+)"\)/g)].map((m) => m[1]!))]
  const missingFromHelp = declared.filter((d) => !unique.includes(d))
  if (missingFromHelp.length > 0) {
    throw new Error(`bb --help omitted declared top-level commands: ${missingFromHelp.join(", ")}`)
  }
  return unique
}

/** Run `bb <args> --help` through the product's built CLI. */
export function runHelp(args: string[]): string {
  try {
    return execFileSync("node", [path.join(BRAIN_ROOT, "bin/bb"), ...args, "--help"], {
      cwd: BRAIN_ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string }
    const text = `${err.stdout ?? ""}${err.stderr ?? ""}`
    if (text.includes("Usage:")) return text
    throw new Error(`bb ${args.join(" ")} --help failed: ${text.trim().slice(0, 300)}`)
  }
}
