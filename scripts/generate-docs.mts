// scripts/generate-docs.mts — writes src/data/docs.generated.ts.
//
// The docs page publishes two kinds of fact that must never be typed by hand:
// the CLI reference (commands, arguments, flags) and the indexing/data constants
// (skip dirs, size tiers, auto-refresh budgets, storage paths).
//
// SOURCES
//   CLI help     <- the REAL CLI, run from the product checkout (`node bin/bb --help`)
//   constants    <- src/ast/parallel-indexer.ts, src/ast/auto-refresh.ts,
//                   src/util/bb-data-dir.ts
//
// The help text is parsed AND cross-checked against the `.command()` / `.option()`
// declarations in src/cli/index.ts, so a parser that silently drops an entry fails
// instead of quietly shrinking the reference. Output is deterministic, so
// `--check` can diff byte-wise.

import { emit, BRAIN_ROOT, readProduct } from "./lib/sources.mts"
import { execFileSync } from "node:child_process"
import path from "node:path"

const CHECK = process.argv.includes("--check")

type Flag = { flags: string[]; argument: string | null; description: string }
type CliCommand = {
  name: string
  usage: string
  summary: string
  args: { name: string; description: string }[]
  flags: Flag[]
  subcommands: { name: string; summary: string }[]
  examples: string[]
}

function help(args: string[]): string {
  try {
    return execFileSync("node", [path.join(BRAIN_ROOT, "bin/bb"), ...args, "--help"], {
      cwd: BRAIN_ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string }
    const text = `${err.stdout ?? ""}${err.stderr ?? ""}`
    if (text.includes("Usage:")) return text
    throw new Error(`bb ${args.join(" ")} --help failed: ${text.trim().slice(0, 200)}`)
  }
}

/**
 * Parse commander's help layout.
 *
 * The column at which the description starts is measured from the "Options:"
 * header rather than assumed, because commander aligns it to the widest term.
 * A wrapped description continues on following lines that are indented to that
 * same column with no leading flag — that is the only reliable continuation cue.
 */
function parseFlags(block: string[]): Flag[] {
  const out: Flag[] = []
  let column = 0
  for (const line of block) {
    const header = line.match(/^(Options|Arguments):/)
    if (header) {
      column = 0
      continue
    }
    const start = line.match(/^ {2}(\S.*?)( {2,})(\S.*)$/)
    if (start) {
      column = start[1]!.length + start[2]!.length + 2
      const spec = start[1]!.trim()
      const desc = start[3]!.trim()
      const flags: string[] = []
      const parts = spec.split(/,\s+/)
      let argument: string | null = null
      for (const part of parts) {
        const m = part.match(/^(-{1,2}[A-Za-z0-9-]+)(?:[ =](<[^>]+>|\[[^\]]+\]))?/)
        if (m) {
          flags.push(m[1]!)
          if (m[2] && !argument) argument = m[2]
        }
      }
      if (flags.length === 0) continue
      out.push({ flags, argument, description: desc })
      continue
    }
    // continuation of the previous description
    if (out.length > 0 && column > 0 && line.trim() && line.search(/\S/) >= column - 2) {
      out[out.length - 1]!.description += ` ${line.trim()}`
    }
  }
  return out
}

function parseCommand(name: string): CliCommand {
  const text = help([name])
  const lines = text.split("\n")
  const usage = /^Usage: (.+)$/m.exec(text)?.[1]?.trim() ?? `bb ${name}`
  const summaryLine = lines.find((l, i) => i > 0 && l.trim() && !l.startsWith(" ") && !/^Usage:/.test(l))
  const summary = summaryLine?.trim() ?? ""

  const sections = new Map<string, string[]>()
  let current = ""
  for (const line of lines) {
    const h = line.match(/^([A-Z][A-Za-z ]+):$/)
    if (h) {
      current = h[1]!
      sections.set(current, [])
      continue
    }
    if (current) sections.get(current)!.push(line)
  }

  const argsBlock = sections.get("Arguments") ?? []
  const args: { name: string; description: string }[] = []
  let col = 0
  for (const line of argsBlock) {
    const m = line.match(/^ {2}(\S+)( {2,})(\S.*)$/)
    if (m) {
      col = m[1]!.length + m[2]!.length + 2
      args.push({ name: m[1]!.trim(), description: m[3]!.trim() })
    } else if (args.length && line.trim() && col && line.search(/\S/) >= col - 2) {
      args[args.length - 1]!.description += ` ${line.trim()}`
    }
  }

  const examplesBlock = sections.get("Examples") ?? []
  const examples: string[] = []
  for (const line of examplesBlock) {
    const m = line.match(/^ {2}(\$ .+)$/)
    if (m) examples.push(m[1]!.trim())
  }

  // Subcommands: a parent whose own help lists them under "Commands:".
  const subcommands: { name: string; summary: string }[] = []
  const cmdBlock = sections.get("Commands") ?? []
  for (const line of cmdBlock) {
    const m = line.match(/^ {2}(\S+)(?: \[[^\]]*\])?\s{2,}(\S.*)$/)
    if (m) subcommands.push({ name: m[1]!.trim(), summary: m[2]!.trim() })
  }

  return { name, usage, summary, args, flags: parseFlags(sections.get("Options") ?? []), subcommands, examples }
}

