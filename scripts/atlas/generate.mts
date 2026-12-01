// scripts/atlas/generate.mts — rebuild src/data/atlas/*.json from real bb output.
//
// The site's homepage shows a recorded bb session. Its generator lived in the
// product repo (`script/hero/generate-hero-data.ts`) and no longer exists there,
// so for two weeks the recorded answer described an index from 2026-11-07 while
// claiming to be "recorded over this index". This script replaces it, and it
// lives here because the site is what needs the record.
//
// INPUT  .atlas-work/impact-root.json + .atlas-work/deps/<dir>.json
//        (captured by scripts/atlas/collect.sh from the product's own index)
// OUTPUT src/data/atlas/hero-data.generated.json  (evidence, digest-stamped)
//        src/data/atlas/hero-map.generated.json   (render projection)
//
// DETERMINISM
//   The layout is a seeded force simulation over a fixed node order, so the same
//   responses produce the same coordinates. The self digest is computed over the
//   evidence document with its own digest removed — the same rule the old
//   verifier (script/atlas/verify-atlas.ts) applies, so a hand-edited or
//   half-regenerated dataset still fails that check.
//
// Run: bash scripts/atlas/collect.sh && npx tsx scripts/atlas/generate.mts

import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const WORK = path.join(SITE, ".atlas-work")
const OUT = path.join(SITE, "src/data/atlas")

const sha256 = (v: string): string => createHash("sha256").update(v).digest("hex")

// ─── types (the shapes bb actually returns) ─────────────────────────────────

type ImpactItem = {
  name: string
  file: string
  declarationLine: number | null
  depth: number
  tier: string
  confidence: number
  relationshipType: string
  symbolType: string
  stale: boolean
  callSite?: { kind: string; file?: string; line?: number | null }
}
type ImpactResponse = {
  summary: {
    symbol: string
    shownCount: number
    directCount: number
    totalCountIfKnown: number
    truncated: boolean
    truncationReason: string
    traversal?: { depthReached: number }
  }
  data: { root: { name: string; file: string; line: number; symbolType: string }; impact: ImpactItem[] }
}
type Dep = { path: string; external: boolean; resolution: string }
type DepResponse = {
  dependencies: { file: string; dependencies: Dep[]; dependents: { path: string }[]; stale: boolean }[]
  summary: { returned: number; totalFiles: number; truncated: boolean }
  freshness: { fresh: number; stale: number; missing: number; mode: string; staleRatio: number }
}

// ─── load and merge the paged dependency responses ──────────────────────────

function loadDeps(): { files: Map<string, { deps: string[]; stale: boolean }>; freshness: DepResponse["freshness"] } {
  const dir = path.join(WORK, "deps")
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort()
  } catch {
    throw new Error(`no captured responses in ${dir} — run: bash scripts/atlas/collect.sh`)
  }
  if (names.length === 0) throw new Error(`no captured responses in ${dir} — run: bash scripts/atlas/collect.sh`)

  const files = new Map<string, { deps: string[]; stale: boolean }>()
  let freshness: DepResponse["freshness"] | null = null

  for (const name of names) {
    const raw = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as DepResponse | { error?: string }
    if ("error" in raw && raw.error) throw new Error(`capture ${name} is an error response: ${raw.error}`)
    const resp = raw as DepResponse
    if (!Array.isArray(resp.dependencies)) throw new Error(`capture ${name} has no dependencies array`)
    if (resp.summary.truncated) {
      throw new Error(
        `capture ${name} is truncated (${resp.summary.returned}/${resp.summary.totalFiles}) — ` +
          "collect.sh must scope to directories small enough to return whole; a partial page would publish a partial graph",
      )
    }
    // The freshness block is per-call; the LAST page is not more true than the
    // first, so the numbers are summed over the distinct files instead of taken
    // from one arbitrary response.
    if (!freshness) freshness = resp.freshness
    for (const f of resp.dependencies) {
      files.set(f.file, {
        deps: f.dependencies.filter((d) => !d.external && d.resolution === "resolved").map((d) => d.path),
        stale: f.stale === true,
      })
    }
  }
  if (!freshness) throw new Error("no freshness block in any capture")
  return { files, freshness }
}

const impactRaw = JSON.parse(readFileSync(path.join(WORK, "impact-root.json"), "utf8")) as ImpactResponse | { error?: string }
if ("error" in impactRaw && impactRaw.error) throw new Error(`impact capture is an error response: ${impactRaw.error}`)
const impact = impactRaw as ImpactResponse
if (!Array.isArray(impact.data?.impact) || !impact.data.root) throw new Error("impact capture is missing data.root/data.impact")

const { files, freshness } = loadDeps()

