import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { state, catalog, receipt } from '../fixture.mjs';
import { selection } from '../selection/index.mjs';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sets-test-'));
  t.after(() => rmSync(dir, { force:true, recursive:true }));
  const save = (file,data) => writeFileSync(join(dir,file), typeof data === 'string' ? data : JSON.stringify(data));
  const read = file => JSON.parse(readFileSync(join(dir,file)));
  const run = (folder,...extra) => spawnSync(process.execPath, ['scripts/version-sets.mjs',
    '--set', join(dir,'state'), '--offline', join(dir,'data'), '--out', join(dir,folder), ...extra],
  { encoding:'utf8', timeout: 8000 });
  const input = catalog();
  save('state',state);
  save('data',input);
  return { dir, save, read, run, jobs:selection(input,state).jobs };
}

test('collect once, ingest local job files and preserve the original reviewed set', t => {
  const { dir, save, read, run, jobs } = setup(t);
  const first = run('pending');
  assert.equal(first.status, 2, first.stderr);
  assert.equal(read('pending/report.json').next, 'verify');
  assert.equal(existsSync(join(dir,'pending/proposed.json')), false);
  for (const job of jobs) {
    const proof = receipt(job);
    for (const r of proof.runs) save(job.job + '-' + r.node.split('.')[0] + '.log', JSON.stringify([job.job,r.node]));
    save(job.job + '.json', proof);
  }
  const result = run('ready','--evidence',dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read('ready/record.json').complete, true);
  assert.equal(read('ready/proposed.json').current.id, read('pending/report.json').id);
  assert.deepEqual(read('state'), state);
  assert.equal(run('ready').status, 1);
  save(jobs[0].job + '-22.log','different');
  assert.equal(run('edited','--evidence',dir).status, 2);
  assert.equal(existsSync(join(dir,'edited/proposed.json')), false);
});

test('duplicate keys, symlinks, argument typos and invalid JSON fail without exposing payloads', t => {
  const { dir, run, save } = setup(t);
  save('doc','{"name":"hidden-value","name":"duplicate"}');
  symlinkSync(join(dir,'data'),join(dir,'link'));
  for (const args of [['--candidate',join(dir,'doc')],['--release',join(dir,'link')],['--wrong']]) {
    const result = run('bad',...args);
    assert.equal(result.status,1);
    assert.doesNotMatch(result.stderr,/hidden-value|ERR_MODULE_NOT_FOUND/);
    assert.equal(existsSync(join(dir,'bad')),false);
  }
});

test('the small report separates selected target impact from initial qualification', t => {
  const { dir, save, run } = setup(t);
  save('candidate', { name:'lib',version:'1.1.0' });
  const result = run('draft','--candidate',join(dir,'candidate'));
  assert.equal(result.status, 2);
  const summary = readFileSync(join(dir,'draft/summary.md'),'utf8');
  assert.match(summary,/2 packages in the target impact/);
  assert.match(summary,/4 qualification jobs/);
  assert.match(summary,/footprintjs\/view/);
  assert.match(summary,/preview/);
});
