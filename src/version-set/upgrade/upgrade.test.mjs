import test from 'node:test';
import assert from 'node:assert/strict';
import { draftUpgrades, applyDraft } from './index.mjs';

const pin = (name = 'engine', version = '15.0.0-rc.1') => ({ name, version, integrity: 'sha512-' + Buffer.alloc(64).toString('base64') });
const client = (deps, path = 'package.json', repo = 'footprintjs/library') => ({
  repo, path, sha: 'a'.repeat(40), manifest: { name: 'client', version: '1.0.0', ...deps },
});

test('one stable review record per repository, with exact workspace paths and previously supported peers', () => {
  const pins = [pin(), pin('reader', '3.3.0')];
  const entries = [
    client({ name: 'nested', devDependencies: { reader: '^3' } }, 'packages/ui/package.json'),
    client({ dependencies: { reader: '>=3' }, peerDependencies: { engine: '^13 || ^14' } }),
    client({ name: 'indirect', dependencies: { client: '^1' } }, 'package.json', 'footprintjs/next'),
  ];
  const original = structuredClone(entries);
  const [draft, extra] = draftUpgrades(entries, pins);
  assert.equal(extra, undefined);
  assert.equal(draft.repo, entries[0].repo);
  assert.equal(draft.sha, entries[0].sha);
  assert.deepEqual(draft.edits, [
    { path: 'package.json', field: 'dependencies', key: 'reader', from: '>=3', to: '3.3.0' },
    { path: 'package.json', field: 'devDependencies', key: 'engine', from: null, to: '15.0.0-rc.1' },
    { path: 'package.json', field: 'peerDependencies', key: 'engine', from: '^13 || ^14', to: '^13 || ^14 || 15.0.0-rc.1' },
    { path: 'packages/ui/package.json', field: 'devDependencies', key: 'reader', from: '^3', to: '3.3.0' },
  ]);
  assert.equal(draft.manual.length, 1);
  assert.equal(draft.manual[0].field, 'peerDependencies');
  assert.match(draft.body, /engine@15\.0\.0-rc\.1/);
  assert.match(draft.body, /overrides/);
  assert.match(draft.body, /tests/);
  assert.deepEqual(entries, original);
  assert.deepEqual(draftUpgrades([...entries].reverse(), [...pins].reverse()), [draft]);
});

test('pin existing integrations without widening compatible peers or duplicating optional installs', () => {
  const [draft] = draftUpgrades([client({
    optionalDependencies: { engine: '^14' }, peerDependencies: { engine: '^14' },
    devDependencies: { reader: '3.3.0' },
  })], [pin('engine', '14.10.2'), pin('reader', '3.3.0')]);
  assert.deepEqual(draft.edits, [
    { path: 'package.json', field: 'optionalDependencies', key: 'engine', from: '^14', to: '14.10.2' },
  ]);
  assert.deepEqual(draft.manual, []);
});

test('aliases, baselines, local links and self-references stay untouched', () => {
  const [draft] = draftUpgrades([client({
    name: 'engine', dependencies: { engine: 'workspace:*', reader: 'file:../reader' },
    devDependencies: { baseline: 'npm:engine@14', golden: 'npm:@scope/tool@1.0.0' },
  })], [pin(), pin('reader'), pin('@scope/tool')]);
  assert.deepEqual(draft.edits, []);
  assert.deepEqual(draft.manual.map(r => r.key), ['reader', 'golden']);
});

test('never rewrite a peer shadowed by a different dependency or an unsupported tag', () => {
  const [draft] = draftUpgrades([client({
    peerDependencies: { engine: '^14', reader: 'latest' }, devDependencies: { engine: 'npm:different@^1' },
  })], [pin(), pin('reader')]);
  assert.equal(draft.edits.length, 0);
  assert.ok(draft.manual.some(r => r.key === 'engine'));
  assert.ok(draft.manual.some(r => r.key === 'reader'));
});

test('root overrides also require manual resolution for child manifests', () => {
  const child = client({ name: 'nested', dependencies: { engine: '14.0.0' } }, 'ui/package.json');
  for (const root of [client({ overrides: { engine: 'untrusted' } }), { ...client({}), hasOverrides: true }]) {
    const [draft] = draftUpgrades([child, root], [pin()]);
    assert.equal(draft.edits.length, 0);
    assert.match(draft.manual[0].reason, /overrides/);
  }
});

