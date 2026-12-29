import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerProvider } from '@anokye-labs/kbexplorer-search';
import { buildProjectionMetadata } from '../../src/commands/search-index.ts';
import searchCommand from '../../src/commands/search.ts';

const commandUrl = new URL('../../src/commands/search-index.ts', import.meta.url).href;
const queryCommandUrl = new URL('../../src/commands/search.ts', import.meta.url).href;
const searchUrl = import.meta.resolve('@anokye-labs/kbexplorer-search');
const runner = `
  import { registerProvider } from ${JSON.stringify(searchUrl)};
  import searchIndex from ${JSON.stringify(commandUrl)};
  registerProvider('test-provider', ({ model }) => ({
    model, dimensions: 2, embed: async (texts) => texts.map(() => [0.25, 0.75]),
  }));
  await searchIndex(process.argv.slice(1));
`;
const queryRunner = `
  import { registerProvider } from ${JSON.stringify(searchUrl)};
  import search from ${JSON.stringify(queryCommandUrl)};
  for (const name of ['openai', 'test-provider', 'override-provider']) {
    registerProvider(name, ({ model, dimensions }) => {
      console.error(JSON.stringify({ provider: name, model, dimensions }));
      return { model, dimensions, embed: async (texts) => texts.map(() => [0.25, 0.75]) };
    });
  }
  await search(process.argv.slice(1));
`;

function withProject(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'kbx-search-index-'));
  try {
    mkdirSync(join(dir, 'content'));
    writeFileSync(join(dir, 'content', 'config.yaml'), 'clusters:\n  x:\n    label: X\n');
    writeFileSync(join(dir, 'content', 'page.md'), '---\nid: page\ntitle: Page\ncluster: x\n---\n\nSearchable content.\n');
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runIndex(dir, ...args) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', runner, '--', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, OPENAI_API_KEY: '' },
  });
}

function runSearch(dir, ...args) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', queryRunner, '--', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, OPENAI_API_KEY: '' },
  });
}

