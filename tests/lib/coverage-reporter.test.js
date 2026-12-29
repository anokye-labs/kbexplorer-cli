import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import coverageReporter from '../../scripts/coverage-reporter.js';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

async function checkEvents(events) {
  for await (const _ of coverageReporter(events)) {
    // The reporter checks coverage without producing output.
  }
}

test('branch coverage gate compares exact counts at the 81.1% boundary', async () => {
  const coverage = (coveredBranchCount, totalBranchCount) => [{
    type: 'test:coverage',
    data: { summary: { totals: { coveredBranchCount, totalBranchCount } } },
  }];
  await checkEvents(coverage(811, 1000));
  await checkEvents(coverage(812, 1000));
  await assert.rejects(checkEvents(coverage(810, 1000)), /branch coverage.*81\.1%/);
  await assert.rejects(checkEvents(coverage(0, 0)), /branch coverage/i);
  await assert.rejects(checkEvents(coverage(undefined, 100)), /branch coverage/i);
  await assert.rejects(checkEvents([]), /coverage report/i);
});

test('npm coverage runs the fractional branch coverage reporter', () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.match(scripts.coverage, /--test-reporter=\.\/scripts\/coverage-reporter\.js/);
});

test('coverage reporter loads from a file URL and enforces the branch gate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kbx-coverage #-'));
  try {
    const source = join(dir, 'source.cjs');
    const fixture = join(dir, 'fixture.cjs');
    const reporter = join(dir, 'coverage-reporter.mjs');
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    copyFileSync(join(ROOT, 'scripts', 'coverage-reporter.js'), reporter);
    writeFileSync(source, 'module.exports = (value) => value ? 1 : 0;\n');
    writeFileSync(fixture, "require('node:test')('fixture', () => require('./source.cjs')(true));\n");
    const args = [
      '--test', '--experimental-test-coverage',
      `--test-coverage-include=${source}`,
      `--test-reporter=${pathToFileURL(reporter).href}`,
      fixture,
    ];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /branch coverage.*81\.1%/);
    writeFileSync(source, 'module.exports = () => 1;\n');
    const passingResult = spawnSync(process.execPath, args, { encoding: 'utf8', env });
    assert.equal(passingResult.status, 0, passingResult.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
