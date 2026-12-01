// scripts/generate-editors.mts — writes src/data/editors.generated.ts.
//
// SOURCES
//   extension identity   ide/vscode/package.json            (name, displayName, description, version)
//   launch languages     src/lsp/launch_languages.ts        (the owner-approved launch set)
//   registry langs       src/ast/engine.ts                  (to compute what is OUTSIDE the editor)
//   alias ids            src/ast/engine.ts + getAnalyzer    (grammar vs analyzer aliases)
//   settings rows        ide/vscode/package.json contributes.configuration.properties
//   integrations         ide/{vscode,zed,helix,lsp4ij}      (which editors ship an adapter)
//
// The site renders this as "the shipped surface", so every field must come from
// a file that ships. Hand-written prose is limited to the two fixed exclusion
// claims, which are statements about what bb_lsp deliberately does NOT do — and
// those are checked against the extension's own description.

import { emit, BRAIN_ROOT, readProduct } from "./lib/sources.mts"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"

const CHECK = process.argv.includes("--check")

type VsCodePkg = {
  name: string
  displayName: string
  description: string
  version: string
  contributes?: {
    configuration?: {
      properties?: Record<string, { type?: string; default?: unknown; description?: string; markdownDescription?: string }>
    }
  }
}

const pkg = JSON.parse(readFileSync(path.join(BRAIN_ROOT, "ide/vscode/package.json"), "utf8")) as VsCodePkg
if (!pkg.name || !pkg.version) throw new Error("ide/vscode/package.json is missing name or version")

