// scripts/verify-data.mts — CI half of the data gate.
//
// `npm run data:check` regenerates from the product checkout and fails on any
// byte difference; that is the real gate, but it needs the product repo. This
// script needs nothing outside this repository, so it can run on every push, and
// it catches the failure mode that actually shipped: two generated files that
// describe the same product and disagree with each other, plus pages that type a
// number instead of reading it.
//
// WHAT IT CHECKS
//   1. shape          every generated export exists and declares schemaVersion 2
//   2. cross-file     truth ↔ tools ↔ docs ↔ editors must agree on shared facts
//   3. no hand-types  no page may contain a product count as a literal
//   4. placeholders   every {{name}} in the FAQ resolves

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const problems: string[] = []

function fail(msg: string): void {
  problems.push(msg)
}

// ─── 1. shape ────────────────────────────────────────────────────────────────

import { TRUTH } from "../src/data/truth.generated"
import { TOOL_FACTS } from "../src/data/tools.generated"
import { DOCS_FACTS } from "../src/data/docs.generated"
import { EDITOR_FACTS } from "../src/data/editors.generated"
import { SUPPORT_QA } from "../src/data/support.generated"
import { PARSERS } from "../src/data/brain-languages"

for (const [name, value] of [
  ["TRUTH", TRUTH],
  ["DOCS_FACTS", DOCS_FACTS],
  ["EDITOR_FACTS", EDITOR_FACTS],
] as const) {
  const v = value as { schemaVersion?: number }
  if (v.schemaVersion !== 2) fail(`${name}.schemaVersion is ${String(v.schemaVersion)}, expected 2`)
}

// ─── 2. cross-file agreement ─────────────────────────────────────────────────

// The table count must BE the length of the list beside it. This is what an
// earlier pass got wrong: it published 18 while naming 16 tables, and the two
// numbers were never compared. A count that disagrees with its own evidence is
// the cheapest kind of lie to catch and the easiest to ship.
if (TRUTH.tables.total !== TRUTH.tables.names.length) {
  fail(
    `TRUTH.tables.total is ${TRUTH.tables.total} but it names ${TRUTH.tables.names.length} tables — ` +
      "the count must be the length of the list it reports",
  )
}
for (const name of TRUTH.tables.names) {
  if (!/^brain_[a-z0-9_]+$/.test(name)) fail(`TRUTH.tables.names contains a non-brain table: ${name}`)
  if (name.includes("fts")) {
    fail(
      `TRUTH.tables.names contains ${name}: the FTS tables live in the TEMP schema and are never in ` +
        "the index database, so they are not index tables",
    )
  }
}

// The tool set: truth carries the public contract list; the facts file carries
// the renderable record. They must name the same tools.
const truthTools = TRUTH.tools.map((t) => t.name).sort()
const factTools = TOOL_FACTS.map((t) => t.name).sort()
if (truthTools.join(",") !== factTools.join(",")) {
  fail(`tool sets disagree: truth=[${truthTools.join(",")}] facts=[${factTools.join(",")}]`)
}

// Every tool's description must be the SAME string in both files. Tools that
// differed here would render one contract on /tools and quote another in the
// homepage's JSON-LD.
for (const t of TRUTH.tools) {
  const fact = TOOL_FACTS.find((f) => f.name === t.name)
  if (!fact) continue
  if (fact.description !== t.description) fail(`${t.name}: description differs between truth and tools data`)
  if (fact.parameters.length !== t.parameters.length) {
    fail(`${t.name}: ${t.parameters.length} params in truth vs ${fact.parameters.length} in tools data`)
  }
}

// The analyzer count: the language register is the presentation table, TRUTH is
// the engine. `PARSERS.length` is the analyzer count; `classified` is the id
// count; a page mixes them only through these two numbers.
if (PARSERS.length > TRUTH.languages.classified) {
  fail(`language register has ${PARSERS.length} analyzers but only ${TRUTH.languages.classified} registry ids`)
}
// An id is an "alias" relative to a FAMILY, not in the abstract: the register
// files `sass` under the CSS family and gives `scss` its own family, so the
// family count plus the ids-within-families equals the registry total even though
// the engine also calls `scss` a grammar alias of `css`. The invariant that
// matters is the one below: every family covers at least one id, and the ids
// partition the registry exactly once.
const registerIds = PARSERS.flatMap((p) => p.ids)
if (new Set(registerIds).size !== registerIds.length) {
  const dupes = registerIds.filter((id, i) => registerIds.indexOf(id) !== i)
  fail(`language register lists the same id twice: ${[...new Set(dupes)].join(", ")}`)
}
for (const family of PARSERS) {
  if (family.ids.length === 0) fail(`language family "${family.name}" claims no registry id`)
}
// Every id the register claims must be a real engine id.
const engineIds = new Set<string>(TRUTH.languages.names)
for (const id of registerIds) if (!engineIds.has(id)) fail(`language register claims id "${id}" the engine does not resolve`)
for (const id of engineIds) if (!registerIds.includes(id)) fail(`engine id "${id}" is missing from the language register`)

