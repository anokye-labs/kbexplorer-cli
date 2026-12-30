import { spawnSync } from 'node:child_process';

import { loadRuntimeConfig, resolveRuntime, RUNTIME_ENV } from '../runtime-config.ts';
import { isAdapterAvailable, resolveBinary } from '../copilot-runtime.ts';

type DoctorStatus = 'pass' | 'warn' | 'fail';
type RuntimeConfig = NonNullable<ReturnType<typeof loadRuntimeConfig>>;
type ResolvedAdapter = ReturnType<typeof resolveRuntime>;

interface DoctorCheck {
  id: string;
  status: DoctorStatus;
  message: string;
}

function pass(id: string, message: string): DoctorCheck { return { id, status: 'pass', message }; }
function warn(id: string, message: string): DoctorCheck { return { id, status: 'warn', message }; }
function fail(id: string, message: string): DoctorCheck { return { id, status: 'fail', message }; }

function resolveRuntimeSource(
  flag: string | null | undefined,
  config: RuntimeConfig | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { source: string; adapterName: string } {
  if (flag != null && flag !== '') {
    return { source: `--runtime flag (${flag})`, adapterName: flag };
  }
  if (config != null) {
    return { source: `.kbx.json runtime block (agent: "${config.agent}")`, adapterName: config.agent };
  }
  const envVal = env[RUNTIME_ENV];
  if (envVal != null && envVal !== '') {
    return { source: `${RUNTIME_ENV} env var (${envVal})`, adapterName: envVal };
  }
  return { source: 'default', adapterName: 'copilot' };
}

function checkBinaryVersion(
  binary: string,
  { spawnSync: spawnSyncImpl = spawnSync }: { spawnSync?: typeof spawnSync } = {},
): DoctorCheck {
  const id = 'runtime.available';
  try {
    const res = spawnSyncImpl(binary, ['--version'], {
      encoding: 'utf-8',
      timeout: 5000,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.status != null && res.status !== 0) {
      return warn(id, `Binary "${binary}" found, but --version exited with code ${res.status}`);
    }
    if (res.error || res.status == null) return warn(id, `Could not verify "${binary}" with --version`);
    const text = (res.stdout || res.stderr || '').trim();
    const version = text.split(/\r?\n/)[0].slice(0, 80);
    return pass(id, `Binary available${version ? `: ${version}` : ''}`);
  } catch {
    return warn(id, `Could not verify "${binary}" with --version`);
  }
}

export function checkRuntime({
  flag,
  config,
  env,
  spawnSync: spawnSyncImpl = spawnSync,
}: {
  flag?: string | null;
  config?: RuntimeConfig | null;
  env?: NodeJS.ProcessEnv;
  spawnSync?: typeof spawnSync;
}) {
  const checks: DoctorCheck[] = [];

  let adapter: ResolvedAdapter | null;
  try {
    adapter = resolveRuntime({ flag, config, env });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    checks.push(fail('runtime.resolve', `Failed to resolve runtime adapter: ${message}`));
    return { checks, adapter: null, config };
  }

  const { source, adapterName } = resolveRuntimeSource(flag, config, env);
  checks.push(pass('runtime.selected', `Adapter: ${adapterName} (source: ${source})`));

  const envMap = env ?? process.env;
  const binaryEnvVar = adapter.binaryEnv;
  const binary = resolveBinary({
    env: envMap,
    envVar: binaryEnvVar,
    defaultBinary: adapter.defaultBinary || adapter.name,
  });
  const overrideNote = binaryEnvVar && envMap[binaryEnvVar]
    ? ` (overridden via ${binaryEnvVar}=${envMap[binaryEnvVar]})`
    : '';
  checks.push(pass('runtime.binary', `Configured binary: ${binary}${overrideNote}`));

  const available = isAdapterAvailable(adapter, { env: envMap, spawnSync: spawnSyncImpl });
  if (available) {
    checks.push(checkBinaryVersion(binary, { spawnSync: spawnSyncImpl }));
  } else if (adapterName === 'custom') {
    checks.push(warn('runtime.available', `Custom adapter binary "${binary}" not found on PATH — ensure it is installed`));
  } else {
    const installUrl = adapter.installUrl ?? null;
    checks.push(
      fail(
        'runtime.available',
        `Binary "${binary}" not found on PATH` + (installUrl ? ` — install from ${installUrl}` : ''),
      ),
    );
  }

  if (adapterName === 'custom') {
    checks.push(warn('runtime.custom', 'Custom adapter selected — MCP server detection is not possible'));
  }

  return { checks, adapter, config };
}

export { loadRuntimeConfig };