// Launch set: parsed from the single owner of the list.
const launchSrc = readFileSync(path.join(BRAIN_ROOT, "src/lsp/launch_languages.ts"), "utf8")
const launchMatch = launchSrc.match(/export const LAUNCH_LANGUAGES = \[([\s\S]*?)\]/)
if (!launchMatch) throw new Error("LAUNCH_LANGUAGES not found in src/lsp/launch_languages.ts")
const launchLanguages = [...launchMatch[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
if (launchLanguages.length === 0) throw new Error("LAUNCH_LANGUAGES parsed to zero entries")

// Registry ids, to state what the editor does not cover.
const engineSrc = readProduct("src/ast/engine.ts")
const engineStart = engineSrc.indexOf("const SUPPORTED_LANGUAGES = {")
const engineBlock = engineSrc.slice(engineStart, engineSrc.indexOf("\n  }", engineStart))
const registry = new Map<string, string>()
for (const line of engineBlock.split("\n")) {
  const m = line.match(/^\s{4}(?:"([a-z-]+)"|([a-z-]+)):\s*"(.+)",\s*$/)
  if (m) registry.set(m[1] ?? m[2]!, m[3]!)
}
const launchSet = new Set(launchLanguages)
const outsideEditor = [...registry.keys()]
  .filter((id) => !launchSet.has(id))
  .sort((a, b) => a.localeCompare(b))

const notInRegistry = launchLanguages.filter((id) => !registry.has(id))
if (notInRegistry.length) {
  throw new Error(`LAUNCH_LANGUAGES names ids the engine does not resolve: ${notInRegistry.join(", ")}`)
}

// Same alias split the truth generator uses, so the page cannot call an id an
// "alias" in one place and an "analyzer route" in another.
const grammarAliases: string[] = []
const analyzerAliases: string[] = []
const byGrammar = new Map<string, string[]>()
for (const [id, g] of registry) {
  if (!byGrammar.has(g)) byGrammar.set(g, [])
  byGrammar.get(g)!.push(id)
}
for (const [, ids] of byGrammar) {
  if (ids.length > 1) grammarAliases.push(...ids.slice(1))
}
const getAnalyzerStart = engineSrc.indexOf("function getAnalyzer(")
if (getAnalyzerStart >= 0) {
  const body = engineSrc.slice(getAnalyzerStart, engineSrc.indexOf("\n  }", getAnalyzerStart))
  let run: string[] = []
  for (const line of body.split("\n")) {
    const c = line.match(/^\s+case "([a-z-]+)":/)
    if (c) {
      run.push(c[1]!)
      continue
    }
    if (/^\s+return\s/.test(line)) {
      if (run.length > 1) analyzerAliases.push(...run.slice(1).filter((id) => !grammarAliases.includes(id)))
      run = []
      continue
    }
    if (run.length && line.trim() && !/^\s*\/\//.test(line)) run = []
  }
}

// Settings rows, from the extension's own declared configuration.
const props = pkg.contributes?.configuration?.properties ?? {}
const settingsDocRows = Object.entries(props)
  .map(([key, p]) => ({
    key,
    default: p.default === undefined || p.default === "" ? "empty" : String(p.default),
    meaning: (p.markdownDescription ?? p.description ?? "").replace(/\s+/g, " ").trim(),
  }))
  .sort((a, b) => a.key.localeCompare(b.key))
if (settingsDocRows.length === 0) throw new Error("the VS Code extension declares no configuration properties")

// Integrations: an adapter directory is the proof that an editor ships one.
const INTEGRATION_META: Record<string, { name: string; kind: string; dir: string }> = {
  vscode: { name: "VS Code and forks", kind: "bundled extension", dir: "ide/vscode" },
  zed: { name: "Zed", kind: "dev extension", dir: "ide/zed/bb-lsp" },
  helix: { name: "Helix", kind: "languages.toml entry", dir: "ide/helix" },
  jetbrains: { name: "JetBrains", kind: "LSP4IJ template", dir: "ide/lsp4ij/bb-lsp" },
}
const ideDir = path.join(BRAIN_ROOT, "ide")
const presentDirs = existsSync(ideDir) ? readdirSync(ideDir, { withFileTypes: true }).map((e) => e.name) : []
const integrations = Object.entries(INTEGRATION_META)
  .filter(([, meta]) => existsSync(path.join(BRAIN_ROOT, meta.dir)))
  .map(([id, meta]) => ({
    id,
    name: meta.name,
    kind: meta.kind,
    // The extension answers every launch language; a template that only wires
    // the server entry inherits the same set.
    languages: launchLanguages,
  }))
if (integrations.length === 0) throw new Error(`no editor adapters found under ${ideDir} (saw: ${presentDirs.join(", ")})`)

// The exclusions are claims about what bb_lsp deliberately does NOT do. Their
// source of record is the product README's complement stance ("no completion,
// no diagnostics, no rename"), not the marketplace description. Verified here
// so a change to that stance fails the sync instead of leaving the site making
// a promise the product no longer keeps.
const COMPLEMENT_STANCE = "no completion, no diagnostics, no rename" // README wraps this line; compare on a whitespace-normalised copy
const readme = readProduct("README.md")
if (!readme.replace(/\s+/g, " ").includes(COMPLEMENT_STANCE)) {
  throw new Error(
    `README.md no longer states the complement stance "${COMPLEMENT_STANCE}" — the exclusion copy is unverified`,
  )
}
const exclusions = COMPLEMENT_STANCE.split(/,\s*/)

const body = `// AUTO-GENERATED by scripts/generate-editors.mts — DO NOT EDIT BY HAND.
//
// extension   <- ide/vscode/package.json
// launch set  <- src/lsp/launch_languages.ts (owner-approved wave record)
// outside/alias <- src/ast/engine.ts (registry ids and their grammars)
// settings    <- the extension's declared contributes.configuration
// integrations<- the adapter directories that actually exist under ide/
//
// Regenerate: npm run data
// Verify:     npm run data:check

export const EDITOR_FACTS = {
  schemaVersion: 2,
  generatedBy: "the product repository (ide/ and the LSP launch record)",
  extension: {
    name: ${JSON.stringify(pkg.name)},
    displayName: ${JSON.stringify(pkg.displayName)},
    description: ${JSON.stringify(pkg.description)},
    version: ${JSON.stringify(pkg.version)},
    minServerVersion: ${JSON.stringify(String(props["bbLsp.minServerVersion"]?.default ?? "0.1.0"))},
  },
  launchLanguages: ${JSON.stringify(launchLanguages, null, 2).split("\n").join("\n  ")},
  launchLanguagesSource: "src/lsp/launch_languages.ts",
  /** Ids with their own grammar but no bb_lsp features. */
  outsideEditor: ${JSON.stringify(outsideEditor)},
  /** Ids sharing another id's grammar (sass/scss -> css, terraform -> hcl). */
  grammarAliases: ${JSON.stringify(grammarAliases.sort())},
  /** Ids sharing another id's analyzer without sharing its grammar (tsx). */
  analyzerAliases: ${JSON.stringify(analyzerAliases.sort())},
  exclusions: ${JSON.stringify(exclusions)},
  settingsDocRows: ${JSON.stringify(settingsDocRows, null, 2).split("\n").join("\n  ")},
  integrations: ${JSON.stringify(integrations, null, 2).split("\n").join("\n  ")},
} as const

export type EditorFacts = typeof EDITOR_FACTS
`

emit({
  outRel: "src/data/editors.generated.ts",
  header: "",
  body,
  check: CHECK,
  sourceNote: "the product editor adapters and LSP launch record",
})
console.log(
  `  extension=${pkg.name}@${pkg.version} launch=${launchLanguages.length} outside=${outsideEditor.length} ` +
    `integrations=${integrations.map((i) => i.id).join(",")} settings=${settingsDocRows.length}`,
)
