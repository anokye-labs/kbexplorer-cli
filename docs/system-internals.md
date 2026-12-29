# System internals

This guide describes the CLI checkout at revision
[`31d85f5`](https://github.com/anokye-labs/kbexplorer-cli/tree/31d85f5c53b513d74c2f4ab236f6e1d920105617).
It is a map of the integration actually implemented here, not a specification of
every API in the separate packages or of the visual explorer. Source links point
to the implementation; names exported by a source module are not necessarily
public npm entry points.

## Boundaries and entry points

```mermaid
flowchart LR
  user[User] --> bin[bin/kbx.js]
  bin --> cli[src/cli.ts dispatcher]
  cli --> commands[src/commands]
  commands --> lib[src/lib]
  commands --> engine[kbexplorer-engine]
  lib --> engine
  lib --> core[kbexplorer-core]
  lib --> markdown[provider-rich-markdown]
  commands --> search[kbexplorer-search]
  commands --> template[Installed template and Vite]
  extension[Copilot extension] --> actions[Affordance registry]
  mcp[MCP server] --> actions
  actions --> lib
  extension --> canvas[Template canvas]
```
<!-- Sources: bin/kbx.js:1, src/cli.ts:1, src/lib/engine-graph-builder.ts:1, src/affordances/index.ts:1, src/extension/canvas/state.ts:1 -->

The npm package is `@anokye-labs/kbx`, an ESM CLI requiring Node 22 or newer.
Its `kbx` executable imports the bundled `dist/cli.js`; `npm run build` bundles
`src/cli.ts` with tsup. The package has runtime dependencies, including YAML,
the MCP SDK, and the four packages below. The package manifest declares a
binary, not a library `exports` map: the source-level helpers described here
are integration seams, not a promise of a supported CLI-package import API.
([package.json](../package.json), [bin/kbx.js](../bin/kbx.js))

| Boundary | Responsibility in this checkout | Verified symbols used here |
| --- | --- | --- |
| Core | Shared graph, identity, provider, provenance, access and storage contracts; canonical identity/relation helpers. | `KBGraph`, `KBNode`, `KBEdge`, `GraphProvider`, `ProviderContext`, `ProviderResult`, `GraphStore`, `PROVIDER_API_VERSION`, `checkProviderCompatibility`, `buildId`, `mapRelation`. ([composite-ingest.ts](../src/lib/composite-ingest.ts#L34), [jsonld.ts](../src/lib/jsonld.ts#L37)) |
| Engine | Load graphs from sources, build repository manifests, and perform authored-graph operations. | `loadKnowledgeBase`, `DEFAULT_CONFIG`, `buildManifest`, `validateGraph`, `assessGraph`, `deriveNeeds`, `compareContent`, `enrichFromManifest`, `getNode`, `neighbors`, `related`, `subgraph`; source subpath exports `FileSystemSource`, `GitHubApiSource`, `ManifestSource` and `RepoManifest`. ([engine-graph-builder.ts](../src/lib/engine-graph-builder.ts#L4), [manifest-build.ts](../src/lib/manifest-build.ts#L29), [graph.ts](../src/commands/graph.ts#L28), [explore.ts](../src/commands/explore.ts#L140)) |
| Rich Markdown provider | Provider factory and frontmatter/ingestion utilities, distributed separately. | Default factory, `apiVersion`, `capabilities`; `/lib` supplies `parseRichFrontmatter` and `ingestRichMarkdown`. The dependency integration test checks the factory and a typed link. ([markdown.ts](../src/lib/markdown.ts#L40), [provider test](../tests/providers/rich-markdown-dep.test.js)) |
| Search | Search-unit extraction, embedding-provider lookup, artifacts, drift checking and querying. | `extractSearchUnits`, `computeContentHash`, `readArtifacts`, `writeArtifacts`, `checkDrift`, `generateEmbeddings`, `getProvider`, `createSearchEngine`. ([search-index.ts](../src/commands/search-index.ts#L190), [search.ts](../src/commands/search.ts#L80)) |
| CLI and adapters | Arguments, filesystem and process orchestration, human/JSON output; protocol-neutral actions bound to extension tools and MCP. | `listAffordances`, `describeAffordances`, `executeAffordance`, `createAffordanceContext`. ([cli.ts](../src/cli.ts#L28), [affordances/index.ts](../src/affordances/index.ts#L98), [MCP adapter](mcp-adapter.md)) |

`RepoSource` and a `GraphProvider` are different seams: a source supplies
repository data to the engine; a graph provider resolves graph fragments.
Search embedding providers are a third, separate provider family.
([manifest-build.ts](../src/lib/manifest-build.ts#L1),
[composite-ingest.ts](../src/lib/composite-ingest.ts#L276),
[search.ts](../src/commands/search.ts#L91))

## Dispatch, arguments, and exits

`src/cli.ts` maps the first argument to an imported default command handler
and passes the remaining string array to it. No command or top-level `--help`
prints usage and exits 0; `--version` reads the package version; an unknown
command exits 1. Parsing and failure handling belong to each command, so
do not assume all commands support the same options or that `--help` is
uniformly implemented. ([src/cli.ts](../src/cli.ts#L151),
[argument parsers](../src/lib/args.ts))

| Commands | Inputs and role |
| --- | --- |
| `init`, `update`, `doctor`, `plugin` | Install/update the template and bundled integration assets, check environment readiness, or install/share/resolve a plugin. `init` supports interactive and `--yes` setup; `doctor` accepts `--runtime`, `--offline`, `--json`. ([init](../src/commands/init.ts), [update](../src/commands/update.ts), [doctor](../src/commands/doctor.ts), [plugin](../src/commands/plugin.ts)) |
| `generate`, `derive`, `scaffold` | `generate` drives catalogue generation and transform; `derive <source...>` emits JSON-LD from prose/docx, with `--check`/`--dry-run`; `scaffold <slug> --cluster <id>` writes a page. Scaffold exits 2 for invalid/missing required input and 1 for an existing file without `--force`. ([generate](../src/commands/generate.ts), [derive](../src/commands/derive.ts), [scaffold](../src/commands/scaffold.ts#L34)) |
| `audit`, `validate`, `links`, `affected` | `audit` checks authored content; `validate` checks descriptor content models; `links` reports graph health; `affected <git-ref>` uses citations, or `--graph` compares a composite graph against a baseline. `audit` exits 1 on errors, not warnings. ([audit](../src/commands/audit.ts#L74), [validate](../src/commands/validate.ts), [links](../src/commands/links.ts), [affected](../src/commands/affected.ts#L165)) |
| `graph validate`, `assess`, `derive`, `compare`, `enrich` | Engine-authored-graph operations; `--content` and `--json` are common. `derive`/`compare`/`enrich` use a catalogue; `compare` accepts `--baseline`, `enrich` accepts `--manifest`, `--repo`, `--out`. Validation exits 1 for errors; assessment is informational unless `--gate` fails. These are distinct from top-level `validate` and `derive`. ([graph.ts](../src/commands/graph.ts#L55), [graph tests](../tests/commands/graph.test.js)) |
| `connect`, `sync` | `connect` computes cross-source artifacts; `sync` combines source drift and connection parity. Their `--check` modes do not write and return nonzero for drift. `sync` accepts `--graph`, `--since`, `--against`, `--json`. ([connect](../src/commands/connect.ts#L43), [sync](../src/commands/sync.ts#L63)) |
| `manifest`, `dev`, `build` | Generate a snapshot, serve or build the template; manifest supports `--check`, `--repo`, `--augment`, `--branch`; dev forwards Vite arguments and supports `--no-watch`; build accepts `--base`. ([manifest](../src/commands/manifest.ts#L32), [dev](../src/commands/dev.ts#L74), [build](../src/commands/build.ts#L39)) |
| `search-index`, `search`, `explore`, `mcp` | Build/check search artifacts, query them, explore a graph in the terminal, or serve affordances over MCP. See the flows below and each command's help. ([search-index](../src/commands/search-index.ts#L128), [search](../src/commands/search.ts#L21), [explore](../src/commands/explore.ts#L47), [mcp](../src/commands/mcp.ts)) |

Commands normally return successfully without explicitly setting an exit code;
several set 1 for validation, input, missing-artifact or drift failures. Spawned
Vite exit codes are propagated by `dev`/`build` (a null code is mapped to 0).
Consult the handler and tests for a particular contract rather than treating a
successful report as a universal quality gate.
([dev.ts](../src/commands/dev.ts#L148), [build.ts](../src/commands/build.ts#L80))

## Graph construction and identity

For the shared CLI graph path, `buildEngineGraph(cwd, options)` resolves content
from an explicit override, `VITE_KB_PATH`, `.env.kbx`, then `content`. It reads
content `config.yaml`/`config.yml` before root `config.yaml`; a partial config
gets an empty `clusters` default, while a missing config uses
`DEFAULT_CONFIG`. It creates a `FileSystemSource` with `includeFileTree: false`
and calls `loadKnowledgeBase`. If the content directory is absent, it scans
the source root as content. The returned graph is not silently rewritten by
this builder. ([kb-env.ts](../src/lib/kb-env.ts#L40),
[engine-graph-builder.ts](../src/lib/engine-graph-builder.ts#L38))

`loadGraph` is a *separate CLI projection*: it maps nodes by ID, normalizes
title, cluster, body and source-relative path, then makes an undirected
adjacency from known connection targets and parent references. `neighbors`
and `shortestPath` operate on that adjacency; they are not aliases for the
engine's own graph navigation. Its `roots` array is recorded, but the first
root is the source root used to build the graph.
([engine-graph.ts](../src/lib/engine-graph.ts#L58))

For derived JSON-LD, `buildId` and relation normalization come from Core;
the CLI normalizes extraction into canonical, sorted artifacts, using entity
identity (`kg://<type>/<slug>`) rather than file paths. This artifact format
is different from the terminal explorer's lightweight `emit json-ld`
projection. ([jsonld.ts](../src/lib/jsonld.ts#L1),
[explore.ts](../src/commands/explore.ts#L462))

## Composite providers and cross-source connections

The CLI also implements a **separate** composite ingestion path in
`loadCompositeKnowledgeBase`; do not assume every `loadKnowledgeBase` or
`search-index` invocation runs this path. Its config accepts `sources` and
`ingestion` at the root or under `kbx`. Each source has a unique `sourceId`,
module/kind, options and optional credentials mapping logical keys to
environment-variable names. Defaults are fail-fast and concurrency 1; optional
budgets cap sources, nodes, edges and provider time.
([composite-config.ts](../src/lib/composite-config.ts#L1),
[composite-ingest.ts](../src/lib/composite-ingest.ts#L550))

```mermaid
flowchart LR
  cfg[Composite config] --> normalize[Normalize and scope credentials]
  normalize --> load[Import and compatibility check]
  load --> levels[Order provider dependencies]
  levels --> resolve[Resolve fragments with budgets]
  resolve --> union[Sorted source-qualified union]
  engineGraph[Engine-built graph] --> connect[connect: mint, conflate, precedence]
  connect --> files[.kbx/connection artifacts]
```
<!-- Sources: src/lib/composite-config.ts:1, src/lib/composite-ingest.ts:283, src/lib/composite-ingest.ts:550, src/commands/connect.ts:43 -->

The default loader imports the module, checks its `apiVersion` and
`capabilities` against Core's provider API and host capabilities, and requires
a factory. The factory receives `ExternalProviderConfig`; its `GraphProvider`
resolves a `ProviderContext` to a `ProviderResult` of nodes and edges.
Dependency levels permit bounded parallelism; the default loader can be
replaced for testing or host-specific resolution. An optional `GraphStore`
caches provider results; the default is no cache. The merge retains
source-qualified entries, including colliding IDs, rather than doing identity
conflation at ingestion. `connect` separately mints edges, computes
conflation and precedence, and respects human-authored overrides. The CLI
`connect` command builds its own engine graph; its programmatic
`runConnectCommand` seam also accepts an injected graph. Composite ingestion
does not automatically invoke `connect`.
([composite-ingest.ts](../src/lib/composite-ingest.ts#L257),
[merge](../src/lib/composite-ingest.ts#L464),
[connect.ts](../src/commands/connect.ts#L84),
[composite tests](../tests/lib/composite-ingest.test.js))

## Manifest and rendering

```mermaid
flowchart LR
  fs[Host content, config, README] --> local[FileSystemSource]
  gh[GitHub API] --> remote[GitHubApiSource]
  local --> producer[engine buildManifest]
  remote --> producer
  producer --> manifest[repo-manifest.json]
  manifest --> ms[ManifestSource in explore]
  ms --> graph[engine graph]
  templateScript[Template manifest script] --> templateManifest[Template manifest]
  templateManifest --> vite[Vite / visual template]
```
<!-- Sources: src/lib/manifest-build.ts:99, src/commands/manifest.ts:78, src/commands/explore.ts:302, src/commands/dev.ts:43 -->

`kbx manifest` uses `buildRepoManifest`: local mode uses `FileSystemSource`
and explicitly supplies raw config; `--repo owner/name` uses the full
`GitHubApiSource` preset, and `--augment owner/name` combines a local source
with a remote source. Remote mode reads `GITHUB_TOKEN` or `GH_TOKEN` when
available. It writes `<appRoot>/src/generated/repo-manifest.json`. Its
`--check` compares a fresh snapshot without writing, excluding `generatedAt`,
`tree`, and live GitHub fields; it exits 1 for a missing or drifted file.
Local source snapshots do not populate live issue/PR/commit/release/branch
metadata. ([manifest-build.ts](../src/lib/manifest-build.ts#L54),
[manifest.ts](../src/commands/manifest.ts#L78))

`dev` and `build` do **not** unconditionally call the same producer:
`writeHostManifest` first runs the installed template's own script with
`VITE_KB_HOST_ROOT`; only a missing or unsuccessful script falls back to the
engine-backed builder. The fallback can omit template-derived fields, and
manifest failures are warned about while Vite is still started. `dev` watches
existing host paths unless `--no-watch`; `build` emits `dist/kb` for a host
repository and attempts to copy `index.html` to `404.html`. The template owns
the web rendering implementation, not this CLI.
([dev.ts](../src/commands/dev.ts#L39), [build.ts](../src/commands/build.ts#L39))

`explore` is a distinct terminal presentation: it constructs an engine graph
from filesystem, manifest or GitHub source and uses engine navigation for
`show`, `related`, `view`, and `pack`. `view current` and `view subgraph`
use radii 1 and 2; `emit json` outputs a formatted graph, while `emit json-ld`
returns a lightweight node projection. Its search tries `.search` with the
OpenAI provider and falls back to case-insensitive ID/title matching. These
are terminal representations, not the web renderer or canonical derived
JSON-LD. ([explore.ts](../src/commands/explore.ts#L227),
[source selection](../src/commands/explore.ts#L302),
[search and emit](../src/commands/explore.ts#L437))

## Search indexing and query

```mermaid
flowchart LR
  content[Content and config] --> graph[buildEngineGraph]
  graph --> units[extractSearchUnits]
  units --> embeddings[Embedding provider]
  embeddings --> artifacts[.search: meta, units, vectors]
  graph --> check[checkDrift plus projection checks]
  artifacts --> check
  artifacts --> query[createSearchEngine and query]
```
<!-- Sources: src/commands/search-index.ts:160, src/commands/search-index.ts:190, src/commands/search.ts:80 -->

`search-index` resolves `--dir`, `--provider`, `--model` over `.kbx.json`
settings and defaults to `.search`, `openai`, `text-embedding-3-small`; it
builds the engine graph, extracts units and generates embeddings, reusing a
previous artifact when available. It writes `index-meta.json`, `units.json`,
and `vectors.json`. Metadata also records the access-exclusion projection, a
hash of projected engine node IDs, and unit-less node kinds. A node without
body content has no search unit, so node count and unit count need not match.
([search-index.ts](../src/commands/search-index.ts#L64),
[build](../src/commands/search-index.ts#L259))

`--check` makes no embedding API calls: it combines the search package's
drift result with the node-ID hash and projection metadata comparisons,
exiting 0 only when all are fresh; `--dry-run` prints a plan. `kbx search
<query>` loads artifacts, uses the configured/overridden provider and the
artifact model unless overridden, and supports `--limit`, `--cluster`,
`--entity-type`, `--min-score`, and `--json`. Missing artifacts or provider
errors exit 1. ([search-index.ts](../src/commands/search-index.ts#L212),
[search.ts](../src/commands/search.ts#L21))

Onboarding's search planner distinguishes `none`, credential-free `local`
and credential-requiring `semantic`; the executor checks provider
availability and can report `unsupported` or `awaiting_credential` rather
than claiming an index was built. The planner's desired local lexical mode
must not be mistaken for an unconditional provider guarantee.
([add-search.ts](../src/lib/add-search.ts#L42))

## Tool contracts and extension points

An `Affordance` declares a name, title, summary, action class (`read`, `write`,
or `sample`), input/output descriptors, optional consent disclosure, and an
execute function. `executeAffordance` looks up and validates input, enforces
consent, and invokes the handler; missing approval for a consent-requiring
action fails closed. It exposes typed errors including `INVALID_INPUT`,
`NOT_FOUND`, `MISSING_ARTIFACT`, `CONSENT_REQUIRED`, and `CONSENT_DENIED`.
([contract.ts](../src/affordances/contract.ts#L40),
[index.ts](../src/affordances/index.ts#L144))

The registry contains `search`, `query_node`, `graph_neighbors`, `trace`,
`affected`, `audit`, `llm_context`, `derive`, `start_generate`,
`get_job_status`, `cancel_job`, `preview_changes`, `apply_changes`, and
`create_pr`. Both extension and MCP adapters derive their tool surfaces from
this registry; a new action belongs in the registry and needs a contract,
handler, appropriate consent, and tests, rather than adapter-specific duplicate
logic. Canvas HTTP/SSE behavior is documented separately in the
[loopback contract](canvas-loopback-contract.md).
([registry](../src/affordances/index.ts#L48),
[extension tools](../src/extension/tools.ts),
[MCP tools](../src/mcp/tools.ts))

For a new CLI command, add a handler and dispatcher entry, implement and test
its argument/exit behavior, and document its user-facing options. For a graph
provider, implement the Core provider contract and compatible module metadata;
for a search provider, use the search package's provider registry rather than
the graph-provider loader. Tests at
[tests/providers](../tests/providers),
[tests/commands](../tests/commands), and
[tests/lib](../tests/lib) exercise these integration boundaries. For runtime
adapter details see [Copilot runtime](copilot-runtime.md).
