// scripts/generate-tools.ts — writes src/data/tools.generated.ts.
//
// Contract facts come from the executable descriptor (the authority the MCP
// server actually serves); the documented prose — Returns, Errors, Limitations,
// Safety, Relationship to other tools, Staleness — comes from docs/tools/<tool>.md,
// which is itself generated from the same descriptor plus curated copy.
//
// WHY BOTH
//   The site used to read only docs/data/public-tools.json, a product artifact
//   that had gone two releases stale and lost whole parameters (bb_graph's
//   `file`, bb_security's `offset`). A page that claims to render "the whole
//   record" cannot be fed a stale projection. Reading the descriptor fixes the
//   contract; reading the docs file fills the prose the descriptor does not
//   carry, so neither half can silently drop out.
//
// Every tool must be present in BOTH sources. A tool with a descriptor and no
// documentation page fails here rather than rendering half a card.

import { emit, BRAIN_ROOT } from "./lib/sources.mts"
import { existsSync, readFileSync, readdirSync } from "node:fs"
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

/** Split a generated reference page into its `## Section` bodies. */
function sections(md: string): Map<string, string> {
  const out = new Map<string, string>()
  const parts = md.split(/\n## /)
  for (const part of parts.slice(1)) {
    const nl = part.indexOf("\n")
    const name = part.slice(0, nl < 0 ? undefined : nl).trim()
    const body = nl < 0 ? "" : part.slice(nl + 1)
    out.set(name, body.trim())
  }
  return out
}

/** The `- ` bullets of one section, trimmed. */
function bullets(section: string | undefined): string[] {
  if (!section) return []
  return section
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean)
}

/** The prose of one section, with the page footer cut off. */
function prose(section: string | undefined): string {
  if (!section) return ""
  return section.split(/\n\nThis page is generated/)[0]!.trim()
}

/**
 * Rewrite references to REAL files in the product repository.
 *
 * Tool prose legitimately quotes the module a measurement came from ("documented
 * in `src/brain/freshness.ts`"). That path is not a reader's business: it names
 * a file the reader does not have, in a tree they cannot open, and on this site
 * it renders as a dangling promise. The rule is mechanical rather than a
 * blocklist: a `src/...` mention that resolves to a file which EXISTS in the
 * product checkout is an internal reference and is replaced; one that does not
 * exist is an illustrative example in the prose (bb_search explains segment
 * matching with `src/util` vs `src/utilities`, and `src/util/edit_distance.rs`
 * because "dist" is inside "edit_distance") and is left alone.
 */
function scrubInternalPaths(text: string): string {
  return text.replace(/`?\bsrc\/[A-Za-z0-9._/-]+`?/g, (match) => {
    const bare = match.replace(/`/g, "").replace(/[.,;:)]+$/, "")
    if (!existsSync(path.join(BRAIN_ROOT, bare))) return match
    return "the product documentation"
  })
}


async function main(): Promise<void> {
  const toolsDir = path.join(BRAIN_ROOT, "src/mcp/tools")
  const tools = readdirSync(toolsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && readdirSync(path.join(toolsDir, e.name)).includes("descriptor.ts"))
    .map((e) => e.name)
    .sort()

  const facts = []
  for (const tool of tools) {
    const mod = (await import(path.join(toolsDir, tool, "descriptor.ts").replace(/\\/g, "/"))) as {
      descriptor?: Descriptor
    }
    const d = mod.descriptor
    if (!d) throw new Error(`tools/${tool}/descriptor.ts exports no descriptor`)

    const mdPath = path.join(BRAIN_ROOT, `docs/tools/${tool}.md`)
    let md: string
    try {
      md = readFileSync(mdPath, "utf8")
    } catch {
      throw new Error(
        `no documentation page for ${tool} (docs/tools/${tool}.md) — run the product's docs:generate before syncing`,
      )
    }
    const sec = sections(md)

    facts.push({
      name: d.name,
      category: d.documentation.category,
      summary: d.documentation.summary,
      description: d.description,
      mutability: d.mutability,
      requiresIndex: d.requiresIndex,
      modes: [...d.modes],
      plannedModes: [...(d.plannedModes ?? [])],
      parameters: Object.entries(d.inputSchema.properties ?? {})
        .map(([name, p]) => ({
          name,
          type: p.type ?? "any",
          required: (d.inputSchema.required ?? []).includes(name),
          description: p.description ?? "",
        }))
        .sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name)),
      defaults: d.documentation.defaults ?? {},
      examples: (d.documentation.examples ?? []).map((e) => e as Record<string, unknown>),
      returns: bullets(sec.get("Returns")).map(scrubInternalPaths),
      errors: bullets(sec.get("Errors")).map(scrubInternalPaths),
      limitations: bullets(sec.get("Limitations")).map(scrubInternalPaths),
      safety: scrubInternalPaths(prose(sec.get("Safety"))),
      relations: scrubInternalPaths(prose(sec.get("Relationship to other tools"))),
      staleness: scrubInternalPaths(prose(sec.get("Staleness"))),
    })
  }

  // A card that claims "the whole record" must not be empty in a section the
  // page renders. Only Limitations is allowed to be empty (a tool that declines
  // nothing should say nothing rather than invent a limitation).
  for (const f of facts) {
    for (const key of ["returns", "errors", "safety", "relations", "staleness"] as const) {
      const v = f[key]
      const empty = Array.isArray(v) ? v.length === 0 : String(v).length === 0
      if (empty) throw new Error(`${f.name}: the "${key}" section is empty — the documentation page is incomplete`)
    }
  }

  const body = `// AUTO-GENERATED by scripts/generate-tools.ts — DO NOT EDIT BY HAND.
//
// Contract fields  <- src/mcp/tools/<tool>/descriptor.ts   (what the MCP server serves)
// Documented prose <- docs/tools/<tool>.md                 (generated from the same descriptor)
//
// Regenerate: npm run data
// Verify:     npm run data:check

export const TOOL_FACTS = ${JSON.stringify(facts, null, 2)}

export type ToolFact = (typeof TOOL_FACTS)[number]
`

  emit({
    outRel: "src/data/tools.generated.ts",
    header: "",
    body,
    check: CHECK,
    sourceNote: "the product tool descriptors and their generated documentation",
  })
  console.log(`  tools=${facts.length}`)
}

main().catch((e) => {
  console.error(`\n  FAIL — ${(e as Error).message}\n`)
  process.exit(1)
})