describe('search project configuration', () => {
  it('builds and queries lexical artifacts without embeddings', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 'lexical' }, artifacts: { dir: 'indexes' } },
    }));
    const build = runIndex(dir);
    assert.equal(build.status, 0, build.stderr);
    const search = runSearch(dir, 'searchable', '--json');
    assert.equal(search.status, 0, search.stderr);
    const results = JSON.parse(search.stdout).results;
    assert.equal(results[0].nodeId, 'page');
    assert.ok(results[0].score > 0);
    assert.deepEqual(JSON.parse(runSearch(dir, 'absentword', '--json').stdout).results, []);
    assert.match(runSearch(dir, 'searchable', '--format', 'table').stdout, /BM25/);
    const overridden = runSearch(dir, 'searchable', '--provider', 'lexical', '--json', '--cluster', 'x');
    assert.equal(JSON.parse(overridden.stdout).results[0].nodeId, 'page');
    assert.deepEqual(JSON.parse(runSearch(dir, 'searchable', '--json', '--cluster', 'other').stdout).results, []);
    const mismatch = runSearch(dir, 'searchable', '--provider', 'openai');
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /do not match the selected provider/);

    rmSync(join(dir, 'indexes', 'lexical-index.json'));
    const missing = runSearch(dir, 'searchable', '--json');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /lexical.*index/i);
    assert.match(missing.stderr, /search-index --provider lexical/);
    writeFileSync(join(dir, 'indexes', 'lexical-index.json'), '{');
    const malformed = runSearch(dir, 'searchable');
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /lexical.*unreadable/i);
  }));

  it('queries configured artifacts and respects provider overrides in process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kbx-search-query-'));
    const cwd = process.cwd();
    const log = console.log;
    const error = console.error;
    const exit = process.exit;
    const output = [];
    const errors = [];
    try {
      mkdirSync(join(dir, 'content'));
      writeFileSync(join(dir, 'content', 'config.yaml'), 'clusters:\n  x:\n    label: X\n');
      writeFileSync(join(dir, 'content', 'page.md'), '---\nid: page\ntitle: Page\ncluster: x\n---\n\nSearchable content.\n');
      writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
        search: { embedding: { provider: 'test-provider' }, artifacts: { dir: 'configured' } },
      }));
      const build = runIndex(dir);
      assert.equal(build.status, 0, build.stderr);
      for (const name of ['test-provider', 'override-provider']) {
        registerProvider(name, ({ model, dimensions }) => ({
          model, dimensions, embed: async (texts) => texts.map(() => [0.25, 0.75]),
        }));
      }
      process.chdir(dir);
      console.log = (...args) => output.push(args.join(' '));
      console.error = (...args) => errors.push(args.join(' '));
      await searchCommand(['content']);
      assert.match(output.join('\n'), /Page/);
      output.length = 0;
      await searchCommand(['content', '--provider', 'override-provider', '--cluster', 'missing']);
      assert.match(output.join('\n'), /No results/);
      output.length = 0;
      await searchCommand(['--help']);
      assert.match(output.join('\n'), /kbx search/);
      process.exit = (code) => { throw new Error(`exit ${code}`); };
      await assert.rejects(searchCommand([]), /exit 1/);
      await assert.rejects(searchCommand(['content', '--dir', 'missing']), /exit 1/);
      await assert.rejects(searchCommand(['content', '--provider', 'unknown-provider']), /exit 1/);
      assert.match(errors.join('\n'), /No query given/);
      assert.match(errors.join('\n'), /No search artifacts found/);
      assert.match(errors.join('\n'), /Unknown embedding provider/);
    } finally {
      console.log = log;
      console.error = error;
      process.exit = exit;
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses the configured directory and provider, with independent CLI overrides', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 'test-provider', model: 'indexed-model' }, artifacts: { dir: 'configured' } },
    }));
    const build = runIndex(dir);
    assert.equal(build.status, 0, build.stderr);
    const search = runSearch(dir, 'content', '--json');
    assert.equal(search.status, 0, search.stderr);
    assert.equal(JSON.parse(search.stdout).results[0].nodeId, 'page');
    assert.deepEqual(JSON.parse(search.stderr), { provider: 'test-provider', model: 'indexed-model', dimensions: 2 });

    const overrideBuild = runIndex(dir, '--dir', 'override', '--model', 'other-indexed-model');
    assert.equal(overrideBuild.status, 0, overrideBuild.stderr);
    const overridden = runSearch(dir, 'content', '--json', '--dir', 'override', '--provider', 'override-provider', '--model', 'override-model');
    assert.equal(overridden.status, 0, overridden.stderr);
    assert.equal(JSON.parse(overridden.stdout).results[0].nodeId, 'page');
    assert.deepEqual(JSON.parse(overridden.stderr), { provider: 'override-provider', model: 'override-model', dimensions: 2 });

    const dirOverride = runSearch(dir, 'content', '--json', '--dir', 'override');
    assert.equal(dirOverride.status, 0, dirOverride.stderr);
    assert.deepEqual(JSON.parse(dirOverride.stderr), { provider: 'test-provider', model: 'other-indexed-model', dimensions: 2 });
  }));

  it('supports table, JSON, and minimal formats without changing the query', () => withProject((dir) => {
    const build = runIndex(dir, '--provider', 'test-provider');
    assert.equal(build.status, 0, build.stderr);

    const table = runSearch(dir, 'content', '--provider', 'test-provider', '--format', 'table');
    assert.equal(table.status, 0, table.stderr);
    assert.match(table.stdout, /Title\s+Score\s+Cluster\s+Snippet/);
    assert.match(table.stdout, /Page\s+100\.0%\s+x\s+Searchable content/);

    const json = runSearch(dir, '--format=json', 'content', '--provider', 'test-provider', '--limit', '1', '--cluster', 'x');
    assert.equal(json.status, 0, json.stderr);
    const payload = JSON.parse(json.stdout);
    assert.equal(payload.query, 'content');
    assert.equal(payload.results.length, 1);
    assert.equal(payload.results[0].nodeId, 'page');
    const alias = runSearch(dir, 'content', '--provider', 'test-provider', '--json', '--format', 'minimal');
    assert.deepEqual(JSON.parse(alias.stdout), payload);

    const minimal = runSearch(dir, 'content', '--provider', 'test-provider', '--format', 'minimal');
    assert.equal(minimal.status, 0, minimal.stderr);
    assert.equal(minimal.stdout, 'page\n');
    const empty = runSearch(dir, 'content', '--provider', 'test-provider', '--format', 'minimal', '--cluster', 'missing');
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(empty.stdout, '');
    const emptyTable = runSearch(dir, 'content', '--provider', 'test-provider', '--format', 'table', '--cluster', 'missing');
    assert.equal(emptyTable.status, 0, emptyTable.stderr);
    assert.match(emptyTable.stdout, /No results/);
  }));

  it('aligns table columns by terminal display width', () => withProject((dir) => {
    for (const [id, title] of [
      ['chinese', '中文标题'],
      ['combining', 'e\u0301'],
      ['emoji', '👨‍👩‍👧‍👦'],
    ]) {
      writeFileSync(join(dir, 'content', `${id}.md`), `---\nid: ${id}\ntitle: ${title}\ncluster: x\n---\n\nSearchable content.\n`);
    }
    const build = runIndex(dir, '--provider', 'test-provider');
    assert.equal(build.status, 0, build.stderr);

    const table = runSearch(dir, 'content', '--provider', 'test-provider', '--format', 'table', '--limit', '10');
    assert.equal(table.status, 0, table.stderr);
    const lines = table.stdout.trimEnd().split(/\r?\n/);
    assert.equal(lines[0], 'Title     Score   Cluster  Snippet');
    for (const line of [
      'Page      100.0%  x        Searchable content.',
      '中文标题  100.0%  x        Searchable content.',
      'e\u0301         100.0%  x        Searchable content.',
      '👨‍👩‍👧‍👦        100.0%  x        Searchable content.',
    ]) assert.ok(lines.includes(line), `Missing aligned row: ${line}\n${table.stdout}`);
  }));

  it('rejects invalid and missing formats', () => withProject((dir) => {
    for (const args of [['--format', 'xml'], ['--format'], ['--format=']]) {
      const result = runSearch(dir, 'content', ...args);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /--format.*table.*json.*minimal/);
    }
  }));

  it('defaults to .search and openai and uses the artifact model', () => withProject((dir) => {
    const build = runIndex(dir, '--provider', 'test-provider', '--model', 'artifact-model');
    assert.equal(build.status, 0, build.stderr);
    const search = runSearch(dir, 'content', '--json');
    assert.equal(search.status, 0, search.stderr);
    assert.equal(JSON.parse(search.stdout).results[0].nodeId, 'page');
    assert.deepEqual(JSON.parse(search.stderr), { provider: 'openai', model: 'artifact-model', dimensions: 2 });
  }));

  it('uses legacy configuration and falls back for invalid values', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbexplorer.json'), JSON.stringify({
      search: { embedding: { provider: 'test-provider' }, artifacts: { dir: 'legacy' } },
    }));
    const build = runIndex(dir, '--model', 'legacy-model');
    assert.equal(build.status, 0, build.stderr);
    const legacy = runSearch(dir, 'content', '--json');
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.match(legacy.stderr, /deprecated/);
    assert.match(legacy.stderr, /"provider":"test-provider","model":"legacy-model"/);

    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 42 }, artifacts: { dir: [] } },
    }));
    const defaultBuild = runIndex(dir, '--provider', 'test-provider', '--model', 'default-model');
    assert.equal(defaultBuild.status, 0, defaultBuild.stderr);
    const fallback = runSearch(dir, 'content', '--json');
    assert.equal(fallback.status, 0, fallback.stderr);
    assert.deepEqual(JSON.parse(fallback.stderr), { provider: 'openai', model: 'default-model', dimensions: 2 });
  }));
});

