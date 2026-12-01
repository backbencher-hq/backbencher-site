# Changelog

## Unreleased — data pipeline, truth fixes, installer safety

The site's generated data had frozen two product releases behind npm (0.1.4
while the product shipped 0.2.4), and nothing in this repository could
regenerate it: every generator lived in the product repo and wrote to a
`website/` directory that no longer exists. This release moves the pipeline here
and repairs every claim it had drifted from.

**Data pipeline (new)**

- `scripts/` regenerates all four generated data files by reading a product
  checkout (`BB_BRAIN_ROOT`, default `../backbencher-brain`), with
  `npm run data` and a `--check` mode. Derived facts now come from the tool
  descriptors, the real `bb --help`, `schema-ddl.ts`, `ast/engine.ts` and the
  shipped editor adapters.
- `npm run verify-data` audits cross-file agreement and fails on any hand-typed
  table/tool/language count in `src/app` or `src/components`.
- CI runs `verify-data` on every push, plus a `drift` job that regenerates from
  the product and fails when the committed data is stale.

**Correctness**

- Table count: counted from distinct `CREATE TABLE` names and verified against a
  freshly-created index, which holds exactly **16** `brain_*` tables. The count
  is no longer "16 + 2 FTS": the FTS tables are created in the *temp* schema on
  first content search and never live in the index database, so publishing them
  as index tables was wrong. SQLite's own `sqlite_stat1`/`sqlite_stat4` are not
  schema this product defines and are excluded too.
- Language aliases: TSX was described as a grammar alias of TypeScript. It has
  its own grammar and shares only the analyzer class; grammar aliases
  (`sass`/`scss` → `css`, `terraform` → `hcl`) are now a separate, derived list.
- `/editors` labelled the 52 launch ids "52 registry ids"; they are launch ids
  across 48 analyzers, and the registry holds 53.
- `bb_graph` gained the `file` parameter and `bb_security` the `offset`
  parameter on the reference page; `bb_search`/`bb_analyze` descriptions
  re-synced.
- `bb setup reset` and `bb setup show` now appear in the CLI reference.
- The FAQ no longer contradicts the homepage: its product numbers resolve from
  generated truth at render time, so the two surfaces cannot disagree.
- `softwareVersion` removed from the homepage JSON-LD. The site does not publish
  a pinned CLI version, and the one it did publish (0.1.4) was a stale snapshot.
- Tool prose no longer cites internal product file paths.

**Installers**

- Writing `~/.config/opencode/opencode.json` is now opt-in
  (`BB_WRITE_OPENCODE_CONFIG=1`), never creates a file behind the user's back,
  and only ever adds a grant — it no longer deletes keys from another
  application's config.
- The 404 `$schema` URL is gone.
- The release-binary fallback now checks whether the tag publishes an asset and
  fails naming npm as the supported path, instead of dying at a 404.

**Site plumbing**

- Retired routes (`/faq`, `/contact`, `/demos`, `/troubleshooting`) now issue a
  308 instead of a 307, matching the "permanently" wording.
- Every title fits 60 characters and every description 160; the duplicated
  `/languages` metadata (layout + page) is gone.
- The homepage recording was regenerated from a live index (2026-12-01) instead
  of being dated: `scripts/atlas/` now captures the real `bb_analyze`/`bb_impact`
  responses and composes the digest-stamped datasets, and its freshness badge is
  read from the recorded answer rather than typed.
- `DESIGN.md` names the measured contrast pairs it previously pointed at
  `CONTRIBUTING.md` for; two stale "45 URLs" comments corrected.

## Unreleased

- Repository prepared to be public and open to contributions: MIT license,
  contributing guide, code of conduct, security policy, issue templates.
- Generated-data sync rule documented; product facts referenced to their sources.

## Unreleased — instrument redesign

- The site now ships one design system on a dark product surface (Archivo,
  Hanken Grotesk, JetBrains Mono, Fraunces italic for the motto) with the
  homepage built around a recorded bb session.
- All surfaces converted: home, install, languages and the 50 language records,
  tools, docs, editors, support, privacy, terms and the 404 page.
- Generated data is a public projection: internal evidence paths, milestone
  records and publishing internals are not part of the public site.

## 2026-11-09 — initial public repository

- Extracted from the product monorepo into its own repository.
- Next.js 16 site: product pages, docs, tools reference, language coverage,
  editor/LSP pages, FAQ, legal pages.
