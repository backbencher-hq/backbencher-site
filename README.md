# backbencher-site

The website at [backbencher.cc](https://backbencher.cc).

This is the canonical home of the site's source. It was extracted from the
product monorepo into its own repository so that the website can be reviewed,
designed and released on its own; the `website/` directory in
[`backbencher-hq/backbencher-brain`](https://github.com/backbencher-hq/backbencher-brain)
is a legacy copy and is not where changes should land.

The product — the indexer, the MCP tools, the language server — lives in
[`backbencher-hq/backbencher-brain`](https://github.com/backbencher-hq/backbencher-brain).
Product facts (versions, tool list, language inventory, CLI help, editor
records) are generated there and committed here as data, so the site cannot
describe a product that does not exist.

Contributions are open and welcome — design, accessibility, copy, bugs, and the
site half of a product fix. See [CONTRIBUTING.md](./CONTRIBUTING.md) and
[DESIGN.md](./DESIGN.md).

## Stack

Next.js 16 (App Router, static prerender), React 19, TypeScript, Tailwind CSS 3.4.
No database, no API server and no environment secret is required.

## Local development

Requirements: Node.js **>= 20.9** and npm.

```bash
npm install
npm run dev        # http://localhost:3000
npm run typecheck  # next typegen + tsc --noEmit
npm run build      # production build; prerendering validates the generated data
npm start          # serve the production build
```

## Layout

```
src/app/                  routes (App Router); page-local CSS lives beside each page
src/components/           shared components: instrument/ (shell, copy command, rich text)
src/components/tools/     the tool reference card + prose renderer
scripts/                  the data pipeline: reads the product checkout, writes src/data
src/data/                 generated product facts + the editorial language records
src/app/instrument.css    the design system: tokens, surfaces, page primitives
src/app/globals.css       base resets, Tailwind entry and the skip link
public/                   static assets and the two installer scripts
```

## Where the facts come from

Product facts live in
[`backbencher-brain`](https://github.com/backbencher-hq/backbencher-brain) and are
**read from it by this repository's own pipeline**. Before November 2026 the
generators lived in the product repo and wrote to its `website/` directory; when
the site became its own repository that directory disappeared, every generator
died, and the committed data silently froze two releases behind the product.

Now the pipeline is here, in `scripts/`:

```bash
BB_BRAIN_ROOT=../backbencher-brain npm run data        # regenerate src/data/*.generated.ts
BB_BRAIN_ROOT=../backbencher-brain npm run data:check  # fail if the committed copy is stale
npm run verify                                        # data:check + typecheck + build
```

`BB_BRAIN_ROOT` defaults to the sibling `../backbencher-brain` checkout. The
product must be built (`npm run build`) for the CLI surface to be readable.

**Do not hand-edit a file whose header says it is generated.** Change the product
source and re-run `npm run data`.

| Site data | Read from |
|---|---|
| `src/data/truth.generated.ts` | `package.json`, the tool descriptors, `schema-ddl.ts` + `content-search.ts`, `ast/engine.ts`, `bb --help` |
| `src/data/tools.generated.ts` | `src/mcp/tools/<tool>/descriptor.ts` + `docs/tools/<tool>.md` |
| `src/data/docs.generated.ts` | the real CLI help + `parallel-indexer.ts` / `auto-refresh.ts` constants |
| `src/data/editors.generated.ts` | `ide/vscode/package.json`, `src/lsp/launch_languages.ts`, the `ide/` adapters |
| `src/data/brain-languages.ts` | the analyzer inventory (editorial display metadata is maintained here) |
| `src/data/support.generated.ts` | **authored here**; its product numbers are resolved from `TRUTH` at render time |
| `src/data/atlas/*.json` | a recorded bb session over the product index — regenerate with `npm run data:atlas` |

## Deploy

The site is a static Next.js build deployed on Vercel. A deploy is gated on
`typecheck`, `verify-data` and `build`; the production build needs no environment
variables. CI's `drift` job regenerates the data from the product on demand and
fails when the committed copy no longer matches it.

## License

[MIT](./LICENSE). Contributions are accepted under the same license. Third-party
marks and assets keep their own licenses.