describe('search-index project configuration', () => {
  it('uses configured settings for dry runs and gives CLI flags precedence', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 'test-provider', model: 'configured-model' }, artifacts: { dir: 'indexes/configured' } },
    }));
    const plan = runIndex(dir, '--dry-run');
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /Artifact dir:\s+indexes[\\/]configured[\\/]/);
    assert.match(plan.stdout, /Provider:\s+test-provider/);
    assert.match(plan.stdout, /Model:\s+configured-model/);
    assert.equal(existsSync(join(dir, 'indexes')), false);

    const overridden = runIndex(dir, '--dry-run', '--dir', 'override', '--provider', 'other', '--model', 'override-model');
    assert.equal(overridden.status, 0, overridden.stderr);
    assert.match(overridden.stdout, /Artifact dir:\s+override\//);
    assert.match(overridden.stdout, /Provider:\s+other/);
    assert.match(overridden.stdout, /Model:\s+override-model/);
  }));

  it('supports the legacy file and defaults for missing settings', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbexplorer.json'), JSON.stringify({ search: { artifacts: { dir: 'legacy' } } }));
    const plan = runIndex(dir, '--dry-run');
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /Artifact dir:\s+legacy\//);
    assert.match(plan.stdout, /Provider:\s+openai/);
    assert.match(plan.stdout, /Model:\s+text-embedding-3-small/);
    assert.match(plan.stderr, /deprecated/);
  }));

  it('prefers the current config and falls back for invalid values', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbexplorer.json'), JSON.stringify({ search: { artifacts: { dir: 'legacy' } } }));
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 42, model: '' }, artifacts: { dir: [] } },
    }));
    const plan = runIndex(dir, '--dry-run');
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /Artifact dir:\s+\.search\//);
    assert.match(plan.stdout, /Provider:\s+openai/);
    assert.match(plan.stdout, /Model:\s+text-embedding-3-small/);
    assert.doesNotMatch(plan.stderr, /deprecated/);
  }));

  it('reports absent artifacts and unknown providers', () => withProject((dir) => {
    const missing = runIndex(dir, '--check');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /stale/);
    const invalid = runIndex(dir, '--provider', 'not-registered');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Unknown embedding provider/);
    const help = runIndex(dir, '--help');
    assert.equal(help.status, 0);
    assert.match(help.stdout, /search-index/);
  }));

  it('handles empty projects and missing search configuration', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({ search: null }));
    const plan = runIndex(dir, '--dry-run', '--provider', 'test-provider');
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /Model:\s+text-embedding-3-small/);
    rmSync(join(dir, 'content', 'page.md'));
    const empty = runIndex(dir);
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /No content nodes found/);
  }));

  it('builds configured artifacts and checks drift without an embedding provider', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 'test-provider', model: 'configured-model' }, artifacts: { dir: 'indexes/configured' } },
    }));
    const build = runIndex(dir);
    assert.equal(build.status, 0, build.stderr);
    const artifactDir = join(dir, 'indexes', 'configured');
    for (const file of ['index-meta.json', 'units.json', 'vectors.json']) assert.ok(existsSync(join(artifactDir, file)));
    assert.equal(JSON.parse(readFileSync(join(artifactDir, 'index-meta.json'), 'utf8')).model, 'configured-model');
    const plan = runIndex(dir, '--dry-run');
    assert.match(plan.stdout, /Existing index:\s+1 units/);
    const fresh = runIndex(dir, '--check', '--provider', 'unregistered');
    assert.equal(fresh.status, 0, fresh.stderr);
    const freshJson = runIndex(dir, '--check', '--json');
    assert.equal(JSON.parse(freshJson.stdout).fresh, true);
    writeFileSync(join(dir, 'content', 'page.md'), '---\nid: page\ntitle: Page\ncluster: x\n---\n\nChanged content.\n');
    const stale = runIndex(dir, '--check', '--provider', 'unregistered');
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /stale/);
    const staleJson = runIndex(dir, '--check', '--json');
    assert.equal(staleJson.status, 1);
    assert.equal(JSON.parse(staleJson.stdout).fresh, false);
  }));

  it('builds and repairs lexical artifacts and detects lexical index drift', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 'lexical' }, artifacts: { dir: 'indexes' } },
    }));
    const artifactDir = join(dir, 'indexes');
    const lexicalIndexPath = join(artifactDir, 'lexical-index.json');
    const build = runIndex(dir);
    assert.equal(build.status, 0, build.stderr);
    assert.ok(existsSync(lexicalIndexPath));
    const meta = JSON.parse(readFileSync(join(artifactDir, 'index-meta.json'), 'utf8'));
    assert.equal(meta.providerType, 'lexical');
    assert.equal(meta.model, 'lexical-bm25');

    const fresh = runIndex(dir, '--check', '--json');
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(JSON.parse(fresh.stdout).lexicalIndexMatch, true);

    const staleIndex = JSON.parse(readFileSync(lexicalIndexPath, 'utf8'));
    staleIndex.postings = {};
    writeFileSync(lexicalIndexPath, JSON.stringify(staleIndex));
    const stale = runIndex(dir, '--check', '--json');
    assert.equal(stale.status, 1);
    assert.equal(JSON.parse(stale.stdout).lexicalIndexMatch, false);

    const repaired = runIndex(dir);
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.ok(existsSync(lexicalIndexPath));
    assert.equal(JSON.parse(runIndex(dir, '--check', '--json').stdout).fresh, true);

    rmSync(lexicalIndexPath);
    const missing = runIndex(dir, '--check', '--json');
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stdout).lexicalIndexMatch, false);
    const rebuilt = runIndex(dir);
    assert.equal(rebuilt.status, 0, rebuilt.stderr);
    assert.ok(existsSync(lexicalIndexPath));
    assert.equal(JSON.parse(runIndex(dir, '--check', '--json').stdout).fresh, true);
  }));

  it('recommends a lexical rebuild for an index created with a provider override', () => withProject((dir) => {
    const build = runIndex(dir, '--provider', 'lexical');
    assert.equal(build.status, 0, build.stderr);
    rmSync(join(dir, '.search', 'lexical-index.json'));
    const check = runIndex(dir, '--check', '--provider', 'lexical');
    assert.equal(check.status, 1);
    assert.match(check.stderr, /Run `kbx search-index --provider lexical` to update/);
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({ search: { embedding: { provider: 'openai' } } }));
    const switched = runIndex(dir, '--check');
    assert.equal(switched.status, 1);
    assert.match(switched.stderr, /Run `kbx search-index` to update/);
    rmSync(join(dir, '.kbx.json'));
    const rebuild = runIndex(dir, '--provider', 'lexical');
    assert.equal(rebuild.status, 0, rebuild.stderr);
    assert.equal(runIndex(dir, '--check', '--provider', 'lexical').status, 0);
  }));

  it('detects provider and artifact type mismatches in check mode', () => withProject((dir) => {
    assert.equal(runIndex(dir, '--provider', 'lexical').status, 0);
    const mismatch = runIndex(dir, '--check', '--provider', 'openai');
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /provider.*artifact|artifact.*provider/i);
    assert.match(mismatch.stderr, /kbx search-index --provider openai/);
    const mismatchJson = runIndex(dir, '--check', '--provider', 'openai', '--json');
    assert.equal(mismatchJson.status, 1);
    assert.equal(JSON.parse(mismatchJson.stdout).fresh, false);
    assert.equal(JSON.parse(mismatchJson.stdout).providerMatch, false);
    assert.equal(runIndex(dir, '--check', '--provider', 'lexical').status, 0);

    assert.equal(runIndex(dir, '--provider', 'test-provider').status, 0);
    const reverse = runIndex(dir, '--check', '--provider', 'lexical', '--json');
    assert.equal(reverse.status, 1);
    assert.equal(JSON.parse(reverse.stdout).fresh, false);
    assert.equal(runIndex(dir, '--check', '--provider', 'test-provider').status, 0);
  }));

  it('rebuilds a lexical index when core metadata is corrupt', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({ search: { embedding: { provider: 'lexical' } } }));
    assert.equal(runIndex(dir).status, 0);
    writeFileSync(join(dir, '.search', 'index-meta.json'), '{');
    const rebuild = runIndex(dir, '--provider', 'lexical');
    assert.equal(rebuild.status, 0, rebuild.stderr);
    assert.equal(runIndex(dir, '--check').status, 0);
  }));
});

describe('search-index projection metadata', () => {
  it('records explicit access exclusion settings and unit-less node kinds', () => {
    const graph = {
      nodes: [
        { id: 'open-node', title: 'Open node', content: 'Public body', nodeType: 'markdown' },
        { id: 'restricted-node', title: 'Restricted node', access: { classification: 'restricted' }, nodeType: 'issue' },
        { id: 'provider-node', title: 'Provider node', nodeType: 'pull_request' },
      ],
      edges: [],
    };

    const meta = buildProjectionMetadata(graph);
    assert.equal(typeof meta.engineNodeIdSetHash, 'string');
    assert.equal(meta.engineNodeIdSetHash.length, 64);
    assert.ok(Array.isArray(meta.projection.accessExclusion.excludedClassifications));
    assert.ok(meta.projection.unitLessNodeKinds.includes('pull_request'));
    assert.equal(meta.projectedNodeIds.includes('restricted-node'), false);
    assert.equal(meta.projectedNodeIds.includes('open-node'), true);
  });
});
