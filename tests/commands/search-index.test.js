import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildProjectionMetadata } from '../../src/commands/search-index.ts';

const commandUrl = new URL('../../src/commands/search-index.ts', import.meta.url).href;
const searchUrl = import.meta.resolve('@anokye-labs/kbexplorer-search');
const runner = `
  import { registerProvider } from ${JSON.stringify(searchUrl)};
  import searchIndex from ${JSON.stringify(commandUrl)};
  registerProvider('test-provider', ({ model }) => ({
    model, dimensions: 2, embed: async (texts) => texts.map(() => [0.25, 0.75]),
  }));
  await searchIndex(process.argv.slice(1));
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

describe('search-index project configuration', () => {
  it('uses configured settings for dry runs and gives CLI flags precedence', () => withProject((dir) => {
    writeFileSync(join(dir, '.kbx.json'), JSON.stringify({
      search: { embedding: { provider: 'test-provider', model: 'configured-model' }, artifacts: { dir: 'indexes/configured' } },
    }));
    const plan = runIndex(dir, '--dry-run');
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /Artifact dir:\s+indexes\/configured\//);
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
