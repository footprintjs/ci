import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencyPlan } from './index.mjs';

const entry = (name, fields, path = 'package.json', repo = name) =>
  ({ repo, path, manifest: { name, version: '1.0.0', ...fields } });

test('a diamond selects one check per consumer, including private workspaces, in dependency order', () => {
  const entries = [
    entry('top', { private: true, optionalDependencies: { right: '^1', left: 'workspace:*' } }),
    entry('right', { peerDependencies: { engine: '^1' }, devDependencies: { engine: '1.0.0' } }),
    entry('left', { dependencies: { engine: '^1', external: 'latest' } }),
    entry('engine', { dependencies: { stable: '^1' } }),
    entry('side', { dependencies: { stable: '^1' } }), entry('stable'),
  ];
  const plan = dependencyPlan(entries, ['engine']);
  assert.deepEqual(plan.affected, ['engine', 'left', 'right', 'top']);
  assert.deepEqual(plan.waves, [['engine'], ['left', 'right'], ['top']]);
  assert.deepEqual(plan.cycles, []);
  assert.deepEqual(plan.edges.map(e => [e.consumer, e.dependency, e.field]), [
    ['engine', 'stable', 'dependencies'], ['left', 'engine', 'dependencies'],
    ['right', 'engine', 'devDependencies'], ['right', 'engine', 'peerDependencies'],
    ['side', 'stable', 'dependencies'], ['top', 'left', 'optionalDependencies'],
    ['top', 'right', 'optionalDependencies'],
  ]);
  assert.deepEqual(dependencyPlan(entries.toReversed(), ['engine']), plan);
  assert.deepEqual(dependencyPlan(entries, []), { ...plan, affected: [], waves: [] });
});

test('resolve npm and workspace aliases, including scoped names and local workspace directories', () => {
  const entries = [
    entry('@team/core', {}, 'modules/engine/package.json', 'suite'),
    entry('tool', { dependencies: {
      a: 'npm:@team/core@^3', b: 'workspace:@team/core@*', c: 'workspace:../engine',
    } }, 'modules/tool/package.json', 'suite'),
    entry('other', { dependencies: { a: 'workspace:../engine' } }, 'modules/other/package.json', 'different'),
    entry('a'),
  ];
  const plan = dependencyPlan(entries, ['@team/core']);
  assert.deepEqual(plan.waves, [['@team/core'], ['tool']]);
  assert.deepEqual(plan.edges.filter(e => e.consumer === 'tool'), [
    { consumer: 'tool', dependency: '@team/core', field: 'dependencies', key: 'a', spec: '^3' },
    { consumer: 'tool', dependency: '@team/core', field: 'dependencies', key: 'b', spec: 'workspace:@team/core@*' },
    { consumer: 'tool', dependency: '@team/core', field: 'dependencies', key: 'c', spec: 'workspace:../engine' },
  ]);
});

test('cycles keep all members in one wave and retain every consumer after the cycle', () => {
  const entries = [
    entry('a', { dependencies: { b: '*', root: '*' } }),
    entry('b', { dependencies: { a: '*' } }),
    entry('root', { devDependencies: { baseline: 'npm:root@1.0.0' } }),
    entry('d', { dependencies: { c: '*', b: '*' } }),
    entry('c', { dependencies: { d: '*' } }),
    entry('top', { dependencies: { c: '*', b: '*', solo: '*' } }),
    entry('solo'), entry('outside', { dependencies: { outside: '*' } }),
  ];
  const plan = dependencyPlan(entries, ['solo', 'root']);
  assert.deepEqual(plan.waves, [['root', 'solo'], ['a', 'b'], ['c', 'd'], ['top']]);
  assert.deepEqual(plan.cycles, [['a', 'b'], ['c', 'd'], ['root']]);
  assert.deepEqual(plan, dependencyPlan(entries.toReversed(), ['root', 'solo']));
});

test('unknown changes, ambiguous names and oversized graphs refuse rather than lose work', () => {
  const one = entry('one');
  assert.throws(() => dependencyPlan([one], ['missing']));
  assert.throws(() => dependencyPlan([one, one], ['one']));
  assert.throws(() => dependencyPlan([one], ['one', 'one']));
  assert.throws(() => dependencyPlan(Array.from({ length: 513 }, (_, i) => entry('item' + i)), []));
});

test('an extra path to a consumer cannot bypass its longer chain or repeat a job', () => {
  const chain = Array.from({ length: 512 }, (_, i) => entry('p' + i, {
    dependencies: i ? { p0: '1', ['p' + (i - 1)]: '1' } : {},
  }));
  const plan = dependencyPlan(chain.toReversed(), ['p0']);
  assert.deepEqual(plan.waves, chain.map(e => [e.manifest.name]));
  assert.deepEqual(plan.cycles, []);
});

test('a cyclic component can depend on a changed package with a later name', () => {
  const entries = [
    entry('a', { dependencies: { b: '*', z: '*' } }),
    entry('b', { dependencies: { a: '*' } }),
    entry('z', { dependencies: { x: '*' } }),
    entry('x', { dependencies: { z: '*' } }),
    entry('top', { dependencies: { b: '*' } }),
  ];
  const plan = dependencyPlan(entries, ['z']);
  assert.deepEqual(plan.waves, [['x', 'z'], ['a', 'b'], ['top']]);
  assert.deepEqual(plan.cycles, [['a', 'b'], ['x', 'z']]);
});

test('local links use only declared directories in the same repository', () => {
  const entries = [
    entry('tool', { dependencies: { other: 'file:packages/input', local: 'link:./packages/input' } },
      'package.json', 'suite'),
    entry('input', {}, 'packages/input/package.json', 'suite'),
    entry('separate', {}, 'packages/input/package.json', 'elsewhere'),
  ];
  const plan = dependencyPlan(entries, ['input']);
  assert.deepEqual(plan.waves, [['input'], ['tool']]);
  assert.deepEqual(plan.edges.map(e => e.key), ['local', 'other']);
});

test('literal relative paths and file URLs find the actual workspace even under aliases', () => {
  for (const spec of ['./packages/lib','./packages/lib/','file:packages/lib', 'file:./packages/lib/']) {
    const repo = 'family';
    const entries = [entry('lib',{},'packages/lib/package.json',repo),
      entry('parent',{ dependencies:{ other:spec } }, 'package.json',repo)];
    assert.deepEqual(dependencyPlan(entries,['lib']).affected,['lib','parent']);
  }
});
