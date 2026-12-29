import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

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

describe('buildRepoManifest remote wiring', () => {
  it('passes the full preset and token env to GitHubApiSource', async () => {
    // This Node runtime does not expose node:test's mock.module API, so the test
    // uses the thin manifest-build dependency seam exported for this purpose.
    const mod = await import(new URL('../../src/lib/manifest-build.ts?test=' + Date.now(), import.meta.url).href);
    const { buildRepoManifest, manifestBuildDeps } = mod;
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
    const mod = await import(new URL('../../src/lib/manifest-build.ts?test=' + Date.now(), import.meta.url).href);
    const { buildRepoManifest, manifestBuildDeps } = mod;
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
    } finally {
      manifestBuildDeps.buildManifest = originalDeps.buildManifest;
      manifestBuildDeps.GitHubApiSource = originalDeps.GitHubApiSource;
    }
  });

  it('wires hybrid augmentFrom with the requested branch', async () => {
    const mod = await import(new URL('../../src/lib/manifest-build.ts?test=' + Date.now(), import.meta.url).href);
    const { buildRepoManifest, manifestBuildDeps } = mod;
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
});
