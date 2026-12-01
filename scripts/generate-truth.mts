// scripts/generate-truth.mts — writes src/data/truth.generated.ts.
//
// WHY .mts
//   This package is CommonJS, so tsx loads a `.ts` file as CJS and rejects the
//   top-level `await import()` the descriptors need. `.mts` is unambiguously ESM.
//
// WHAT IT DERIVES
//   version        package.json                       (provenance for these facts)
//   tables         schema-ddl.ts + content-search.ts  (distinct tables a fresh index contains)
//   languages      ast/engine.ts SUPPORTED_LANGUAGES  (ids, grammars and both alias kinds)
//   cliCommands    `bb --help` + cli/index.ts         (top-level commands)
//   tools          src/mcp/tools/<tool>/descriptor.ts (the executable contract itself)
//   install        public/install.sh                  (what the shipped installer serves)
//
// WHY DESCRIPTORS AND NOT docs/data/public-tools.json
//   public-tools.json is a generated artifact that, on 2026-11-30, was two
//   releases stale (stamped 0.2.2 against a 0.2.4 product). Reading it would have
//   meant publishing a stale contract and calling it derived. The descriptors are
//   the contract authority — docs/tools/*.md, public-tools.json and this site are
//   all rendered FROM them — and they import only types, so importing them here
//   cannot drift from what the MCP server actually serves.
//
// WHY `version` IS RECORDED BUT NOT PUBLISHED
//   The site deliberately stopped showing a CLI version (9d2ef52e: the install
//   path is @latest, so a pinned number goes stale by design). One commit later
//   (a75a9a65) re-published it through JSON-LD, which is how the live homepage
//   came to claim 0.1.4 while npm shipped 0.2.4. The field stays as PROVENANCE —
//   it says which release these facts were read from — and no page renders it.
//
// Run:  npm run data        (regenerate)
//      npm run data:check   (verify byte-identity; CI uses this)

import { deriveCliNames, deriveLanguages, deriveTables, deriveVersion } from "./lib/derive.mts"
import { emit, readProduct, readProductJson, BRAIN_ROOT, SITE_ROOT } from "./lib/sources.mts"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"

const CHECK = process.argv.includes("--check")

type JsonProp = { type?: string; description?: string }
type Descriptor = {
  name: string
  description: string
  inputSchema: { properties?: Record<string, JsonProp>; required?: readonly string[] }
  mutability: string
  requiresIndex: boolean
  modes: readonly string[]
  plannedModes?: readonly string[]
  documentation: {
    category: string
    summary: string
    defaults?: Record<string, string | number | boolean>
    examples?: readonly Record<string, unknown>[]
  }
}

