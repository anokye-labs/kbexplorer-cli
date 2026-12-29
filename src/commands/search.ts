/**
 * kbx search — Search over the knowledge graph.
 *
 * Loads checked-in search artifacts and runs a vector or lexical query.
 * Returns kbx-native results: node IDs, titles, clusters, paths,
 * snippets, scores, and graph context.
 *
 * Usage:
 *   kbx search "how does audit validation work?"
 *   kbx search "deployment" --limit 10
 *   kbx search "config" --cluster infra --json
 */

import { resolve, relative } from 'node:path';
import stringWidth from 'string-width';
import { parseSearchArgs } from '../lib/args.ts';
import { readSourceRecord } from '../lib/source.ts';

const DEFAULT_ARTIFACT_DIR = '.search';
const DEFAULT_LIMIT = 5;

function printHelp() {
  console.log(`
  kbx search — Search over the knowledge graph

  Usage: kbx search <query> [options]

  Loads checked-in search artifacts and runs a vector or lexical query.
  Directory and provider settings come from .kbx.json; flags take precedence.

  Arguments:
    <query>               Natural language search query

  Options:
    --limit <n>           Max results (default: ${DEFAULT_LIMIT})
    --cluster <id>        Filter by cluster
    --entity-type <type>  Filter by entity type
    --min-score <n>       Minimum score (cosine similarity or BM25 score)
    --dir <path>          Artifact directory (default: ${DEFAULT_ARTIFACT_DIR})
    --provider <name>     Embedding provider (default: openai)
    --model <id>          Embedding model (must match indexed model)
    --format <format>     Output format: table, json, or minimal
    --json                Machine-readable JSON output (overrides --format)
    -h, --help            Show this help
`);
}

function formatScore(score: number, lexical: boolean): string {
  return lexical ? score.toFixed(3) : (score * 100).toFixed(1) + '%';
}

export default async function search(args: string[] = []): Promise<void> {
  const opts = parseSearchArgs(args);
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.format !== null && !['table', 'json', 'minimal'].includes(opts.format)) {
    console.error('✗ Invalid --format. Choose table, json, or minimal.');
    process.exit(1);
  }

  if (!opts.query) {
    console.error('✗ No query given. Usage: kbx search <query> [options]');
    process.exit(1);
  }

  const cwd = process.cwd();
  const searchConfig = readSourceRecord(cwd)?.search as {
    embedding?: { provider?: unknown };
    artifacts?: { dir?: unknown };
  } | undefined;
  const configuredDir = searchConfig?.artifacts?.dir;
  const configuredProvider = searchConfig?.embedding?.provider;
  const artifactDir = resolve(cwd, opts.dir || (typeof configuredDir === 'string' && configuredDir) || DEFAULT_ARTIFACT_DIR);

  // Lazy-import kbx-search to avoid a hard dependency at CLI load time.
  let searchMod: typeof import('@anokye-labs/kbexplorer-search');
  try {
    searchMod = await import('@anokye-labs/kbexplorer-search');
  } catch {
    console.error('✗ @anokye-labs/kbexplorer-search is not installed.');
    console.error('  Run: npm install @anokye-labs/kbexplorer-search');
    process.exit(1);
  }

  const { readArtifacts, readLexicalArtifacts, createLexicalSearchEngine, createSearchEngine, getProvider } = searchMod;

  // Load artifacts
  const artifact = readArtifacts(artifactDir);
  if (!artifact) {
    const relDir = relative(cwd, artifactDir);
    console.error(`✗ No search artifacts found in ${relDir}/`);
    console.error(`  Run \`kbx search-index\` to build them.`);
    process.exit(1);
  }

  // Resolve provider (must match what was used for indexing)
  const providerName = opts.provider || (typeof configuredProvider === 'string' && configuredProvider) || 'openai';
  const lexical = providerName === 'lexical';
  if (lexical !== (artifact.meta.providerType === 'lexical')) {
    console.error(`✗ Search artifacts do not match the selected provider. Run \`kbx search-index${lexical ? ' --provider lexical' : ''}\` to rebuild them.`);
    process.exit(1);
  }

  let engine;
  if (lexical) {
    let lexicalArtifact;
    try {
      lexicalArtifact = readLexicalArtifacts(artifactDir);
    } catch {
      console.error('✗ Lexical search index is unreadable. Run `kbx search-index --provider lexical` to rebuild it.');
      process.exit(1);
    }
    if (!lexicalArtifact) {
      console.error('✗ Lexical search index is missing. Run `kbx search-index --provider lexical` to rebuild it.');
      process.exit(1);
    }
    engine = createLexicalSearchEngine(lexicalArtifact.units, lexicalArtifact.index);
  } else {
    let provider;
    try {
      provider = getProvider(providerName, {
        model: opts.model || artifact.meta.model,
        dimensions: artifact.meta.dimensions,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`✗ ${message}`);
      process.exit(1);
    }
    engine = createSearchEngine(artifact, provider);
  }
  const results = await engine.search(opts.query, {
    limit: opts.limit ?? DEFAULT_LIMIT,
    cluster: opts.cluster ?? undefined,
    entityType: opts.entityType ?? undefined,
    minScore: opts.minScore ?? undefined,
  });

  if (opts.json || opts.format === 'json') {
    console.log(JSON.stringify({ query: opts.query, results }, null, 2));
    return;
  }

  if (opts.format === 'minimal') {
    for (const result of results) console.log(result.nodeId);
    return;
  }

  if (results.length === 0) {
    console.log(`No results for "${opts.query}".`);
    return;
  }

  if (opts.format === 'table') {
    const rows = [
      ['Title', lexical ? 'BM25' : 'Score', 'Cluster', 'Snippet'],
      ...results.map((r) => [
        r.title, formatScore(r.score, lexical), r.cluster,
        (r.snippet || '').replace(/\s+/g, ' ').trim(),
      ]),
    ];
    const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => stringWidth(row[i]))));
    for (const row of rows) {
      console.log(row.map((cell, i) => i === row.length - 1 ? cell : cell + ' '.repeat(widths[i] - stringWidth(cell))).join('  '));
    }
    return;
  }

  console.log(`\n  Results for "${opts.query}":\n`);
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const rank = `${i + 1}.`;
    const score = formatScore(r.score, lexical);
    console.log(`  ${rank} ${r.title}  [${lexical ? 'BM25 ' : ''}${score}]  cluster:${r.cluster}`);
    if (r.path) console.log(`     ${r.path}`);
    if (r.snippet) {
      const snippet = r.snippet.length > 120 ? r.snippet.slice(0, 120) + '...' : r.snippet;
      console.log(`     ${snippet}`);
    }
    if (r.connections.length > 0) {
      console.log(`     → ${r.connections.slice(0, 5).join(', ')}`);
    }
    console.log('');
  }
}