test('omit unsafe metadata and refuse unsafe identities before preparing a draft', () => {
  const clientWith = spec => client({ dependencies: { engine: spec } });
  const result = draftUpgrades([clientWith('https://token@invalid.example/pkg')], [pin()]);
  assert.equal(result[0].edits.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /token|https:/);
  const row = clientWith('^14');
  for (const bad of [{ path: '../package.json' }, { repo: 'footprintjs/x\n##[error]' }, { sha: 'stale' }]) {
    assert.throws(() => draftUpgrades([{ ...row, ...bad }], [pin()]));
  }
  assert.throws(() => draftUpgrades([row], [pin('engine', '1.2.3\n@user')]));
  assert.throws(() => draftUpgrades([row], [pin(), pin()]));
});

test('a producer with only a golden alias receives no draft, a consumer with the same alias keeps its reference', () => {
  const comparison = { devDependencies: { golden: 'npm:engine@9.0.0' } };
  const [draft, extra] = draftUpgrades([
    client({ name: 'engine', ...comparison }, 'package.json', 'footprintjs/engine'),
    client({ dependencies: { engine: '14.0.0' }, ...comparison }),
  ], [pin()]);
  assert.equal(extra, undefined);
  assert.equal(draft.repo, 'footprintjs/library');
  assert.deepEqual(draft.edits.map(r => r.key), ['engine']);
  assert.deepEqual(draft.manual.map(r => r.key), ['golden']);
});

test('a workspace alias resolved by the graph needs owner inspection, with its source path kept private', () => {
  const row = client({ devDependencies: { local: 'file:../private-source' } });
  const [draft] = draftUpgrades([row], [pin()], [
    { consumer: 'client', dependency: 'engine', field: 'devDependencies', key: 'local' },
  ]);
  assert.equal(draft.edits.length, 0);
  assert.equal(draft.manual[0].key, 'local');
  assert.doesNotMatch(JSON.stringify(draft), /private-source/);
});

test('materialize one reviewed manifest while preserving unrelated fields and refusing edited evidence', () => {
  const consumer = client({ description: 'kept', peerDependencies: { engine: '^14' }, devDependencies: { sample: '1' } });
  const before = structuredClone(consumer);
  const [draft] = draftUpgrades([consumer], [pin()]);
  const apply = (row, proposal = draft, pins = [pin()]) => applyDraft(proposal, row, pins, { reviewPeers: true });
  assert.throws(() => applyDraft(draft, consumer, [pin()]), /peer/);
  const manifest = apply(consumer);
  assert.deepEqual(manifest, { ...before.manifest,
    peerDependencies: { engine: '^14 || 15.0.0-rc.1' },
    devDependencies: { sample: '1', engine: '15.0.0-rc.1' },
  });
  assert.deepEqual(consumer, before);
  for (const mismatch of [
    { repo: 'footprintjs/other' }, { sha: 'b'.repeat(40) }, { hasOverrides: true },
    { manifest: { ...consumer.manifest, overrides: {} } },
    { manifest: { ...consumer.manifest, peerDependencies: { engine: '^13' } } },
  ]) assert.throws(() => apply({ ...consumer, ...mismatch }));
  for (const tamper of [{ key: '__proto__' }, { to: 'file:unsafe' }, { field: 'scripts' }]) {
    const changed = structuredClone(draft);
    Object.assign(changed.edits[0], tamper);
    assert.throws(() => apply(consumer, changed));
  }
  assert.throws(() => apply(consumer, draft, [pin('engine', '15.0.0-rc.2')]));
  assert.throws(() => apply({ ...consumer, manifest }));
});

test('apply only one workspace path and require an explicit root override check', () => {
  const nested = client({ name: 'nested', dependencies: { engine: '^14' } }, 'ui/package.json');
  const root = client({ dependencies: { engine: '14.0.0' } });
  const [draft] = draftUpgrades([nested, root], [pin()]);
  assert.throws(() => applyDraft(draft, nested, [pin()]), /overrides/);
  const result = applyDraft(draft, { ...nested, hasOverrides: false }, [pin()]);
  assert.deepEqual(result.dependencies, { engine: '15.0.0-rc.1' });
  assert.equal(result.name, 'nested');
  assert.equal(root.manifest.dependencies.engine, '14.0.0');
});
