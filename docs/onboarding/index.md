# kbexplorer-cli — Onboarding Hub

> **Architecture note:** This onboarding material contains historical
> implementation details. For the current TypeScript dispatcher, runtime
> dependencies, command surface and package boundaries, use the
> [system internals guide](../system-internals.md).

**kbexplorer-cli** is a Node.js command-line tool for building a navigable
**knowledge graph**. It installs a separate visual explorer into a host repo,
installs agents and skills, and generates repository manifests. Local manifests
contain local data; live GitHub data requires a remote or augmented source.
The CLI depends on the shared Core, Engine, rich Markdown provider and Search
packages as well as other runtime dependencies.
([package.json](../../package.json), [manifest builder](../../src/lib/manifest-build.ts))

This folder contains three onboarding guides, each written for a different reader. Pick the
one that matches what you're doing — or read several if you wear multiple hats.

## Choose your guide

| Guide | Audience | What you'll learn | Time |
|-------|----------|-------------------|------|
| [Contributor Guide](./contributor-guide.md) | Engineers working on the **CLI codebase** (first PR → deep changes) | Setup, codebase patterns, testing, debugging — plus a full **Architecture & internals** part: the core design insight, decision log, failure modes, security, tech debt | ~45 min |
| [Knowledge Base Author Guide](./author-guide.md) | People **using** the tool to build a KB over a repo or content store | Content modes, authoring nodes, AI-assisted generation, themes, preview/build/publish, health checks, updates | ~30 min |
| [Platform & Template Author Guide](./platform-guide.md) | Teams **standardizing kbx across an org** | Install modes, custom templates + the template contract, the source record, fleet-wide updates, cross-repo reuse, roadmap | ~30 min |

## What this project is, in one minute

- **Type:** A CLI distributed on npm as [`@anokye-labs/kbx`](https://github.com/anokye-labs/kbexplorer-cli/blob/main/package.json#L2), run via `npx kbx <command>`.
- **Language/runtime:** TypeScript bundled as ESM for Node.js **≥ 22**. ([package.json](../../package.json))
- **Dependencies:** Core, Engine, rich Markdown provider, Search, MCP SDK and YAML. ([package.json](../../package.json))
- **Separate visual app:** the CLI installs and orchestrates the [template](https://github.com/anokye-labs/kbexplorer-template).
- **Commands:** the current dispatcher and usage live in [`src/cli.ts`](../../src/cli.ts).

## The 10,000-foot picture

See the [package boundary diagram and data flows](../system-internals.md#boundaries-and-entry-points)
for the current architecture.

## Key vocabulary (full glossaries live in each guide)

- **Host repo** — the repository you run `kbx init` in. The CLI installs into it.
- **Template / explorer app** — the Vite web app that renders the graph, installed at `.kbx/`.
- **Self-hosted mode** — running the CLI inside the template repo itself; no submodule needed.
- **Manifest** — a JSON snapshot of repository data the explorer reads; the source determines which fields are populated.
- **Catalogue** — the JSON the `kb-architect` agent produces; transformed into `content/*.md` nodes.
- **Node / cluster / connection** — the graph model: a node is a page, a cluster groups nodes, a connection is an edge.
- **Install mode** — `submodule` (default, pinned git submodule) or `vendor` (one-time copy).
- **Source record** — `.kbx.json`, the CLI-owned record of where the template came from.

## Source & citations

All citations link to the default branch (`main`) of
[`anokye-labs/kbexplorer-cli`](https://github.com/anokye-labs/kbexplorer-cli).