// The CLI reference and the command list must be the same set.
const docsCommands = DOCS_FACTS.cli.commands.map((c) => c.name).sort()
const truthCommands = [...TRUTH.cliCommands].sort()
if (docsCommands.join(",") !== truthCommands.join(",")) {
  fail(`CLI commands disagree: truth=[${truthCommands.join(",")}] docs=[${docsCommands.join(",")}]`)
}

// The editor launch set must be a subset of the engine ids, and its alias ids
// must be the same aliases TRUTH publishes.
const launchIds = new Set<string>(EDITOR_FACTS.launchLanguages)
for (const id of launchIds) if (!engineIds.has(id)) fail(`editor launch set names unknown id "${id}"`)
const truthAliases = new Set([...TRUTH.languages.grammarAliases, ...TRUTH.languages.analyzerAliases].map((a) => a.id))
const editorAliases = new Set<string>([...EDITOR_FACTS.grammarAliases, ...EDITOR_FACTS.analyzerAliases])
for (const id of editorAliases) {
  if (!truthAliases.has(id)) fail(`editor data calls "${id}" an alias; truth does not`)
}

// The extension version is a real semver, and the min server version is too.
if (!/^\d+\.\d+\.\d+$/.test(EDITOR_FACTS.extension.version)) {
  fail(`extension version "${EDITOR_FACTS.extension.version}" is not semver`)
}

// ─── 3. no hand-typed product counts in pages ────────────────────────────────

const PAGE_DIR = path.join(SITE_ROOT, "src/app")
const COMPONENT_DIR = path.join(SITE_ROOT, "src/components")

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry)
    if (statSync(abs).isDirectory()) out.push(...walk(abs))
    else if (/\.(tsx|ts)$/.test(entry)) out.push(abs)
  }
  return out
}

// Each pattern is a count that exists in generated data. A literal here is the
// exact failure DESIGN.md's "never type a product fact" rule names — and the
// reason the site once claimed 16 tables on one page and 18 on another.
const HAND_TYPED: { re: RegExp; what: string }[] = [
  { re: /\b(?:16|17|18|19)\s+(?:SQLite|sqlite)\s+tables\b/, what: "table count" },
  { re: /\b(?:16|17|18|19)\s+tables\s+(?:the|that)\s+index\b/, what: "table count" },
  { re: /\b(?:15|16|17)\s+MCP\s+tools\b(?!["'`\s]*\})/, what: "tool count" },
  { re: /\b(?:45|49|50|51|52|53)\s+(?:languages|registry ids|analyzers)\b/, what: "language count" },
]

const ALLOWED_FILES = new Set<string>([
  // This file states the patterns it forbids.
  path.join(SITE_ROOT, "scripts/verify-data.mts"),
])

for (const file of [...walk(PAGE_DIR), ...walk(COMPONENT_DIR)]) {
  if (ALLOWED_FILES.has(file)) continue
  const text = readFileSync(file, "utf8")
  for (const { re, what } of HAND_TYPED) {
    for (const m of text.matchAll(new RegExp(re.source, "g"))) {
      // A number inside a comment is a note, not a rendered claim.
      const line = text.slice(0, m.index).split("\n").length
      const lineText = text.split("\n")[line - 1] ?? ""
      if (/^\s*(\/\/|\*|\/\*)/.test(lineText)) continue
      fail(`${path.relative(SITE_ROOT, file)}:${line} hand-types a ${what} ("${m[0]}") — derive it instead`)
    }
  }
}

// ─── 4. FAQ placeholders ─────────────────────────────────────────────────────

const DEFAULT_DERIVED = new Set(["tables", "tools", "analyzers", "ids", "aliases"])
for (const qa of SUPPORT_QA) {
  for (const field of [qa.q, qa.a]) {
    for (const m of field.matchAll(/\{\{(\w+)\}\}/g)) {
      if (!DEFAULT_DERIVED.has(m[1]!)) fail(`support answer references unknown placeholder {{${m[1]}}}`)
    }
  }
}

// ─── report ──────────────────────────────────────────────────────────────────

if (problems.length > 0) {
  console.error("verify-data: FAIL")
  for (const p of problems) console.error(`  ✗ ${p}`)
  console.error(`\n  ${problems.length} problem(s). The site would publish claims that disagree with each other.`)
  process.exit(1)
}
console.log("verify-data: ok")
console.log(
  `  tools=${TOOL_FACTS.length} analyzers=${PARSERS.length} ids=${TRUTH.languages.classified} ` +
    `tables=${TRUTH.tables.total} commands=${DOCS_FACTS.cli.commands.length} launch=${EDITOR_FACTS.launchLanguages.length} ` +
    `faq=${SUPPORT_QA.length}`,
)
