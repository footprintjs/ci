import test from 'node:test';
import assert from 'node:assert/strict';
import { state, catalog, receipt, upgrade, row } from './fixture.mjs';
import { evaluate } from './run.mjs';

const first = () => evaluate(catalog(), state, { read: receipt });
test('new proposal, targeted patch, no-op and rollback require matching evidence', async () => {
  const a = await first();
  assert.equal(a.report.next, 'propose');
  assert.equal(a.report.authorized, false);
  assert.equal(a.record.complete, true);
  assert.equal(a.proposal.current.id, a.report.id);
  const unchanged = await evaluate(catalog(), a.proposal);
  assert.equal(unchanged.report.next, 'unchanged');
  assert.equal(unchanged.report.jobs.length, 0);
  assert.equal(unchanged.proposal, null);
  const b = await evaluate(catalog(upgrade('core','1.1.0')), a.proposal, { read: receipt });
  assert.deepEqual(b.report.jobs.map(j => j.name), ['core','lib','view']);
  assert.deepEqual(b.proposal.previous, a.proposal.current);
  const wrong = await evaluate(catalog(), b.proposal, { read: receipt });
  assert.equal(wrong.report.next, 'hold');
  const pending = await evaluate(catalog(), b.proposal, { rollback: true });
  assert.equal(pending.report.next, 'verify');
  assert.notEqual(pending.report.jobs[0].job, a.report.jobs[0].job);
  const c = await evaluate(catalog(), b.proposal, { rollback: true, read: receipt });
  assert.equal(c.report.next, 'rollback');
  assert.equal(c.proposal.current.id, a.proposal.current.id);
  assert.equal(c.proposal.previous.id, b.proposal.current.id);
  await assert.rejects(evaluate(catalog(upgrade('core','1.2.0')), b.proposal, { rollback: true }));
});

test('missing and failed results stay separate, with no new version file', async () => {
  const x = await evaluate(catalog(), state, { read: j => {
    if (j.name === 'other') return;
    const r = receipt(j);
    if (j.name === 'lib') r.runs[0].checks.suite = 'fail';
    return r;
  } });
  assert.equal(x.report.next, 'failed');
  assert.equal(x.report.outcomes.find(o => o.name === 'other').status, 'unknown');
  assert.equal(x.proposal, null);
  assert.equal(x.record.snapshot.sharedState.failures, 1);
});

test('a prerelease gets its own result and never a stable file', async () => {
  const c = catalog();
  c.entries[3] = upgrade('other','1.1.0-rc.1');
  const x = await evaluate(c, state, { read: receipt });
  assert.equal(x.report.next, 'candidate');
  assert.equal(x.proposal, null);
});

test('no secrets from a nonstandard link leak into output or permit promotion', async () => {
  const c = catalog();
  c.entries[2].manifest.dependencies.lib = 'https://secret.example/x';
  const x = await evaluate(c, state);
  assert.equal(x.report.next, 'hold');
  assert.equal(JSON.stringify(x).includes('secret.example'), false);
  assert.equal(x.proposal, null);
});

test('rollback after adding a member rechecks the earlier scope without losing it', async () => {
  const a = await first();
  const c = catalog();
  c.entries.push(upgrade('added','1.0.0'));
  const b = await evaluate(c, a.proposal, { read:receipt });
  assert.equal(b.report.next, 'propose');
  assert.deepEqual(b.report.changed, ['added']);
  assert.equal((await evaluate(catalog(), b.proposal)).report.next, 'hold');
  const result = await evaluate(catalog(), b.proposal, { rollback:true, read:receipt });
  assert.equal(result.report.next, 'rollback');
  assert.equal(result.report.jobs.length, 4);
  assert.equal(result.proposal.current.id, a.proposal.current.id);
});

test('a joint cycle can qualify when its exact return edges are present in each lock', async () => {
  const input = catalog(row('core','1.0.0',{dependencies:{lib:'^1'}}));
  const result = await evaluate(input, { ...state, roots:['core'] }, { read: receipt });
  assert.deepEqual(result.report.graph.waves,[['core','lib']]);
  assert.deepEqual(result.report.outcomes.map(o => o.status), ['pass','pass']);
  assert.equal(result.report.next,'propose');
});
