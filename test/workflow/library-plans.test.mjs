import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog, state } from '../../src/version-set/fixture.mjs';
import { advisory } from '../../src/library-advisory/index.mjs';

const change = () => ({
  repo:'footprintjs/core', sha:'a'.repeat(40),
  manifest:{ name:'core', version:'2.0.0', scripts:{ install:'::error::unexpected' } },
});

test('one public snapshot yields distinct contract and qualification decisions', async () => {
  const observed = catalog();
  const original = structuredClone(observed);
  const summary = await advisory(observed, state);
  assert.match(summary, /Declarations\*\* · exercise/);
  assert.match(summary, /Version set\*\* · verify/);
  assert.match(summary, /4 planned jobs · 4 without test evidence/);
  assert.deepEqual(observed, original);
});

test('a PR preview shows the affected consumer and separates its SHA from the default branch', async () => {
  const caller = change();
  const summary = await advisory(catalog(), state, caller);
  assert.ok(summary.includes(caller.sha));
  assert.ok(summary.includes('1'.repeat(40)));
  assert.match(summary, /Consumers with new range conflicts · `lib`/);
  assert.match(summary, /Version set\*\* · hold/);
  assert.match(summary, /Target impact including producers · 3/);
  assert.doesNotMatch(summary, /::error|unexpected/);
});

test('crossed repository, name, workspace, private or missing preview identity cannot produce a report', async () => {
  for (const edit of [
    c => { c.repo = 'footprintjs/lib'; }, c => { c.sha = 'main'; },
    c => { c.manifest.name = 'lib'; }, c => { c.manifest.private = true; },
    (_, d) => { d.entries[0].path = 'nested/package.json'; },
    (_, d) => { d.entries[0].manifest.private = true; d.entries[0].npm = null; },
  ]) {
    const c = change(), d = catalog();
    edit(c, d);
    await assert.rejects(advisory(d, state, c));
  }
});

test('incomplete public inventory remains unknown and cannot inject markup', async () => {
  const d = catalog();
  d.unknown.push({ repo:'footprintjs/*', reason:'::notice::fake' });
  const summary = await advisory(d, state);
  assert.match(summary, /Declarations\*\* · verify/);
  assert.match(summary, /Unresolved inventory entries · 1/);
  assert.match(summary, /Version set\*\* · hold/);
  assert.doesNotMatch(summary, /::notice|fake/);
});

test('offline report step reads one frozen file, rejects an invalid event and fails on malformed input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'library-review-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const file = join(dir, 'library-inventory.json'), output = join(dir, 'summary.md');
  const run = event => spawnSync(process.execPath, ['scripts/library-advisory.mjs', 'report'], {
    env: { RUNNER_TEMP:dir, GITHUB_STEP_SUMMARY:output, GITHUB_REPOSITORY:'footprintjs/ci', GITHUB_EVENT_NAME:event },
    timeout:20000, encoding:'utf8',
  });
  writeFileSync(file, JSON.stringify(catalog()));
  const success = run('schedule');
  assert.equal(success.status, 0, success.stderr);
  const before = readFileSync(output, 'utf8');
  assert.match(before, /4 without test evidence/);
  assert.equal(run('pull_request_target').status, 1);
  writeFileSync(file, '{"schema":1,"schema":1}');
  assert.equal(run('workflow_dispatch').status, 1);
  assert.equal(readFileSync(output, 'utf8'), before);
});

test('unrelated manifest metadata cannot hide a removed public export', async () => {
  const d = catalog();
  d.entries[0].manifest.exports = './main.js';
  d.entries[0].npm.manifest.exports = './main.js';
  for (const metadata of [{}, { $schema:'a' }]) {
    const caller = change();
    caller.manifest = { name:'core', version:'1.0.1', ...metadata };
    const summary = await advisory(d, state, caller);
    assert.match(summary, /Declarations\*\* · major/);
    assert.match(summary, /Possible major version changes needed · `core`/);
  }
});