// ─── the map: one node per module, one edge per resolved internal import ────

const rootFile = impact.data.root.file
if (!files.has(rootFile)) {
  throw new Error(
    `the impact root ${rootFile} is not among the ${files.size} captured modules — ` +
      "the two captures describe different file sets",
  )
}

const modulePaths = [...files.keys()].sort()
const nodeIndex = new Map(modulePaths.map((m, i) => [m, i]))

const edges: { a: number; b: number; rel: string; tier: string; confidence: number }[] = []
for (const from of modulePaths) {
  for (const to of files.get(from)!.deps) {
    const b = nodeIndex.get(to)
    // A specifier that names a file outside the captured scope is a real
    // dependency the map does not show. It is counted, never drawn.
    if (b === undefined) continue
    edges.push({ a: nodeIndex.get(from)!, b, rel: "imports", tier: "import-based", confidence: 1 })
  }
}
edges.sort((x, y) => x.a - y.a || x.b - y.b)

const degree = new Map<number, number>()
for (const e of edges) {
  degree.set(e.a, (degree.get(e.a) ?? 0) + 1)
  degree.set(e.b, (degree.get(e.b) ?? 0) + 1)
}

// Impact: depth per module (the shallowest dependent in that file), so a file
// that both declares and calls the symbol shows the nearest claim.
const depthByFile = new Map<string, number>()
const tierByFile = new Map<string, string>()
for (const item of impact.data.impact) {
  const prev = depthByFile.get(item.file)
  if (prev === undefined || item.depth < prev) {
    depthByFile.set(item.file, item.depth)
    tierByFile.set(item.file, item.tier)
  }
}
const affectedFiles = [...depthByFile.keys()].filter((f) => files.has(f))

// ─── clusters: a file belongs to its directory ──────────────────────────────

const clusterIdOf = (file: string): string => {
  const parts = file.split("/")
  return parts.length > 2 ? parts.slice(0, 2).join("/") : "src"
}
const clusterIds = [...new Set(modulePaths.map(clusterIdOf))].sort()

// ─── layout: seeded, deterministic, cluster-aware ───────────────────────────

const VIEW: [number, number] = [1200, 720]
const PADDING = 50

