import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import {
  buildLexicalIndex,
  writeArtifacts,
  writeLexicalArtifacts,
  extractSearchUnits,
  computeContentHash,
} from '@anokye-labs/kbexplorer-search';
import { buildEngineGraph } from '../../src/lib/engine-graph-builder.ts';
import { buildProjectionMetadata } from '../../src/commands/search-index.ts';
import { checkSearch } from '../../src/lib/doctor/search.ts';
import doctor from '../../src/commands/doctor.ts';

async function withProject(fn) {
  const cwd = mkdtempSync(join(tmpdir(), 'kbx-doctor-search-'));
  try {
    await fn(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function config(cwd, search, name = '.kbx.json') {
  writeFileSync(join(cwd, name), JSON.stringify({ search }));
}

function status(checks, id) {
  const check = checks.find((item) => item.id === id);
  assert.ok(check, `missing ${id}`);
  return check.status;
}

async function writeIndex(cwd, dir, provider = 'embedding') {
  mkdirSync(join(cwd, 'content'), { recursive: true });
  writeFileSync(join(cwd, 'content', 'config.yaml'), 'clusters:\n  x:\n    label: X\n');
  writeFileSync(join(cwd, 'content', 'page.md'), '---\nid: page\ntitle: Page\ncluster: x\n---\n\nSearchable content.\n');
  const graph = await buildEngineGraph(cwd);
  const units = extractSearchUnits(graph);
  if (provider === 'lexical') {
    writeLexicalArtifacts(dir, units, buildLexicalIndex(units), computeContentHash(graph));
  } else {
    writeArtifacts(dir, units, units.map((unit) => ({ unitId: unit.unitId, vector: [1, 0] })), {
      embedding: { provider: 'test', model: 'test' }, artifacts: { dir },
    }, computeContentHash(graph));
  }
  const metaPath = join(dir, 'index-meta.json');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const projection = buildProjectionMetadata(graph);
  writeFileSync(metaPath, JSON.stringify({ ...meta, ...projection }));
}

describe('doctor search readiness', () => {
  it('warns when optional search is not configured', async () => withProject(async (cwd) => {
    const checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.config'), 'warn');
    assert.equal(checks.length, 1);
  }));

  it('reports configured missing and malformed artifacts without failing', async () => withProject(async (cwd) => {
    config(cwd, { artifacts: { dir: 'indexes' } });
    let checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.config'), 'pass');
    assert.equal(status(checks, 'search.artifacts'), 'warn');
    mkdirSync(join(cwd, 'indexes'));
    for (const name of ['index-meta.json', 'units.json', 'vectors.json']) writeFileSync(join(cwd, 'indexes', name), '{');
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'warn');
  }));

  it('recommends a lexical rebuild when core metadata is unreadable', async () => withProject(async (cwd) => {
    config(cwd, { embedding: { provider: 'lexical' }, artifacts: { dir: 'indexes' } });
    await writeIndex(cwd, join(cwd, 'indexes'), 'lexical');
    writeFileSync(join(cwd, 'indexes', 'index-meta.json'), '{');
    const checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'warn');
    assert.match(checks.find((check) => check.id === 'search.artifacts').message, /kbx search-index --provider lexical/);
  }));

  it('uses the same freshness rules as search-index including projection drift', async () => withProject(async (cwd) => {
    config(cwd, { embedding: { provider: 'lexical' }, artifacts: { dir: 'indexes' } });
    await writeIndex(cwd, join(cwd, 'indexes'), 'lexical');
    let checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'pass');
    assert.equal(status(checks, 'search.freshness'), 'pass');
    const metaPath = join(cwd, 'indexes', 'index-meta.json');
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    writeFileSync(metaPath, JSON.stringify({ ...meta, engineNodeIdSetHash: 'old' }));
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.freshness'), 'warn');
    writeFileSync(metaPath, JSON.stringify(meta));
    writeFileSync(join(cwd, 'content', 'page.md'), '---\nid: page\ntitle: Page\ncluster: x\n---\n\nChanged content.\n');
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.freshness'), 'warn');
  }));

  it('validates required lexical indexes and their freshness', async () => withProject(async (cwd) => {
    config(cwd, { embedding: { provider: 'lexical' }, artifacts: { dir: 'indexes' } });
    const dir = join(cwd, 'indexes');
    await writeIndex(cwd, dir, 'lexical');
    let checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'pass');
    assert.equal(status(checks, 'search.freshness'), 'pass');

    const indexPath = join(dir, 'lexical-index.json');
    const original = readFileSync(indexPath, 'utf8');
    const customizedIndex = JSON.parse(original);
    customizedIndex.k1 = 1.6;
    customizedIndex.b = 0.6;
    writeFileSync(indexPath, JSON.stringify(customizedIndex));
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.freshness'), 'pass');

    writeFileSync(indexPath, original);
    rmSync(indexPath);
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'warn');
    assert.equal(status(checks, 'search.freshness'), 'warn');
    assert.match(checks.find((check) => check.id === 'search.artifacts').message, /kbx search-index --provider lexical/);

    writeFileSync(indexPath, '{');
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'warn');
    assert.equal(status(checks, 'search.freshness'), 'warn');

    const staleIndex = JSON.parse(original);
    staleIndex.postings = {};
    writeFileSync(indexPath, JSON.stringify(staleIndex));
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.artifacts'), 'pass');
    assert.equal(status(checks, 'search.freshness'), 'warn');
    assert.match(checks.find((check) => check.id === 'search.freshness').message, /kbx search-index --provider lexical/);
  }));

  it('warns when the configured provider and artifact type disagree', async () => withProject(async (cwd) => {
    const dir = join(cwd, 'indexes');
    await writeIndex(cwd, dir, 'lexical');
    config(cwd, { embedding: { provider: 'openai' }, artifacts: { dir: 'indexes' } });
    let checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.freshness'), 'warn');
    assert.match(checks.find((check) => check.id === 'search.freshness').message, /kbx search-index`/);

    await writeIndex(cwd, dir);
    config(cwd, { embedding: { provider: 'lexical' }, artifacts: { dir: 'indexes' } });
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.equal(status(checks, 'search.freshness'), 'warn');
    assert.match(checks.find((check) => check.id === 'search.freshness').message, /kbx search-index --provider lexical/);
  }));

  it('checks provider availability, legacy config and offline behavior', async () => withProject(async (cwd) => {
    config(cwd, { embedding: { provider: 'lexical' } }, '.kbexplorer.json');
    let checks = await checkSearch({ cwd, env: {}, offline: false });
    assert.equal(status(checks, 'search.provider'), 'pass');
    config(cwd, { embedding: { provider: 'unknown' } });
    checks = await checkSearch({ cwd, env: {}, offline: false });
    assert.equal(status(checks, 'search.provider'), 'warn');
    checks = await checkSearch({ cwd, env: {}, offline: true });
    assert.match(checks.find((c) => c.id === 'search.provider').message, /offline/i);
  }));

  it('treats option-like provider and model values as data', async () => withProject(async (cwd) => {
    const marker = join(cwd, 'unexpected-preload');
    const preload = join(cwd, 'preload.mjs');
    writeFileSync(preload, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed');`);
    const option = `--import=${pathToFileURL(preload).href}`;
    config(cwd, { embedding: { provider: option } });
    const checks = await checkSearch({ cwd, env: {}, offline: false });
    assert.equal(status(checks, 'search.provider'), 'warn');
    assert.equal(existsSync(marker), false);

    config(cwd, { embedding: { provider: 'lexical', model: option } });
    const lexicalChecks = await checkSearch({ cwd, env: {}, offline: false });
    assert.equal(status(lexicalChecks, 'search.provider'), 'pass');
    assert.equal(existsSync(marker), false);
  }));

  it('probes the configured model or falls back to the artifact model', async () => withProject(async (cwd) => {
    const dir = join(cwd, 'indexes');
    await writeIndex(cwd, dir);
    const probeFile = join(cwd, 'probed-model.json');
    const preload = join(cwd, 'mock-fetch.mjs');
    writeFileSync(preload, `
      import { writeFileSync } from 'node:fs';
      globalThis.fetch = async (_url, options) => {
        writeFileSync(process.env.PROBE_FILE, JSON.parse(options.body).model);
        return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }));
      };
    `);
    const env = {
      ...process.env,
      OPENAI_API_KEY: 'test-key',
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      PROBE_FILE: probeFile,
    };
    config(cwd, { embedding: { provider: 'openai' }, artifacts: { dir: 'indexes' } });
    let checks = await checkSearch({ cwd, env, offline: false });
    assert.equal(status(checks, 'search.provider'), 'pass');
    assert.equal(readFileSync(probeFile, 'utf8'), 'test');

    config(cwd, { embedding: { provider: 'openai', model: 'configured-model' }, artifacts: { dir: 'indexes' } });
    checks = await checkSearch({ cwd, env, offline: false });
    assert.equal(status(checks, 'search.provider'), 'pass');
    assert.equal(readFileSync(probeFile, 'utf8'), 'configured-model');

    rmSync(dir, { recursive: true });
    config(cwd, { embedding: { provider: 'openai' }, artifacts: { dir: 'indexes' } });
    checks = await checkSearch({ cwd, env, offline: false });
    assert.equal(status(checks, 'search.provider'), 'pass');
    assert.equal(readFileSync(probeFile, 'utf8'), 'text-embedding-3-small');
  }));

  it('checks an optional service health endpoint and handles failures', async () => withProject(async (cwd) => {
    let healthy = true;
    const requests = [];
    const server = createServer((req, res) => {
      requests.push(req.url);
      res.writeHead(['/health', '/kb-search/health'].includes(req.url) ? 200 : 404);
      res.end(JSON.stringify({ status: healthy ? 'ok' : 'error' }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      config(cwd, { embedding: { provider: 'lexical' }, service: { url: `http://127.0.0.1:${port}` } });
      let checks = await checkSearch({ cwd, env: {}, offline: false });
      assert.equal(status(checks, 'search.service'), 'pass');
      assert.equal(requests.at(-1), '/health');
      config(cwd, { embedding: { provider: 'lexical' }, service: { url: `http://127.0.0.1:${port}/kb-search` } });
      checks = await checkSearch({ cwd, env: {}, offline: false });
      assert.equal(status(checks, 'search.service'), 'pass');
      assert.equal(requests.at(-1), '/kb-search/health');
      healthy = false;
      checks = await checkSearch({ cwd, env: {}, offline: false });
      assert.equal(status(checks, 'search.service'), 'warn');
      checks = await checkSearch({ cwd, env: {}, offline: true });
      assert.match(checks.find((c) => c.id === 'search.service').message, /offline/i);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    let checks = await checkSearch({ cwd, env: {}, offline: false });
    assert.equal(status(checks, 'search.service'), 'warn');
    config(cwd, { service: { url: 'not a URL' } });
    checks = await checkSearch({ cwd, env: {}, offline: false });
    assert.equal(status(checks, 'search.service'), 'warn');
  }));

  it('includes search warnings in JSON and human reports without changing success', async () => withProject(async (cwd) => {
    const log = console.log;
    const previousExit = process.exitCode;
    const lines = [];
    console.log = (...args) => lines.push(args.join(' '));
    try {
      const deps = { cwd, env: { HOME: cwd }, offline: true, spawnSync: () => ({ status: 0, stdout: '1.0.0', stderr: '' }) };
      process.exitCode = 0;
      await doctor(['--json'], deps);
      const report = JSON.parse(lines.join('\n'));
      assert.equal(status(report.sections.find((s) => s.name === 'Search').checks, 'search.config'), 'warn');
      assert.equal(report.ok, true);
      assert.equal(process.exitCode, 0);
      lines.length = 0;
      await doctor([], deps);
      assert.match(lines.join('\n'), /Search\n─+\n.*not configured/i);
    } finally {
      console.log = log;
      process.exitCode = previousExit;
    }
  }));
});
