import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, state, receipt } from '../fixture.mjs';
import { selection } from '../selection/index.mjs';
import { examine } from './index.mjs';

const view = selection(catalog(), state).jobs.find(j => j.name === 'view');
test('the lock includes the reachable indirect core and both runtime records', () => {
  assert.deepEqual(view.expected.map(m => m.name), ['core','lib']);
  assert.equal(examine(view, receipt(view)).status, 'pass');
  assert.equal(examine(view, undefined).status, 'unknown');
});

test('no crossed, stale, duplicate, incomplete or edited evidence becomes a pass', () => {
  for (const change of [
    x => { x.job = '0'.repeat(64); },
    x => { x.sha = 'f'.repeat(40); },
    x => { x.runs[0].node = '24.21.0'; },
    x => { x.runs.pop(); },
    x => { x.runs[0].checks.integration = 'skipped'; },
    x => { x.runs[0].lockSha256 = 'f'.repeat(64); },
    x => { x.runs[0].logSha256 = ''; },
    x => { x.lock.packages['node_modules/core'].version = '2.0.1'; },
    x => { x.runs[0].checks.install = true; },
  ]) {
    const data = receipt(view);
    change(data);
    assert.equal(examine(view, data).status, 'unknown');
  }
});

test('a failed integration is attributable to one job and runtime', () => {
  const data = receipt(view);
  data.runs[1].checks.integration = 'fail';
  const result = examine(view, data);
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.failures, [{ node:'24.21.0', check:'integration' }]);
});

test('checks must run in the supported Node range even for indirect providers', () => {
  const c = catalog();
  c.entries[0].manifest.engines = c.entries[0].npm.manifest.engines = {node:'>=26'};
  const job = selection(c, state).jobs.find(j => j.name === 'view');
  assert.equal(examine(job, receipt(job)).status, 'unknown');
});

test('an incomplete second runtime cannot hide an observed failure', () => {
  const r = receipt(view);
  r.runs[0].checks.suite = 'fail';
  r.runs[1].checks.integration = 'skipped';
  assert.equal(examine(view,r).status,'fail');
});

test('untrusted partial results cannot put arbitrary values in the output', () => {
  const r = receipt(view);
  r.runs[0].checks.suite = 'fail';
  r.runs[1].checks.integration = { secret:'hidden value' };
  const result = examine(view,r);
  assert.equal(result.status,'fail');
  assert.doesNotMatch(JSON.stringify(result),/hidden value/);
});

test('engine declarations must be valid when present', () => {
  for (const engines of [{node:null}, 'broken', ['unknown']]) {
    const c = catalog();
    c.entries[0].manifest.engines = c.entries[0].npm.manifest.engines = engines;
    const job = selection(c, state).jobs.find(j => j.name === 'view');
    assert.equal(examine(job, receipt(job)).status, 'unknown');
  }
});