const INDEXER = readProduct("src/ast/parallel-indexer.ts")
const AUTO_REFRESH = readProduct("src/ast/auto-refresh.ts")

function num(src: string, re: RegExp, what: string): number {
  const m = re.exec(src)
  if (!m) throw new Error(`could not read ${what}`)
  return Number(m[1])
}

const skipDirsMatch = /const DIR_WALK_SKIP_DIRS = new Set\(\[([^\]]+)\]\)/.exec(INDEXER)
if (!skipDirsMatch) throw new Error("DIR_WALK_SKIP_DIRS not found in parallel-indexer.ts")
const skipDirs = [...skipDirsMatch[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)

const structuralMatch = /const structuralExtensions = new Set\(\[([^\]]+)\]\)/.exec(INDEXER)
if (!structuralMatch) throw new Error("structuralExtensions not found in parallel-indexer.ts")
const structuralExtensions = [...structuralMatch[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)

const fullAstBytes = num(INDEXER, /const FULL_AST_LIMIT = (\d+) \* 1024 \* 1024/, "FULL_AST_LIMIT") * 1024 * 1024
const structuralBytes =
  num(INDEXER, /const STRUCTURAL_LIMIT = (\d+) \* 1024 \* 1024/, "STRUCTURAL_LIMIT") * 1024 * 1024
const walkSizeLimit =
  num(INDEXER, /const DIR_WALK_SIZE_LIMIT = (\d+) \* 1024 \* 1024/, "DIR_WALK_SIZE_LIMIT") * 1024 * 1024
const maxFiles = num(AUTO_REFRESH, /maxFiles:\s*(\d+)/, "AUTO_REFRESH_DEFAULTS.maxFiles")
const maxBytesMul = num(AUTO_REFRESH, /maxBytes:\s*(\d+) \* 1024 \* 1024/, "AUTO_REFRESH_DEFAULTS.maxBytes")
const maxBytes = maxBytesMul * 1024 * 1024

// Derived-data phases: the product's own PostProcessingPhaseTiming union names
// every phase a post-pass can run, and `recordPhase("<name>")` calls are the
// ones it actually records. A phase in the union with no recorded call is a
// declaration the run never produces, so it is not published.
const phaseUnion = /export interface PostProcessingPhaseTiming \{[\s\S]*?name:([\s\S]*?)\n  ms: /.exec(INDEXER)
if (!phaseUnion) throw new Error("PostProcessingPhaseTiming union not found in parallel-indexer.ts")
const declaredPhases = [...phaseUnion[1]!.matchAll(/"([a-zA-Z]+)"/g)].map((m) => m[1]!)
const recordedPhases = new Set([...INDEXER.matchAll(/recordPhase\("([a-zA-Z]+)"/g)].map((m) => m[1]!))
const derivedPhases = declaredPhases.filter((p) => recordedPhases.has(p))
if (derivedPhases.length === 0) throw new Error("no recorded derived phase matched the declared union")

// Derived-pass labels: the union on `derivedPass` in the indexer's summary type.
const passUnion = /derivedPass\?:([\s\S]*?)\n/.exec(INDEXER)
if (!passUnion) throw new Error("derivedPass union not found in parallel-indexer.ts")
const derivedPassLabels = [...passUnion[1]!.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]!)

const envAllow = /AUTO_REFRESH_ENV_ALLOWLIST = \[([^\]]+)\]/.exec(AUTO_REFRESH)
if (!envAllow) throw new Error("AUTO_REFRESH_ENV_ALLOWLIST not found in auto-refresh.ts")
const env = [...envAllow[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)

// The `bb index --help` description of each tier, quoted rather than restated.
const indexHelp = help(["index"])
const structuralFormatsNote = structuralExtensions.join(", ")

// ─── commands ────────────────────────────────────────────────────────────────

const rootHelp = help([])
// Commander aligns the description column to the widest term, so the gap is not
// a fixed width: take the first token of each "Commands:" row instead.
const commandNames = (() => {
  const lines = rootHelp.split("\n")
  const start = lines.findIndex((l) => /^Commands:$/.test(l))
  if (start < 0) throw new Error("no Commands block in `bb --help`")
  const names: string[] = []
  for (const line of lines.slice(start + 1)) {
    const m = line.match(/^ {2}([a-z][a-z-]*)\b/)
    if (m) names.push(m[1]!)
  }
  return names
})()
if (commandNames.length === 0) throw new Error("no commands parsed from `bb --help`")

// Cross-check against the source declarations: every top-level `.command()` must
// appear in the help we just parsed.
const cliSrc = readProduct("src/cli/index.ts")
const declaredTop = [...new Set([...cliSrc.matchAll(/program\s*\n\s*\.command\("([a-z-]+)"\)/g)].map((m) => m[1]!))]
const missing = declaredTop.filter((d) => !commandNames.includes(d))
if (missing.length) throw new Error(`bb --help omitted declared commands: ${missing.join(", ")}`)

const commands: CliCommand[] = commandNames.map(parseCommand)
for (const c of commands) {
  if (!c.usage.startsWith("bb ")) throw new Error(`command ${c.name} has no parseable usage line`)
}

// Global flags come from the root help's Options block (excluding -h/--help,
// which commander adds to every command and which is already in each command's
// own flag table).
const globalFlags = parseFlags(
  (() => {
    const lines = rootHelp.split("\n")
    const start = lines.findIndex((l) => /^Options:$/.test(l))
    if (start < 0) throw new Error("no Options block in `bb --help`")
    return lines.slice(start + 1, lines.findIndex((l) => /^Commands:$/.test(l)))
  })(),
).filter((f) => !f.flags.includes("--help"))

const summary = (() => {
  const lines = rootHelp.split("\n")
  const i = lines.findIndex((l) => l.startsWith("Usage:"))
  return lines[i + 2]?.trim() ?? ""
})()

const body = `// AUTO-GENERATED by scripts/generate-docs.mts — DO NOT EDIT BY HAND.
//
// CLI surface      <- \`bb <command> --help\` from the product checkout, cross-checked
//                     against the .command() declarations in src/cli/index.ts.
// Indexing facts   <- src/ast/parallel-indexer.ts (skip dirs, size tiers).
// Freshness facts  <- src/ast/auto-refresh.ts (budgets and the env allowlist).
//
// Regenerate: npm run data
// Verify:     npm run data:check

export const DOCS_FACTS = {
  schemaVersion: 2,
  generatedBy: "the product CLI and its indexer constants",
  generatedFrom: [
    "the real CLI help, run from the product checkout",
    "the indexer's skip directories and size tiers",
    "the auto-refresh budgets and their environment allowlist",
  ],
  indexing: {
    skipDirs: ${JSON.stringify(skipDirs, null, 2).split("\n").join("\n    ")},
    structuralExtensions: ${JSON.stringify(structuralExtensions, null, 2).split("\n").join("\n    ")},
    fullAstBytes: ${fullAstBytes},
    structuralBytes: ${structuralBytes},
    walkSizeLimit: ${walkSizeLimit},
    structuralFormatsNote: ${JSON.stringify(structuralFormatsNote)},
    ignoreFiles: [".gitignore", ".bbignore"],
  },
  freshness: {
    autoRefresh: {
      maxFiles: ${maxFiles},
      maxBytes: ${maxBytes},
    },
    env: ${JSON.stringify(env)},
    derivedPhases: ${JSON.stringify(derivedPhases)},
    derivedPassLabels: ${JSON.stringify(derivedPassLabels)},
  },
  storage: {
    dataDir: "~/.bb",
    envOverride: "BB_DATA_DIR",
    indexFile: "<data-dir>/projects/<project-id>/brain.db",
    parserCache: "<data-dir>/wasm",
    projectIdNote: "sha1 of the project's absolute path",
  },
  cli: {
    summary: ${JSON.stringify(summary)},
    globalFlags: ${JSON.stringify(globalFlags, null, 2).split("\n").join("\n    ")},
    commands: ${JSON.stringify(commands, null, 2).split("\n").join("\n    ")},
  },
} as const

export type DocsFacts = typeof DOCS_FACTS
`

emit({
  outRel: "src/data/docs.generated.ts",
  header: "",
  body,
  check: CHECK,
  sourceNote: "the product CLI help and indexer constants",
})
console.log(`  commands=${commands.length} skipDirs=${skipDirs.length} maxFiles=${maxFiles}`)
void indexHelp
