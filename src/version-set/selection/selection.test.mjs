import test from 'node:test';
import assert from 'node:assert/strict';
import { selection, stateAfter } from './index.mjs';
import { catalog, state, row, upgrade } from '../fixture.mjs';

test('a named set keeps its consumer, transitive providers and no unrelated library', () => {
  const scoped = { ...state, roots: ['view'] };
  const one = selection(catalog(), scoped);
  assert.deepEqual(one.members.map(m => m.name), ['core', 'lib', 'view']);
  assert.deepEqual(one.graph.waves, [['core'], ['lib'], ['view']]);
  assert.equal(one.issues.length, 0);
  assert.equal(one.id, selection({ ...catalog(), entries: catalog().entries.reverse() }, scoped).id);
});

test('a new version selects every affected client once and detects incompatible peers', () => {
  const first = selection(catalog(), state);
  const next = stateAfter(first, '1'.repeat(64));
  const second = selection(catalog(upgrade('core', '2.0.0')), next);
  assert.deepEqual(second.changed, ['core']);
  assert.deepEqual(second.graph.affected, ['core', 'lib', 'view']);
  assert.ok(second.issues.some(x => x.name === 'lib' && x.dependency === 'core'));
  assert.equal(next.previous, null);
  assert.throws(() => selection(catalog(), { ...next, name:'other' }));
  assert.throws(() => selection(catalog(), { ...next, current:{ ...next.current, members:[] } }));
});

test('a local manifest can propose edits but never stand in for a published version', () => {
  const result = selection(catalog(), state, { previews:[{ name:'core', version:'1.1.0' }] });
  assert.ok(result.issues.some(x => x.kind === 'preview'));
  assert.ok(result.drafts.some(d => d.repo === 'footprintjs/lib'));
  assert.throws(() => selection(catalog(), state, { previews:[{name:'oops',version:'1.0.0'}] }));
});

test('unresolved archives, incomplete reads, conflicting registry metadata and moved versions hold', () => {
  const original = selection(catalog(), state);
  for (const mutate of [
    c => { c.entries[0].npm = { unknown:'unavailable' }; },
    c => { c.unknown = [{repo:'footprintjs/else'}]; },
    c => { c.entries[0].npm.manifest.dist.tarball = 'https://wrong.example'; },
    c => { c.entries[0].npm.manifest.dependencies = { other:'1' }; },
    c => { c.entries[0].npm.manifest.dist.integrity = 'sha512-' + Buffer.alloc(64,9).toString('base64'); },
  ]) {
    const c = catalog();
    mutate(c);
    assert.ok(selection(c, stateAfter(original, '2'.repeat(64))).issues.length);
  }
});

test('two archive digests for the same version cannot bootstrap a new set', () => {
  const c = catalog();
  const doc = structuredClone(c.entries[0].npm.manifest);
  doc.dist.integrity = 'sha512-' + Buffer.alloc(64, 7).toString('base64');
  assert.throws(() => selection(c, state, { releases:[doc] }), /registry/);
});

test('condition order changes and crossed public declarations stay unresolved', () => {
  for (const exports of [{ '.':'./wrong' }, { '.': { default:'./b', import:'./a' } }]) {
    const c = catalog();
    c.entries[0].manifest.exports = { '.': { import:'./a', default:'./b' } };
    c.entries[0].npm.manifest.exports = exports;
    assert.ok(selection(c, state).issues.some(x => x.kind === 'registry'));
  }
});

test('unsupported dev aliases cannot replace the only link to a dependency', () => {
  for (const alias of ['npm:core@^1','workspace:core@^1']) {
    const c = catalog();
    c.entries[1] = row('lib','1.0.0',{ devDependencies: { "other-name": alias } });
    assert.ok(selection(c, state).issues.some(x => x.name === 'lib' && x.kind === 'unknown'));
  }
});

test('a private dependency cannot pass as a published package', () => {
  const c = catalog();
  c.entries[1] = { ...row('lib','1.0.0',{private:true}), npm:null };
  assert.ok(selection(c, state).issues.some(x => x.kind === 'unknown' && x.name === 'view'));
});

test('same version and integrity cannot conceal two different observed contracts', () => {
  const c = catalog();
  const doc = structuredClone(c.entries[0].npm.manifest);
  c.entries[0].npm.manifest.exports = { '.': './other' };
  assert.throws(() => selection(c, state, { releases:[doc] }), /registry/);
});

test('a runtime cycle requires the returning package in the dependency lock', () => {
  const input = catalog(row('core','1.0.0',{dependencies:{lib:'^1'}}));
  const plan = selection(input,{...state, roots:['core']});
  for (const job of plan.jobs) assert.deepEqual(job.expected.map(m => m.name), ['core','lib']);
});

test('npm aliases with an empty suffix still affect the consuming package', () => {
  for (const name of ['core','@family/core']) for (const alias of ['npm:' + name + '@', 'NPM:' + name + '@^1', 'npm:' + name + '@^1\n']) {
    const c = catalog(row(name));
    c.entries[1] = row('lib','1.0.0',{ dependencies:{ alias } });
    const plan = selection(c,{ ...state, roots:['lib'] });
    assert.deepEqual(plan.members.map(m => m.name), [name, 'lib']);
    assert.ok(plan.issues.some(i => i.kind === 'unknown' && i.name === 'lib'));
  }
});
