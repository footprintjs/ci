import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLock } from './index.mjs';

const name = '@scope/reader';
const pin = { name, version: '3.1.1', runtime: {}, integrity: 'sha512-' + Buffer.alloc(64, 1).toString('base64') };
const direct = 'node_modules/' + name;
const archive = {
  version: pin.version, integrity: pin.integrity,
  resolved: 'https://registry.npmjs.org/@scope/reader/-/reader-3.1.1.tgz',
};
const source = { name: 'client', version: '2.0.0', dependencies: { [name]: '^3.0.0' } };
function fixture(manifest = source) {
  const { name, version } = manifest;
  const entry = { path: 'package.json', manifest };
  const lock = { name, version, lockfileVersion: 3,
    packages: { '': structuredClone(manifest), [direct]: { ...archive } } };
  return { entry, lock };
}
function refuses(entry, lock, pins = [pin]) {
  const issues = checkLock(entry, pins, lock);
  assert.ok(issues.length > 0);
  assert.ok(issues.every(({ name, reason }) => name && reason));
  assert.doesNotMatch(JSON.stringify(issues), /SECRET/);
}

test('accepts an exact npm v2 or v3 packages table and still checks a leaf with zero pins', () => {
  for (const version of [2, 3]) {
    const { entry, lock } = fixture();
    lock.lockfileVersion = version;
    assert.deepEqual(checkLock(entry, [pin], lock), []);
  }
  const { entry, lock } = fixture({ name: 'producer', version: '3.1.1' });
  delete lock.packages[direct];
  assert.deepEqual(checkLock(entry, [], lock), []);
  lock.packages[''].name = 'other';
  refuses(entry, lock, []);
});

test('missing lock, crossed identity and stale declarations cannot admit a version', () => {
  const { entry, lock } = fixture();
  for (const invalid of [null, {}, { ...lock, name: 'other' }, { ...lock, version: '1.0.0' },
    { ...lock, lockfileVersion: 1 }, { ...lock, packages: {} }]) refuses(entry, invalid);
  lock.packages[''].dependencies[name] = '*';
  refuses(entry, lock);
});

test('a pin must match the nearest installed identity, version, hash, source and release range', () => {
  const { entry, lock } = fixture();
  for (const patch of [{ version: '2.2.0' }, { name: 'other' }, { integrity: undefined },
    { integrity: 'sha512-' + Buffer.alloc(64, 2).toString('base64') },
    { resolved: 'https://SECRET@example.com/reader.tgz' }, { link: true }]) {
    lock.packages[direct] = { ...archive, ...patch };
    refuses(entry, lock);
  }
  delete lock.packages[direct];
  lock.packages['node_modules/other/' + direct] = archive;
  refuses(entry, lock);
  const old = fixture({ ...source, dependencies: { [name]: '^2.0.0' } });
  refuses(old.entry, old.lock);
});

test('isolated dev alias cannot satisfy an ordinary import or invalidate a true positive', () => {
  const entryWithAlias = { ...source, devDependencies: { prior: 'npm:' + name + '@1.0.0' } };
  const { entry, lock } = fixture(entryWithAlias);
  lock.packages['node_modules/prior'] = { name, version: '1.0.0', dev: true };
  assert.deepEqual(checkLock(entry, [pin], lock), []);
  delete lock.packages[direct];
  refuses(entry, lock);
  const onlyAlias = fixture({ ...entryWithAlias, dependencies: {} });
  onlyAlias.lock.packages['node_modules/prior'] = lock.packages['node_modules/prior'];
  refuses(onlyAlias.entry, onlyAlias.lock);
});

test('indirect pins must be reachable and conflicting nested copies refuse', () => {
  const { entry, lock } = fixture({ ...source, dependencies: { other: '*' } });
  const parent = 'node_modules/other';
  lock.packages[parent] = { version: '1.0.0', dependencies: { [name]: '^3' } };
  assert.deepEqual(checkLock(entry, [pin], lock), []);
  lock.packages[parent + '/' + direct] = { ...archive, version: '2.0.0' };
  refuses(entry, lock);
  lock.packages[parent + '/' + direct] = archive;
  delete lock.packages[direct];
  assert.deepEqual(checkLock(entry, [pin], lock), []);
  delete lock.packages[parent].dependencies;
  refuses(entry, lock);
});

