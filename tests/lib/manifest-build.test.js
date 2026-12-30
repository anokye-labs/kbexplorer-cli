import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GitHubApiError } from '@anokye-labs/kbexplorer-engine/sources';
import { buildEngineGraph } from '../../src/lib/engine-graph-builder.ts';
import { buildRepoManifest, diffManifests, manifestBuildDeps } from '../../src/lib/manifest-build.ts';

const API_ENV_KEYS = ['KBX_GH_API_BASE', 'KBEXPLORER_GH_API_BASE', 'KBX_GH_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN'];

async function withApiEnv(values, fn) {
  const previous = Object.fromEntries(API_ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of API_ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const key of API_ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

const notFound = () => new GitHubApiError(404, 'Not Found');

describe('buildRepoManifest remote wiring', () => {
  const originalFetchFile = manifestBuildDeps.fetchFile;
  beforeEach(() => {
    manifestBuildDeps.fetchFile = async () => {
      throw notFound();
    };
  });
  afterEach(() => {
    manifestBuildDeps.fetchFile = originalFetchFile;
  });

  it('passes the remote config on, because it holds the access rules', async () => {
    const original = { ...manifestBuildDeps };
    const asked = [];
    manifestBuildDeps.GitHubApiSource = class GitHubApiSource {};
    manifestBuildDeps.buildManifest = async (source, options) => options;
    try {
      const build = () => withApiEnv({}, () => buildRepoManifest('/tmp', { repo: 'octo/demo', branch: 'next' }));
      assert.equal((await build()).configRaw, null);

      manifestBuildDeps.fetchFile = async (source, path) => {
        asked.push(`${source.branch}:${path}`);
        if (path !== 'config.yaml') throw notFound();
        return 'access:\r\n  default: nobody\r\n';
      };
      assert.equal((await build()).configRaw, 'access:\n  default: nobody\n');
      assert.deepStrictEqual(asked, ['next:content/config.yaml', 'next:content/config.yml', 'next:config.yaml']);

      for (const failure of [new GitHubApiError(500, 'down'), new TypeError('fetch failed')]) {
        manifestBuildDeps.fetchFile = async () => {
          throw failure;
        };
        await assert.rejects(build(), failure);
      }
    } finally {
      Object.assign(manifestBuildDeps, original);
    }
  });

  it('passes the full preset and token env to GitHubApiSource', async () => {
    // This Node runtime does not expose node:test's mock.module API, so the test
    // uses the thin manifest-build dependency seam exported for this purpose.
    const captured = [];
    const originalDeps = {
      buildManifest: manifestBuildDeps.buildManifest,
      FileSystemSource: manifestBuildDeps.FileSystemSource,
      GitHubApiSource: manifestBuildDeps.GitHubApiSource,
    };

    manifestBuildDeps.GitHubApiSource = class GitHubApiSource {
      constructor(...args) {
        captured.push(args);
      }
    };
    manifestBuildDeps.buildManifest = async (source, options) => ({ source, options, authoredContent: {} });

    try {
      const manifest = await withApiEnv({
        KBX_GH_API_BASE: 'https://api.github.com',
        GITHUB_TOKEN: 'token-123',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));

      assert.equal(captured.length, 1);
      assert.deepStrictEqual(captured[0][0], { owner: 'octo', repo: 'demo', path: 'content', branch: 'main' });
      assert.equal(captured[0][1], 'full');
      assert.deepStrictEqual(captured[0][2], {
        VITE_GH_API_BASE: 'https://api.github.com',
        GITHUB_TOKEN: 'token-123',
      });
      assert.equal(manifest.options.generatedAt, undefined);
    } finally {
      manifestBuildDeps.buildManifest = originalDeps.buildManifest;
      manifestBuildDeps.FileSystemSource = originalDeps.FileSystemSource;
      manifestBuildDeps.GitHubApiSource = originalDeps.GitHubApiSource;
    }
  });

  it('supports unauthenticated and alternate API bases without forwarding GitHub credentials', async () => {
    const captured = [];
    const originalDeps = {
      buildManifest: manifestBuildDeps.buildManifest,
      GitHubApiSource: manifestBuildDeps.GitHubApiSource,
    };

    manifestBuildDeps.GitHubApiSource = class GitHubApiSource {
      constructor(...args) {
        captured.push(args);
      }
    };
    manifestBuildDeps.buildManifest = async (source, options) => ({ source, options, authoredContent: {} });

    try {
      await withApiEnv({}, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.equal(captured[0][2], undefined);

      await withApiEnv({
        KBEXPLORER_GH_API_BASE: 'http://localhost:3456/',
        GITHUB_TOKEN: 'github-token',
        GH_TOKEN: 'github-fallback',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[1][2], { VITE_GH_API_BASE: 'http://localhost:3456' });

      await withApiEnv({
        KBX_GH_API_BASE: 'https://github.example.com/api/v3',
        KBX_GH_TOKEN: 'enterprise-token',
        GITHUB_TOKEN: 'github-token',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[2][2], {
        VITE_GH_API_BASE: 'https://github.example.com/api/v3',
        GITHUB_TOKEN: 'enterprise-token',
      });

      await withApiEnv({
        KBX_GH_API_BASE: 'not a URL',
        GITHUB_TOKEN: 'github-token',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[3][2], { VITE_GH_API_BASE: 'not a URL' });

      await withApiEnv({
        KBX_GH_API_BASE: '',
        KBEXPLORER_GH_API_BASE: 'http://localhost:3456',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[4][2], { VITE_GH_API_BASE: 'http://localhost:3456' });

      await withApiEnv({
        KBX_GH_API_BASE: 'https://api.github.com/',
        KBX_GH_TOKEN: 'explicit-token',
        GITHUB_TOKEN: 'github-token',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[5][2], {
        VITE_GH_API_BASE: 'https://api.github.com',
        GITHUB_TOKEN: 'explicit-token',
      });

      await withApiEnv({
        GH_TOKEN: 'github-fallback',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[6][2], { GITHUB_TOKEN: 'github-fallback' });

      await withApiEnv({
        KBX_GH_API_BASE: 'https://api.github.com.evil.example///',
        KBEXPLORER_GH_API_BASE: 'https://api.github.com',
        GITHUB_TOKEN: 'github-token',
        GH_TOKEN: 'github-fallback',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[7][2], { VITE_GH_API_BASE: 'https://api.github.com.evil.example' });

      await withApiEnv({
        KBX_GH_API_BASE: 'https://api.github.com///',
        KBX_GH_TOKEN: '',
        GITHUB_TOKEN: 'github-token',
        GH_TOKEN: 'github-fallback',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[8][2], {
        VITE_GH_API_BASE: 'https://api.github.com',
        GITHUB_TOKEN: 'github-token',
      });

      await withApiEnv({
        KBX_GH_API_BASE: '',
        KBEXPLORER_GH_API_BASE: '',
        KBX_GH_TOKEN: 'explicit-token',
      }, () => buildRepoManifest('/tmp', { repo: 'octo/demo' }));
      assert.deepStrictEqual(captured[9][2], { GITHUB_TOKEN: 'explicit-token' });
    } finally {
      manifestBuildDeps.buildManifest = originalDeps.buildManifest;
      manifestBuildDeps.GitHubApiSource = originalDeps.GitHubApiSource;
    }
  });

  it('rejects slash-only API bases before constructing a GitHub source', async () => {
    const originalSource = manifestBuildDeps.GitHubApiSource;
    let sourceCalls = 0;
    manifestBuildDeps.GitHubApiSource = class GitHubApiSource {
      constructor() {
        sourceCalls++;
        throw new Error('GitHub source must not be constructed');
      }
    };

    try {
      for (const values of [
        { KBX_GH_API_BASE: '/' },
        { KBX_GH_API_BASE: '///', KBEXPLORER_GH_API_BASE: 'http://localhost:3456' },
        { KBEXPLORER_GH_API_BASE: '///' },
        { KBX_GH_API_BASE: '', KBEXPLORER_GH_API_BASE: '/' },
      ]) {
        await withApiEnv({
          ...values,
          KBX_GH_TOKEN: 'explicit-token',
          GITHUB_TOKEN: 'github-token',
          GH_TOKEN: 'github-fallback',
        }, async () => {
          for (const mode of ['repo', 'augment']) {
            await assert.rejects(
              buildRepoManifest('/tmp', { [mode]: 'octo/demo' }),
              /GitHub API base must not consist only of slashes/,
            );
          }
        });
      }
      assert.equal(sourceCalls, 0);
    } finally {
      manifestBuildDeps.GitHubApiSource = originalSource;
    }
  });

  it('wires hybrid augmentFrom with the requested branch', async () => {
    const githubCalls = [];
    const originalDeps = {
      buildManifest: manifestBuildDeps.buildManifest,
      FileSystemSource: manifestBuildDeps.FileSystemSource,
      GitHubApiSource: manifestBuildDeps.GitHubApiSource,
    };

    let augmentSource;
    manifestBuildDeps.FileSystemSource = class FileSystemSource {
      constructor(...args) {
        this.args = args;
      }
    };
    manifestBuildDeps.GitHubApiSource = class GitHubApiSource {
      constructor(...args) {
        augmentSource = this;
        githubCalls.push(args);
      }
    };
    manifestBuildDeps.buildManifest = async (source, options) => ({ source, options, authoredContent: {} });

    try {
      const manifest = await withApiEnv({
        KBEXPLORER_GH_API_BASE: 'http://localhost:3456',
        KBX_GH_TOKEN: 'token-456',
        GH_TOKEN: 'github-token',
      }, () => buildRepoManifest('/tmp', { augment: 'octo/demo', branch: 'release' }));

      assert.equal(githubCalls.length, 1);
      assert.deepStrictEqual(githubCalls[0][0], { owner: 'octo', repo: 'demo', path: 'content', branch: 'release' });
      assert.equal(githubCalls[0][1], 'full');
      assert.deepStrictEqual(githubCalls[0][2], {
        VITE_GH_API_BASE: 'http://localhost:3456',
        GITHUB_TOKEN: 'token-456',
      });
      assert.equal(manifest.options.augmentFrom, augmentSource);
    } finally {
      manifestBuildDeps.buildManifest = originalDeps.buildManifest;
      manifestBuildDeps.FileSystemSource = originalDeps.FileSystemSource;
      manifestBuildDeps.GitHubApiSource = originalDeps.GitHubApiSource;
    }
  });

  it('rejects malformed repository identifiers in remote and augment modes', async () => {
    for (const repo of ['owner', '/repo', 'owner/']) {
      await assert.rejects(buildRepoManifest('/tmp', { repo }), /repo must be in owner\/name form/);
      await assert.rejects(buildRepoManifest('/tmp', { augment: repo }), /augment must be in owner\/name form/);
    }
  });
});

describe('access rules', () => {
  const RULES = `title: Demo
access:
  rules:
    - what: docs
      who: everyone
    - path: content/internal/**
      who: collaborators
`;

  async function withSite(config, fn) {
    const root = mkdtempSync(join(tmpdir(), 'kbx-rules-'));
    const write = (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    write('content/config.yaml', config);
    write('content/open.md', '---\nid: open\ntitle: Open\n---\nPublic.\n');
    write('content/internal/plan.md', '---\nid: plan\ntitle: Plan\n---\nPHRASE-THAT-MUST-NOT-SHIP\n');
    write('.github/workflows/ci.yml', 'on: push\n');
    const warn = console.warn;
    console.warn = () => {};
    try {
      return await fn(root);
    } finally {
      console.warn = warn;
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('leaves restricted documents out of a local build and the graph behind search', () =>
    withSite(RULES, async (root) => {
      const manifest = await buildRepoManifest(root, { repositoryIsPublic: true });
      assert.deepStrictEqual(Object.keys(manifest.authoredContent), ['content/open.md']);
      assert.doesNotMatch(JSON.stringify(manifest), /PHRASE-THAT|internal/);

      const graph = await buildEngineGraph(root);
      const ids = graph.nodes.map((node) => node.id);
      assert.ok(ids.includes('open'));
      assert.ok(!ids.includes('plan'));
    }));

  it('rebuilds the same manifest for --check when it knows the visibility', () =>
    withSite(RULES, async (root) => {
      const onDisk = await buildRepoManifest(root, { repositoryIsPublic: true });
      assert.deepStrictEqual(diffManifests(onDisk, await buildRepoManifest(root, { repositoryIsPublic: true })), []);
      assert.deepStrictEqual(
        diffManifests(onDisk, await buildRepoManifest(root)).map((drift) => drift.field),
        ['structuralFiles'],
      );
    }));

  it('stops on a rule it cannot read', () =>
    withSite(RULES.replace('collaborators', 'staff'), async (root) => {
      await assert.rejects(buildRepoManifest(root), /rule 2 "who"/);
      await assert.rejects(buildEngineGraph(root), /rule 2 "who"/);
    }));
});