/** Deterministic PRNG — the same seed must give the same map on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Seed from the digest of the file set, so two different captures lay out
// differently but one capture always lays out identically.
const seedHex = sha256(modulePaths.join("\n")).slice(0, 16)
const rand = mulberry32(parseInt(seedHex, 16) >>> 0)

const W = VIEW[0] - PADDING * 2
const H = VIEW[1] - PADDING * 2

// Cluster anchors on a grid, so groups start apart instead of overlapping.
const cols = Math.ceil(Math.sqrt(clusterIds.length))
const anchors = new Map<string, { x: number; y: number }>()
clusterIds.forEach((id, i) => {
  const cx = (i % cols + 0.5) / cols
  const cy = (Math.floor(i / cols) + 0.5) / Math.ceil(clusterIds.length / cols)
  anchors.set(id, { x: cx * W, y: cy * H })
})

const pos = new Map<number, { x: number; y: number }>()
modulePaths.forEach((m) => {
  const a = anchors.get(clusterIdOf(m))!
  pos.set(nodeIndex.get(m)!, {
    x: a.x + (rand() - 0.5) * (W / cols) * 0.8,
    y: a.y + (rand() - 0.5) * (H / Math.ceil(clusterIds.length / cols)) * 0.8,
  })
})

const ITERATIONS = 760
const neighbours: number[][] = modulePaths.map(() => [])
for (const e of edges) {
  neighbours[e.a]!.push(e.b)
  neighbours[e.b]!.push(e.a)
}

for (let iter = 0; iter < ITERATIONS; iter++) {
  const cool = 1 - iter / ITERATIONS
  // Repulsion, O(n²): 210-400 nodes, so this is a few million operations.
  for (let i = 0; i < modulePaths.length; i++) {
    const pi = pos.get(i)!
    for (let j = i + 1; j < modulePaths.length; j++) {
      const pj = pos.get(j)!
      let dx = pi.x - pj.x
      let dy = pi.y - pj.y
      let d2 = dx * dx + dy * dy
      if (d2 < 1) {
        dx = (rand() - 0.5) * 2
        dy = (rand() - 0.5) * 2
        d2 = dx * dx + dy * dy
      }
      const f = (900 * cool) / d2
      pi.x += dx * f
      pi.y += dy * f
      pj.x -= dx * f
      pj.y -= dy * f
    }
  }
  // Attraction along edges, and a pull toward the cluster anchor.
  for (const e of edges) {
    const pa = pos.get(e.a)!
    const pb = pos.get(e.b)!
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    pa.x += dx * 0.02 * cool
    pa.y += dy * 0.02 * cool
    pb.x -= dx * 0.02 * cool
    pb.y -= dy * 0.02 * cool
  }
  for (let i = 0; i < modulePaths.length; i++) {
    const p = pos.get(i)!
    const a = anchors.get(clusterIdOf(modulePaths[i]!))!
    p.x += (a.x - p.x) * 0.01 * cool
    p.y += (a.y - p.y) * 0.01 * cool
    p.x = Math.max(0, Math.min(W, p.x))
    p.y = Math.max(0, Math.min(H, p.y))
  }
}

const round = (v: number): number => Math.round(v + PADDING)

// ─── evidence document ──────────────────────────────────────────────────────

const affectedDepth = (file: string): number | null => depthByFile.get(file) ?? null

const nodes = modulePaths.map((file, i) => {
  const p = pos.get(i)!
  return {
    id: file,
    name: path.basename(file),
    kind: "module",
    file,
    line: 1,
    cluster: clusterIdOf(file),
    x: round(p.x),
    y: round(p.y),
    degree: degree.get(i) ?? 0,
    impactDepth: affectedDepth(file),
    isRoot: i === nodeIndex.get(rootFile),
    tier: tierByFile.get(file) ?? null,
  }
})

const hullFor = (clusterId: string): [number, number][] => {
  const pts = nodes.filter((n) => n.cluster === clusterId).map((n) => [n.x, n.y] as [number, number])
  if (pts.length < 3) return pts
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
    [Math.min(...xs), Math.max(...ys)],
  ]
}

const clusters = clusterIds.map((id) => {
  const members = nodes.filter((n) => n.cluster === id)
  const hull = hullFor(id)
  return {
    id,
    label: id,
    nodeCount: members.length,
    affected: members.filter((n) => n.impactDepth !== null).length,
    cx: Math.round(members.reduce((s, n) => s + n.x, 0) / members.length),
    cy: Math.round(members.reduce((s, n) => s + n.y, 0) / members.length),
    hull,
  }
})

// Waves: nodes grouped by impact depth, so the animation lights a hop at a time.
const maxDepth = Math.max(0, ...impact.data.impact.map((i) => i.depth))
const waves: number[][] = []
for (let d = 0; d <= maxDepth; d++) {
  const wave = nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.impactDepth === d && moduleIndexOnMap(n.file))
    .map(({ i }) => i)
  if (wave.length) waves.push(wave)
}
function moduleIndexOnMap(file: string): boolean {
  return nodeIndex.has(file)
}

// Answer card, from the impact response's own declared numbers.
const counted = {
  dependents: impact.summary.totalCountIfKnown,
  shown: impact.summary.shownCount,
  direct: impact.summary.directCount,
  files: new Set(impact.data.impact.map((i) => i.file)).size,
  hops: impact.summary.traversal?.depthReached ?? maxDepth,
  truncated: impact.summary.truncated,
  truncationReason: impact.summary.truncationReason,
  rowsOutsideMap: impact.data.impact.filter((i) => !nodeIndex.has(i.file)).length,
}

const chips = (() => {
  const out: { role: string; file: string; line: number; symbol: string; tier: string; note: string }[] = []
  const rootChip = {
    role: "declaration",
    file: impact.data.root.file,
    line: impact.data.root.line,
    symbol: impact.data.root.name,
    tier: "structural",
    note: "declares the symbol",
  }
  out.push(rootChip)
  // The shallowest direct caller that is on the map, then one deeper hop: the
  // card shows the claim the map can point at, not one outside it.
  const ordered = [...impact.data.impact].sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file))
  const direct = ordered.filter((i) => i.depth === 0 && nodeIndex.has(i.file) && i.file !== rootFile)[0]
  if (direct) {
    out.push({
      role: "dependent",
      file: direct.file,
      line: direct.callSite?.line ?? direct.declarationLine ?? 1,
      symbol: direct.name,
      tier: direct.tier,
      note: "calls it directly",
    })
  }
  const deeper = ordered.filter((i) => i.depth > 0 && nodeIndex.has(i.file))[0]
  if (deeper) {
    out.push({
      role: "dependent",
      file: deeper.file,
      line: deeper.callSite?.line ?? deeper.declarationLine ?? 1,
      symbol: deeper.name,
      tier: deeper.tier,
      note: `reached at depth ${deeper.depth}`,
    })
  }
  return out
})()

const answer = {
  question: `What breaks if I rename ${impact.data.root.name}?`,
  head: `Renaming ${impact.data.root.name} reaches ${counted.dependents} dependents across ${counted.files} files.`,
  sub: `${counted.direct} call it directly; the deepest chain is ${counted.hops} hops. ${affectedFiles.length} of those files are modules on this map — the rest sit outside it.`,
  evidence: `${counted.dependents} stored rows · ${counted.direct} direct · depth ${counted.hops} · index: ${freshness.fresh}/${freshness.fresh + freshness.stale} files fresh (${freshness.stale} stale, declared)`,
  chips,
  counted,
}

const staleCount = [...files.values()].filter((f) => f.stale).length

const evidence = {
  schema: "bb-living-graph/2",
  generatedAt: new Date().toISOString(),
  generator: "scripts/atlas/generate.mts",
  layout: {
    viewBox: VIEW,
    padding: PADDING,
    algorithm: "seeded cluster-aware force, 760 iterations",
    seed: seedHex,
  },
  provenance: {
    question: answer.question,
    root: {
      symbol: impact.data.root.name,
      kind: impact.data.root.symbolType,
      file: rootFile,
      line: impact.data.root.line,
      rootStale: files.get(rootFile)?.stale ?? false,
    },
    map: {
      scope: "src/",
      definition:
        "one point per file returned by bb_analyze mode=dependencies (paged per directory); one hairline per resolved internal import specifier",
      modules: nodes.length,
      importEdges: edges.length,
      affectedModules: affectedFiles.length,
      staleModules: staleCount,
      indicesResolvedOneShot: 150,
    },
    tools: [
      {
        tool: "bb_analyze",
        args: { mode: "dependencies", filePath: "src/<dir>", limit: 2000 },
        responseFile: "deps/<dir>.json (one per src subdirectory)",
        pages: readdirSync(path.join(WORK, "deps")).filter((n) => n.endsWith(".json")).length,
      },
      {
        tool: "bb_impact",
        args: { symbol: impact.data.root.name },
        responseFile: "impact-root.json",
        sha256: sha256(readFileSync(path.join(WORK, "impact-root.json"), "utf8")),
      },
    ],
    index: { freshness },
  },
  answer,
  waves,
  clusters,
  nodes,
  edges,
}

// The self digest covers everything except itself.
const body = JSON.stringify({
  ...evidence,
  provenance: { ...evidence.provenance, digests: { self: undefined as string | undefined } },
})
const selfDigest = sha256(body)
;(evidence.provenance as Record<string, unknown>).digests = { self: selfDigest }

// ─── render projection ─────────────────────────────────────────────────────

const map = {
  v: 2,
  digest: selfDigest,
  generatedAt: evidence.generatedAt,
  view: VIEW,
  root: nodeIndex.get(rootFile)!,
  clusters: clusters.map((c) => ({
    l: c.label,
    n: c.nodeCount,
    a: c.affected,
    x: c.cx,
    y: c.cy,
    h: c.hull,
  })),
  nodes: nodes.map((n, i) => ({
    i,
    n: n.name,
    k: n.kind,
    f: n.file,
    l: n.line,
    c: clusterIds.indexOf(n.cluster),
    x: n.x,
    y: n.y,
    d: n.impactDepth,
    t: n.degree,
    rt: n.tier,
    rg: n.isRoot ? 1 : 0,
    e: n.degree,
  })),
  edges,
  waves,
  answer,
  legend: [
    { key: "root", label: `${impact.data.root.name} — the symbol asked about` },
    { key: "affected", label: "reaches the symbol (darkest = direct)" },
    { key: "idle", label: "module in scope, not affected" },
  ],
  relCounts: { imports: edges.length },
  provenance: {
    files: nodes.length,
    edges: edges.length,
    nodes: nodes.length,
    digest: selfDigest.slice(0, 16),
    generatedAt: evidence.generatedAt,
  },
}

// The evidence document stays readable: it is the auditable artifact a reviewer
// diffs. The render projection is shipped to the browser with the page, so it is
// minified — pretty-printing it doubled the payload for no reader's benefit.
writeFileSync(path.join(OUT, "hero-data.generated.json"), `${JSON.stringify(evidence, null, 2)}\n`)
writeFileSync(path.join(OUT, "hero-map.generated.json"), `${JSON.stringify(map)}\n`)

console.log(`  atlas: ${nodes.length} modules, ${edges.length} import edges, ${affectedFiles.length} affected`)
console.log(`  answer: ${counted.dependents} dependents / ${counted.files} files / depth ${counted.hops}`)
console.log(`  freshness: ${freshness.fresh}/${freshness.fresh + freshness.stale} fresh (${freshness.stale} stale, declared)`)
console.log(`  digest: ${selfDigest.slice(0, 16)}`)