test('workspace lock needs the right root, workspace link, exact manifest and hoisted pin', () => {
  const rootManifest = { name: 'collection', version: '1.0.0' };
  const { entry, lock } = fixture(rootManifest);
  const workspace = { ...entry, manifest: source, path: 'packages/client/package.json', rootManifest };
  lock.packages[''].workspaces = ['packages/client'];
  lock.packages['packages/client'] = structuredClone(source);
  lock.packages['node_modules/client'] = { resolved: 'packages/client', link: true };
  assert.deepEqual(checkLock(workspace, [pin], lock), []);
  refuses({ ...workspace, rootManifest: undefined }, lock);
  refuses({ ...workspace, path: '../packages/client/package.json' }, lock);
  lock.packages['packages/client'].version = '1.0.0';
  refuses(workspace, lock);
  lock.packages['packages/client'] = source;
  lock.packages['node_modules/client'].resolved = 'packages/other';
  refuses(workspace, lock);
});

test('invalid and duplicate pins fail closed, without unsafe diagnostic strings', () => {
  const { entry, lock } = fixture();
  for (const pins of [[pin, pin], [null], [{ ...pin, name: 'SECRET/invalid' }],
    [{ ...pin, integrity: 'sha512-SECRET' }], [{ ...pin, version: 'latest' }]]) {
    refuses(entry, lock, pins);
  }
});

test('a conflicting nested canonical slot cannot hide behind a healthy resolution', () => {
  const { entry, lock } = fixture();
  lock.packages['node_modules/stray/' + direct] = { ...archive, version: '2.0.0' };
  refuses(entry, lock);
});

test('a dev alias occupying a requested name is not an independent comparison install', () => {
  const { entry, lock } = fixture({ ...source, devDependencies: { [name]: 'npm:other@1.1.0' } });
  refuses(entry, lock);
});

test('canonical dependencies inside a separate dev-only comparator cannot qualify or supersede a pin', () => {
  const { entry, lock } = fixture({ ...source, devDependencies: { previous: 'npm:client@1.0.0' } });
  lock.packages['node_modules/previous'] = {
    name: 'client', version: '1.0.0', dev: true, dependencies: { [name]: '^2' },
  };
  lock.packages['node_modules/previous/' + direct] = { ...archive, version: '2.0.0', dev: true };
  assert.deepEqual(checkLock(entry, [pin], lock), []);
  delete lock.packages[direct];
  refuses(entry, lock);
});

test('a reachable peer must explicitly admit the actual release candidate', () => {
  const candidate = { ...pin, version: '3.1.1-rc.2' };
  for (const [range, passes] of [['^3.0.0', false], ['^3.0.0 || 3.1.1-rc.2', true]]) {
    const { entry, lock } = fixture({
      ...source, dependencies: {}, devDependencies: { [name]: candidate.version },
      peerDependencies: { [name]: range },
    });
    const row = lock.packages[direct];
    row.version = candidate.version;
    row.resolved = row.resolved.replace('3.1.1.tgz', '3.1.1-rc.2.tgz');
    assert.equal(checkLock(entry, [candidate], lock).length === 0, passes);
  }
});

test('a leaf cannot present a malformed dependency table as an absent field', () => {
  const { entry, lock } = fixture({ name: 'leaf', version: '1.0.0' });
  lock.packages[''].dependencies = null;
  refuses(entry, lock, []);
});

test('an unreachable or crossed intermediate package cannot supply an indirect pin', () => {
  const { entry, lock } = fixture({ ...source, dependencies: { middle: '^1' } });
  for (const invalid of [{ name: 'other', version: '1.0.0' }, { version: '2.0.0' }, {}]) {
    lock.packages['node_modules/middle'] = { ...invalid, dependencies: { [name]: '*' } };
    refuses(entry, lock);
  }
});

test('a matching string is insufficient when it is not a canonical SHA-512 digest', () => {
  const { entry, lock } = fixture();
  const integrity = 'sha512-' + 'B'.repeat(86) + '==';
  lock.packages[direct].integrity = integrity;
  refuses(entry, lock, [{ ...pin, integrity }]);
});

