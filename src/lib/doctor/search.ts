import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  buildLexicalIndex,
  canonicalStringify,
  checkDrift,
  readArtifacts,
  readLexicalArtifacts,
} from '@anokye-labs/kbexplorer-search';
import { buildEngineGraph } from '../engine-graph-builder.ts';
import { readSourceRecord } from '../source.ts';
import { buildProjectionMetadata } from '../../commands/search-index.ts';

type Check = { id: string; status: 'pass' | 'warn'; message: string };
type SearchConfig = {
  embedding?: { provider?: unknown; model?: unknown };
  artifacts?: { dir?: unknown };
  service?: { url?: unknown };
};

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 5000;

async function probeProvider(provider: string, model: string, env: NodeJS.ProcessEnv): Promise<void> {
  const script = `
    const { getProvider } = await import(${JSON.stringify(import.meta.resolve('@anokye-labs/kbexplorer-search'))});
    const provider = getProvider(process.argv[1], { model: process.argv[2] });
    if (process.argv[1] !== 'lexical') await provider.embed(['search readiness']);
  `;
  await execFileAsync(process.execPath, ['--input-type=module', '-e', script, '--', provider, model], {
    env, timeout: TIMEOUT_MS, windowsHide: true,
  });
}

export async function checkSearch({ cwd, env, offline }: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  offline: boolean;
}): Promise<Check[]> {
  const config = readSourceRecord(cwd)?.search;
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return [{ id: 'search.config', status: 'warn', message: 'Search is not configured (optional).' }];
  }

  const search = config as SearchConfig;
  const dir = typeof search.artifacts?.dir === 'string' && search.artifacts.dir
    ? search.artifacts.dir : '.search';
  const artifactDir = resolve(cwd, dir);
  const provider = typeof search.embedding?.provider === 'string' && search.embedding.provider || 'openai';
  const lexicalConfigured = provider === 'lexical';
  const checks: Check[] = [{ id: 'search.config', status: 'pass', message: 'Search is configured.' }];
  let artifactModel: unknown;

  try {
    const artifact = readArtifacts(artifactDir);
    if (!artifact) {
      const command = lexicalConfigured ? 'kbx search-index --provider lexical' : 'kbx search-index';
      checks.push({ id: 'search.artifacts', status: 'warn', message: `Search artifacts missing in ${dir}; run \`${command}\`.` });
    } else {
      artifactModel = artifact.meta.model;
      const lexicalRequired = artifact.meta.providerType === 'lexical';
      const providerMatches = lexicalConfigured === lexicalRequired;
      let lexicalIndexFresh = true;
      if (lexicalRequired) {
        try {
          const lexicalArtifact = readLexicalArtifacts(artifactDir);
          if (!lexicalArtifact) {
            lexicalIndexFresh = false;
            checks.push({ id: 'search.artifacts', status: 'warn', message: `Lexical search index missing in ${dir}; run \`kbx search-index${lexicalConfigured ? ' --provider lexical' : ''}\`.` });
          } else {
            const index = lexicalArtifact.index;
            lexicalIndexFresh = Number.isFinite(index.k1)
              && Number.isFinite(index.b)
              && canonicalStringify(index) === canonicalStringify(buildLexicalIndex(artifact.units, {
                k1: index.k1,
                b: index.b,
              }));
            checks.push({ id: 'search.artifacts', status: 'pass', message: `Search artifacts found in ${dir}.` });
          }
        } catch {
          lexicalIndexFresh = false;
          checks.push({ id: 'search.artifacts', status: 'warn', message: `Lexical search index in ${dir} is unreadable; run \`kbx search-index${lexicalConfigured ? ' --provider lexical' : ''}\`.` });
        }
      } else {
        checks.push({ id: 'search.artifacts', status: 'pass', message: `Search artifacts found in ${dir}.` });
      }
      try {
        const graph = await buildEngineGraph(cwd);
        const projection = buildProjectionMetadata(graph);
        const meta = artifact.meta as typeof artifact.meta & { engineNodeIdSetHash?: string; projection?: unknown };
        const fresh = checkDrift(artifactDir, graph).fresh
          && meta.engineNodeIdSetHash === projection.engineNodeIdSetHash
          && JSON.stringify(meta.projection ?? null) === JSON.stringify(projection.projection)
          && lexicalIndexFresh
          && providerMatches;
        checks.push(fresh
          ? { id: 'search.freshness', status: 'pass', message: 'Search artifacts are up to date.' }
          : {
            id: 'search.freshness',
            status: 'warn',
            message: `Search artifacts are ${providerMatches ? 'stale' : 'incompatible with the configured provider'}; run \`kbx search-index${lexicalConfigured ? ' --provider lexical' : ''}\`.`,
          });
      } catch {
        checks.push({ id: 'search.freshness', status: 'warn', message: 'Could not verify search artifact freshness; run `kbx search-index --check`.' });
      }
    }
  } catch {
    checks.push({ id: 'search.artifacts', status: 'warn', message: `Search artifacts in ${dir} are unreadable; run \`kbx search-index${lexicalConfigured ? ' --provider lexical' : ''}\`.` });
  }

  const model = (typeof search.embedding?.model === 'string' && search.embedding.model)
    || (typeof artifactModel === 'string' && artifactModel)
    || 'text-embedding-3-small';
  if (offline) {
    checks.push({ id: 'search.provider', status: 'warn', message: 'Embedding provider check skipped in offline mode.' });
  } else {
    try {
      await probeProvider(provider, model, env);
      checks.push({ id: 'search.provider', status: 'pass', message: `Embedding provider ${provider} is accessible.` });
    } catch {
      checks.push({ id: 'search.provider', status: 'warn', message: `Embedding provider ${provider} is unavailable; check its configuration and credentials.` });
    }
  }

  if (search.service?.url !== undefined) {
    if (offline) {
      checks.push({ id: 'search.service', status: 'warn', message: 'Search service check skipped in offline mode.' });
    } else {
      try {
        if (typeof search.service.url !== 'string') throw new Error('Invalid URL');
        const url = new URL(search.service.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL');
        url.pathname = `${url.pathname.replace(/\/+$/, '')}/health`;
        const response = await fetch(url, {
          signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
        });
        if (!response.ok) throw new Error('Unhealthy service');
        const health: unknown = await response.json();
        if (!health || typeof health !== 'object' || !('status' in health) || health.status !== 'ok') throw new Error('Unhealthy service');
        checks.push({ id: 'search.service', status: 'pass', message: 'Search service is reachable.' });
      } catch {
        checks.push({ id: 'search.service', status: 'warn', message: 'Search service is unavailable; check its URL and status.' });
      }
    }
  }

  return checks;
}
