import { TRUTH } from "@/data/truth.generated"
import { PARSERS } from "@/data/brain-languages"

// Structured data for search engines. All registry-owned fields derive from
// TRUTH — never hand-typed. Rendered as a <script type="application/ld+json">
// in the homepage DOM.
//
// DELIBERATELY NO `softwareVersion`
// ---------------------------------
// In November this block carried `softwareVersion: TRUTH.version`. That value is
// a snapshot of whichever product release the data was generated against, and it
// is exactly how the live homepage came to advertise 0.1.4 while npm shipped
// 0.2.4: the site stopped showing a version on purpose (the install path is
// @latest), then one commit re-published one through structured data, and the
// snapshot it read could not be regenerated. A version that only search engines
// can see, and that no page can keep current, is a claim the site cannot stand
// behind — so it is not made. Consumers that need the current release should read
// the npm registry or the GitHub releases page, which are the actual authorities.
export function JsonLd() {
  const data = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Backbencher Brain",
    alternateName: ["Backbencher", "bb", "bb cli", "bb mcp", "backbencher-brain"],
    applicationCategory: "DeveloperApplication",
    operatingSystem: "macOS, Linux, Windows",
    description: `Backbencher Brain (bb): local-first code intelligence — AST indexing into ${TRUTH.tables.total} SQLite tables across ${PARSERS.length} languages (${TRUTH.languages.classified} registry ids), code search, symbol extraction, call-graph analysis, and ${TRUTH.tools.length} MCP agent tools.`,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    author: { "@type": "Person", name: "Muhammad Ishaq Khan", alternateName: "ishaq2321", url: "https://ishaq2321.github.io", sameAs: ["https://ishaq2321.github.io", "https://www.linkedin.com/in/2321ishaq", "https://github.com/ishaq2321"] },
    // One short line per tool: the registry name + the first sentence of the
    // registry description. The full description (≈29k words across 16 tools)
    // used to be embedded here, which bloated the homepage HTML and pushed
    // internal declared-bounds prose into structured data. Derived, not typed.
    featureList: TRUTH.tools.map((t) => {
      const firstSentence = t.description.split(/(?<=[.!?])\s/)[0] ?? t.description
      const clipped = firstSentence.length > 140 ? `${firstSentence.slice(0, 137).trimEnd()}…` : firstSentence
      return `${t.name}: ${clipped}`
    }),
  }
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  )
}
