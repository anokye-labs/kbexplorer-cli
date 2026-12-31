import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { it } from 'node:test';

// Capture the arguments that reach npx without downloading Vite or starting a server.
function runWithNpx(t, command, args) {
  const host = realpathSync(mkdtempSync(join(tmpdir(), 'My Docs ')));
  t.after(() => rmSync(host, { recursive: true, force: true }));
  const app = join(host, '.kbx');
  mkdirSync(join(app, 'scripts'), { recursive: true });
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(app, 'scripts', 'generate-manifest.js'), '');
  const capture = "require('node:fs').writeFileSync('argv.json', JSON.stringify(process.argv.slice(2)))";
  if (process.platform === 'win32') {
    writeFileSync(join(host, 'capture.cjs'), capture);
    writeFileSync(join(host, 'npx.cmd'), '@node "%~dp0capture.cjs" %*\r\n');
  } else {
    writeFileSync(join(host, 'npx'), '#!/usr/bin/env node\n' + capture, { mode: 0o755 });
  }
  const url = new URL(`../../src/commands/${command}.ts`, import.meta.url);
  execFileSync(process.execPath, [
    '--experimental-strip-types', '--input-type=module', '--eval',
    `import run from ${JSON.stringify(url.href)}; await run(process.argv.slice(1));`,
    '--', ...args,
  ], {
    cwd: host,
    env: { ...process.env, PATH: host + delimiter + process.env.PATH },
  });
  return { host, argv: JSON.parse(readFileSync(join(app, 'argv.json'), 'utf8')) };
}

it('build preserves the output directory and base path as single arguments', (t) => {
  const { host, argv } = runWithNpx(t, 'build', ['--base', '/My Docs/']);
  assert.deepEqual(argv, ['vite', 'build', '--outDir', join(host, 'dist', 'kb'), '--emptyOutDir', '--base', '/My Docs/']);
});

it('dev preserves spaces in forwarded Vite options', (t) => {
  const { argv } = runWithNpx(t, 'dev', ['--no-watch', '--config', 'my config.ts']);
  assert.deepEqual(argv, ['vite', '--open', '--config', 'my config.ts']);
});