test('an independent direct route cannot mask a dropped or altered family runtime edge', () => {
  const runtime = {
    peerDependencies: { [name]: '^3' },
    peerDependenciesMeta: { [name]: { optional: true } },
    dependencies: { helper: '^1' }, optionalDependencies: { extra: '^2' },
  };
  const middle = { name: 'middle', version: '1.0.0', integrity: pin.integrity, runtime };
  const { entry, lock } = fixture({ ...source, dependencies: { [name]: '^3', middle: '^1' } });
  const path = 'node_modules/middle';
  const row = {
    version: middle.version, integrity: middle.integrity,
    resolved: 'https://registry.npmjs.org/middle/-/middle-1.0.0.tgz', ...runtime,
  };
  lock.packages[path] = row;
  assert.deepEqual(checkLock(entry, [pin, middle], lock), []);
  for (const field of Object.keys(runtime)) {
    lock.packages[path] = { ...row };
    delete lock.packages[path][field];
    refuses(entry, lock, [pin, middle]);
  }
  lock.packages[path] = { ...row, peerDependencies: { [name]: '*' } };
  refuses(entry, lock, [pin, middle]);
  lock.packages[path] = { ...row, peerDependenciesMeta: { [name]: { optional: false } } };
  refuses(entry, lock, [pin, middle]);
});

test('an unexpected runtime map on a second reachable copy requires review', () => {
  const { entry, lock } = fixture({ ...source, dependencies: { [name]: '^3', other: '*' } });
  lock.packages['node_modules/other'] = { version: '1.0.0', dependencies: { [name]: '^3' } };
  const second = 'node_modules/other/' + direct;
  lock.packages[second] = { ...archive };
  assert.deepEqual(checkLock(entry, [pin], lock), []);
  lock.packages[second].dependencies = { extra: 'file:SECRET' };
  refuses(entry, lock);
});

test('an explicit empty runtime works for a leaf, but missing or malformed observations refuse', () => {
  const { entry, lock } = fixture();
  for (const runtime of [undefined, null, [], { dependencies: null }, { devDependencies: {} }]) {
    refuses(entry, lock, [{ ...pin, runtime }]);
  }
});

test('a second runtime path into a comparison subtree still checks its reached canonical copy', () => {
  const sibling = { previous: 'npm:client@1.0.0' };
  const { entry, lock } = fixture({ ...source, dependencies: { [name]: '^3', other: '*' }, devDependencies: sibling });
  lock.packages['node_modules/other'] = { version: '1.0.0', dependencies: sibling };
  lock.packages['node_modules/previous'] = {
    name: 'client', version: '1.0.0', dev: true, dependencies: { [name]: '^3' },
  };
  lock.packages['node_modules/previous/' + direct] = { ...archive, peerDependencies: { extra: '^2' } };
  refuses(entry, lock);
});

test('an indirect npm alias cannot hide a changed runtime map behind a healthy direct copy', () => {
  const { entry, lock } = fixture({ ...source, dependencies: { [name]: '^3', other: '^1' } });
  lock.packages['node_modules/other'] = {
    version: '1.0.0', dependencies: { second: 'npm:' + name + '@^3' },
  };
  const alias = 'node_modules/second';
  lock.packages[alias] = { name, ...archive };
  assert.deepEqual(checkLock(entry, [pin], lock), []);
  lock.packages[alias].dependencies = { extra: '1.2.3' };
  assert.deepEqual(checkLock(entry, [pin], lock).map(issue => issue.name), [name]);
});

test('the workspace or checkout root is source, never the downloaded copy on a return edge', () => {
  const { entry, lock } = fixture();
  const back = { name: 'client', version: '2.0.0', integrity: pin.integrity, runtime: { dependencies:source.dependencies } };
  const reader = { ...pin, runtime: { dependencies: { client:'^2' } } };
  Object.assign(lock.packages[direct], reader.runtime);
  const path = direct + '/node_modules/client';
  lock.packages[path] = { version:back.version, integrity:back.integrity, ...back.runtime,
    resolved:'https://registry.npmjs.org/client/-/client-2.0.0.tgz' };
  assert.deepEqual(checkLock(entry,[reader,back],lock), []);
  delete lock.packages[path];
  refuses(entry,lock,[reader,back]);
});