async function main(): Promise<void> {
  // ─── tools, from the executable descriptors ────────────────────────────────

  const toolsDir = path.join(BRAIN_ROOT, "src/mcp/tools")
  const toolDirs = readdirSync(toolsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && readdirSync(path.join(toolsDir, e.name)).includes("descriptor.ts"))
    .map((e) => e.name)
    .sort()
  if (toolDirs.length === 0) throw new Error("no tool descriptor directories found in src/mcp/tools")

  const descriptors: Descriptor[] = []
  for (const dir of toolDirs) {
    const mod = (await import(path.join(toolsDir, dir, "descriptor.ts").replace(/\\/g, "/"))) as {
      descriptor?: Descriptor
    }
    const d = mod.descriptor
    if (!d) throw new Error(`tools/${dir}/descriptor.ts exports no \`descriptor\``)
    if (d.name !== dir) throw new Error(`descriptor in tools/${dir} is named ${d.name} — the directory is the contract name`)
    descriptors.push(d)
  }

  // Cross-check against the assembled registry, so a descriptor that exists but
  // is never wired is caught instead of published as if it were served.
  const registrySrc = readProduct("src/mcp/tool-registry.ts")
  const imported = [
    ...registrySrc.matchAll(/^import \{ descriptor as ([A-Za-z0-9_$]+) \} from "\.\/tools\/([^"/]+)\/descriptor"$/gm),
  ].map((m) => ({ binding: m[1]!, tool: m[2]! }))
  if (imported.length === 0) throw new Error("registry shape moved: no descriptor imports found")
  const assemb = registrySrc.indexOf("const descriptors = [")
  const assembEnd = registrySrc.indexOf("] as const satisfies", assemb)
  if (assemb < 0 || assembEnd < 0) throw new Error("registry shape moved: assembled descriptors array not found")
  const assembled = [...registrySrc.slice(assemb, assembEnd).matchAll(/^\s*([A-Za-z0-9_$]+),\s*$/gm)].map((m) => m[1]!)
  const assembledTools = assembled.map((b) => {
    const entry = imported.find((i) => i.binding === b)
    if (!entry) throw new Error(`registry assembles unimported binding ${b}`)
    return entry.tool
  })
  const names = descriptors.map((d) => d.name)
  for (const d of descriptors) {
    if (!imported.some((i) => i.tool === d.name))
      throw new Error(`tool ${d.name} has a descriptor but is not imported in the registry`)
    if (!assembledTools.includes(d.name)) throw new Error(`tool ${d.name} is imported but not assembled in the registry`)
  }
  for (const wired of assembledTools) {
    if (!names.includes(wired)) throw new Error(`registry wires ${wired}, which has no descriptor`)
  }
  if (assembledTools.length !== descriptors.length) {
    throw new Error(`registry assembles ${assembledTools.length} descriptors but ${descriptors.length} exist`)
  }

  const tools = descriptors
    .map((d) => ({
      name: d.name,
      description: d.description,
      parameters: Object.entries(d.inputSchema.properties ?? {})
        .map(([name, p]) => ({
          name,
          type: p.type ?? "any",
          required: (d.inputSchema.required ?? []).includes(name),
          description: p.description ?? "",
        }))
        .sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  // ─── installer ─────────────────────────────────────────────────────────────

  const installSh = readFileSync(path.join(SITE_ROOT, "public/install.sh"), "utf8")
  const installerVersion = installSh.match(/VERSION="\$\{VERSION:-([0-9][0-9.]*)\}"/)?.[1] ?? ""
  if (installerVersion !== "" && !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(installerVersion)) {
    throw new Error(`install.sh default VERSION is malformed: ${installerVersion}`)
  }
  const installerRepo = installSh.match(/REPO="([^"]+)"/)?.[1]
  if (!installerRepo) throw new Error("install.sh REPO missing")

  // ─── assemble ──────────────────────────────────────────────────────────────

  const version = deriveVersion()
  const tables = deriveTables()
  const land = deriveLanguages()
  const cli = deriveCliNames()

  const publicJson = readProductJson<{ packageVersion?: string }>("docs/data/public-tools.json")
  if (publicJson.packageVersion && publicJson.packageVersion !== version) {
    console.warn(
      `  warn  docs/data/public-tools.json is stamped ${publicJson.packageVersion} but the product is ${version} — ` +
        "the site reads descriptors directly, so this is informational; run the product's docs:generate to clear it",
    )
  }

  const body = `// AUTO-GENERATED by scripts/generate-truth.mts — DO NOT EDIT BY HAND.
//
// Every value is derived from the product checkout named by BB_BRAIN_ROOT:
//   version      <- package.json            (provenance; NOT rendered on any page)
//   tables       <- src/brain/schema-ddl.ts + src/intelligence/search/content-search.ts
//   languages    <- src/ast/engine.ts SUPPORTED_LANGUAGES (+ getAnalyzer fallthroughs)
//   cliCommands  <- \`bb --help\` cross-checked against src/cli/index.ts
//   tools        <- src/mcp/tools/<tool>/descriptor.ts cross-checked against src/mcp/tool-registry.ts
//   install      <- public/install.sh (this repo)
//
// Regenerate: npm run data
// Verify:     npm run data:check

export const TRUTH = {
  schemaVersion: 2,
  /** The product release these facts were read from. Provenance, not a published claim. */
  version: ${JSON.stringify(version)},
  tables: {
    /**
     * Distinct durable tables a fresh index creates. Measured against a real
     * fresh index, not inferred from source text: SQLite adds sqlite_stat1/4
     * itself and the FTS tables live in the temp schema, so neither is counted.
     */
    total: ${tables.total},
    names: ${JSON.stringify(tables.names)},
  },
  languages: {
    /** Registry ids the engine resolves. */
    classified: ${land.classified},
    /** Ids with their own tree-sitter grammar. */
    dedicatedParsers: ${land.dedicatedParsers},
    names: ${JSON.stringify(land.names)},
    /** Ids that share another id's GRAMMAR (sass/scss -> css, terraform -> hcl). */
    grammarAliases: ${JSON.stringify(land.grammarAliases)},
    /** Ids that share another id's ANALYZER without sharing its grammar (tsx -> typescript). */
    analyzerAliases: ${JSON.stringify(land.analyzerAliases)},
  },
  cliCommands: ${JSON.stringify(cli)},
  install: {
    version: ${JSON.stringify(installerVersion)},
    repo: ${JSON.stringify(installerRepo)},
  },
  tools: ${JSON.stringify(tools, null, 2).split("\n").join("\n  ")},
} as const

export type SiteTruth = typeof TRUTH
`

  emit({
    outRel: "src/data/truth.generated.ts",
    header: "",
    body,
    check: CHECK,
    sourceNote: `product ${version}`,
  })

  console.log(
    `  version=${version} tables=${tables.total} ` +
      `languages=${land.classified} (${land.dedicatedParsers} grammars, ${land.grammarAliases.length} grammar aliases, ` +
      `${land.analyzerAliases.length} analyzer aliases) tools=${tools.length} cli=${cli.length}`,
  )
}

main().catch((e) => {
  console.error(`\n  FAIL — ${(e as Error).message}\n`)
  process.exit(1)
})
