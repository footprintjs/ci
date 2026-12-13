import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { capture } from '../../src/compatibility/catalog.mjs';
import { plan, summary } from '../../src/compatibility/report.mjs';

const base = { name: 'engine', version: '14.10.1', peerDependencies: { reader: '^2.3.1 || ^3.1.0' } };
const changed = { ...base, peerDependencies: { reader: '^3.1.0' } };
const entry = (m, privateFlag = true) => ({
  repo: 'footprintjs/' + m.name, path: 'package.json', sha: 'a'.repeat(40),
  manifest: { version: '1.0.0', private: privateFlag, ...m },
});
const app = (name, spec, other = {}) => entry({ name, dependencies: { engine: '^14', reader: spec }, ...other });
const catalog = (...entries) => capture({
  inventory: async () => ({ entries: [entry(base, false), ...entries], unknown: [], skipped: [] }),
  latest: async row => { assert.equal(row.manifest.private, false); return { manifest: base }; },
});

test('one peer change groups direct consumers once, separating stale pins and indirect users', async () => {
  const data = await catalog(app('lens', '^2.3.2', { devDependencies: { reader: '2.3.2' } }),
    app('compatible', '^3.1.0'), app('old', '^1'), app('local', 'file:../reader'),
    entry({ name: 'client', dependencies: { lens: '^1' } }));
  const report = plan(data, { candidate: changed });
  const [engine] = report.packages;
  assert.equal(engine.majorNeeded, true);
  assert.deepEqual(engine.newlyAffected, ['lens']);
  assert.equal(engine.direct.find(d => d.name === 'old').conflicts[0].previous, 'conflict');
  assert.equal(engine.direct.find(d => d.name === 'local').unknown.length, 1);
  assert.deepEqual(engine.indirect.map(d => d.name), ['client']);
  assert.equal(summary(report).split('reader needs').length, 2);
  assert.equal(report.authorized, false);
});

test('a projected major preserves the actual package version, aliases and cycles', async () => {
  const data = await catalog(entry({ name: 'alias', optionalDependencies: { alt: 'npm:engine@^14', nested: '^1' } }),
    entry({ name: 'nested', dependencies: { alias: '^1' } }));
  const [row] = plan(data, { candidate: changed, target: '15.0.0' }).packages;
  assert.equal(row.majorNeeded, false);
  assert.equal(row.breaking, true);
  assert.deepEqual(row.newlyAffected, ['alias']);
  assert.equal(row.direct[0].conflicts[0].field, 'optionalDependencies.alt');
  assert.equal(row.indirect.length, 1);
  assert.equal(changed.version, '14.10.1');
});

test('unpublished, missing, crossed and ambiguous inputs cannot give a release verdict', async () => {
  const data = await catalog();
  assert.throws(() => plan(data, { candidate: changed, name: 'other' }));
  assert.throws(() => plan(data, { name: 'engine', target: 'latest' }));
  assert.throws(() => plan({ ...data, entries: data.entries.concat(data.entries) }, { name: 'engine' }));
  data.entries[0].npm = { manifest: { ...base, name: 'other' } };
  assert.throws(() => plan(data));
  data.entries[0].npm = { unknown: 'unavailable' };
  assert.equal(plan(data).packages[0].changes[0].kind, 'unknown');
});

test('offline CLI reads only the two supplied files and keeps a breaking result in strict mode', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'snapshot.json'), path = join(dir, 'package.json');
  writeFileSync(input, JSON.stringify(await catalog(app('user', '^2.3.2'))));
  const run = () => spawnSync(process.execPath, [
    fileURLToPath(new URL('../../scripts/compatibility.mjs', import.meta.url)), '--offline', input,
    '--candidate', path, '--json', '--strict',
  ], { encoding: 'utf8', env: { PATH: '' } });
  writeFileSync(path, JSON.stringify(base));
  assert.equal(run().status, 0);
  writeFileSync(path, JSON.stringify(changed));
  const refusal = run();
  assert.equal(refusal.status, 2);
  assert.deepEqual(JSON.parse(refusal.stdout).packages[0].newlyAffected, ['user']);
  writeFileSync(path, '{"name":"engine","name":"other"}');
  assert.equal(run().status, 1);
});

test('range overlap needs a version witness and a matching peer identity', async () => {
  const data = await catalog(app('gap', '>=2 <3.1.1'), app('alias', 'npm:different@^3'));
  const candidate = { ...changed, peerDependencies: { reader: '>3.1.0 <4' } };
  const [row] = plan(data, { candidate }).packages;
  for (const direct of row.direct) assert.ok(direct.unknown.length || direct.conflicts.length);
});

test('a snapshot refuses mixed workspace heads and repeated identities', async () => {
  const data = await catalog(app('app', '^3'));
  data.entries.push({ ...data.entries[1], path: 'sub/package.json', sha: 'f'.repeat(40),
    manifest: { ...data.entries[1].manifest, name: 'sub' } });
  assert.throws(() => plan(data));
  data.entries[2].sha = data.entries[1].sha;
  assert.doesNotThrow(() => plan(data));
  data.entries[2].path = data.entries[1].path;
  assert.throws(() => plan(data));
});

test('a branch-only export does not require a second major and old exclusions stay visible', async () => {
  const data = await catalog(app('older', '^2', { dependencies: { engine: '^13', reader: '^2' } }));
  data.entries[0].manifest = { ...base, version: '15.0.0', exports: { './extra': './extra.js' } };
  const [row] = plan(data, { candidate: { ...changed, version: '15.0.0' } }).packages;
  assert.equal(row.majorNeeded, false);
  assert.equal(row.newlyAffected.length, 0);
  assert.deepEqual(row.newConflictRows, ['older']);
  assert.ok(row.changes.some(c => c.source === 'branch' && c.kind === 'breaking'));
});

test('the recorded next step distinguishes present gaps, changes and retained failures', async () => {
  const { runComparison } = await import('../../src/compatibility/run.mjs');
  for (const [next, input, options] of [
    ['major', await catalog(), { candidate: changed }],
    ['review', await catalog(), { candidate: changed, target: '15.0.0' }],
    ['verify', await catalog(app('linked', 'file:../reader')), {}],
    ['existing', await catalog(app('old', '^1')), {}],
    ['exercise', await catalog(app('current', '^3.1.0')), {}],
  ]) {
    const report = await runComparison(input, options);
    assert.equal(report.authorized, false);
    assert.equal(report.chart.facts.next, next);
    assert.equal(report.chart.decisions.length, 1);
    assert.ok(report.chart.runId);
  }
});

test('private consumers and contradictory receipts cannot establish a producer baseline', async () => {
  const data = await catalog(app('private-consumer', '^2'));
  assert.throws(() => plan(data, { name: 'private-consumer' }));
  assert.throws(() => plan(data, { candidate: { ...changed, private: true } }));
  data.entries[0].npm.unknown = 'unverified';
  assert.throws(() => plan(data, { name: 'engine' }));
});
