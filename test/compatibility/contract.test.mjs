import assert from 'node:assert/strict';
import test from 'node:test';
import { compareContract } from '../../src/compatibility/contract.mjs';

const peer = (foottrace, optional = false) => ({
  peerDependencies: { foottrace },
  peerDependenciesMeta: { foottrace: { optional } },
});
const shape = rows => rows.map(({ kind, field }) => [kind, field]);
const compare = (a, b) => shape(compareContract(a, b));

test('dropping one reader major breaks support even though the ranges overlap', () => {
  const previous = peer('^2.3.1 || ^3.1.0'), next = peer('^3.1.0');
  const before = structuredClone(previous);
  const rows = compareContract(previous, next);
  assert.deepEqual(shape(rows), [['breaking', 'peerDependencies.foottrace']]);
  assert.match(rows[0].reason, /2\.3\.1/);
  assert.deepEqual(previous, before);
  assert.deepEqual(compare(next, previous), []);
  assert.deepEqual(compare(previous, peer('^2.3.1')), [['breaking', 'peerDependencies.foottrace']]);
});

test('peer presence, optionality, and Node constraints are separate from development pins', () => {
  const optional = peer('^3', true), required = peer('^3');
  assert.deepEqual(compare({}, optional), []);
  for (const old of [{}, optional]) {
    assert.deepEqual(compare(old, required), [['breaking', 'peerDependencies.foottrace']]);
  }
  assert.deepEqual(compare(required, { ...optional, devDependencies: { foottrace: '3.3.0' } }), []);
  const engine = node => ({ engines: { node } });
  assert.deepEqual(compare(engine('>=22'), engine('>=22.14')), [['breaking', 'engines.node']]);
  assert.deepEqual(compare(engine('>=22.14'), engine('>=22')), []);
  assert.deepEqual(compare(engine('>=22'), engine('>=22 <24 || >=24')), []);
});

test('checks every exported path, including nested type conditions and equivalent root shorthand', () => {
  const typed = { types: './index.d.ts', default: './index.js' };
  const old = { exports: { '.': { import: typed, require: './index.cjs' }, './trace': './trace.js' } };
  assert.deepEqual(compare(old, { exports: { import: { default: './index.js' } } }), [
    ['breaking', 'exports[.].import.types'], ['breaking', 'exports[.].require'], ['breaking', 'exports[./trace]'],
  ]);
  assert.deepEqual(compare({ exports: './index.js' }, { exports: { '.': './index.js', './more': './more.js' } }), []);
  assert.deepEqual(compare({ exports: typed }, { exports: { '.': typed } }), []);
  assert.deepEqual(compare(old, { exports: { ...old.exports, './trace': null } }), [['breaking', 'exports[./trace]']]);
  assert.equal(compare({ exports: typed }, { exports: { default: './index.js', types: './index.d.ts' } })[0][0], 'review');
});

test('checks scoped shorthand binaries, top-level declaration aliases and TypeScript version mappings', () => {
  const old = { name: '@org/tool', bin: 'cli.js', types: 'index.d.ts', typesVersions: { '*': { trace: ['trace.d.ts'] } } };
  assert.deepEqual(compare(old, { ...old, bin: { tool: 'cli.js', extra: 'extra.js' } }), []);
  assert.deepEqual(compare(old, { name: old.name, typings: 'index.d.ts' }).sort(), [
    ['breaking', 'bin.tool'], ['breaking', 'typesVersions[*][trace]'],
  ]);
  assert.deepEqual(compare({ types: 'entry.d.ts' }, {}), [['breaking', 'types']]);
});

test('complex, malformed and oversized data do not silently pass or expose raw errors', () => {
  let calls = 0;
  for (const invalid of [null, [], { engines: null }, { peerDependencies: null }, { types: null },
    peer('github:secret'), peer('1'.repeat(1100)), { exports: './outside/../private.js' },
    { peerDependenciesMeta: { x: { optional: 'yes' } } }, { bin: ['one'] },
    { exports: { '.': { default: ['not-a-path'] } } }, { exports: { '.': './x', import: './y' } },
    { exports: { './*': './*.js' } }, { exports: { '.': 42 } },
    { get engines() { calls++; throw Error('secret'); } }]) {
    const rows = compareContract(peer('^3'), invalid);
    assert.ok(rows.some(row => row.kind === 'unknown' || row.kind === 'review'));
    assert.doesNotMatch(JSON.stringify(rows), /secret|Error:|\n/);
  }
  assert.equal(calls, 0);
});

test('an unrecognized map cannot hide a separate peer break, and module targets require review', () => {
  const a = { ...peer('^2 || ^3'), main: 'old.cjs', exports: ['./fallback.js'] };
  assert.deepEqual(compare(a, { ...peer('^3'), main: 'new.cjs' }), [
    ['breaking', 'peerDependencies.foottrace'], ['unknown', 'exports'], ['review', 'main'],
  ]);
});

test('a lost prerelease and a stable reader break remain visible beside an unsupported peer', () => {
  assert.equal(compare(peer('1.2.3-rc.1 <2'), peer('^2'))[0][0], 'breaking');
  const next = { peerDependencies: { other: 'npm:other@^1', foottrace: '^3' } };
  const result = compare(peer('^2 || ^3'), next);
  assert.ok(result.some(([kind, field]) => kind === 'breaking' && field === 'peerDependencies.foottrace'));
  assert.ok(result.some(([kind]) => kind === 'unknown'));
});
