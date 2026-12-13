import assert from 'node:assert/strict';
import test from 'node:test';
import { published } from '../../src/compatibility/registry.mjs';

const entry = { repo: 'footprintjs/Example', sha: 'a'.repeat(40), path: 'package.json', manifest: { name: 'demo' } };
const metadata = (name = 'demo') => ({
  name, version: '1.2.3', repository: { type: 'git', url: 'git+https://github.com/footprintjs/example.git' },
  imports: { '#helper': './helper.js' }, exports: './index.js', main: 'index.js', types: 'index.d.ts',
  bin: { demo: 'cli.js' }, engines: { node: '>=22' }, dependencies: { dep: '^1' },
  peerDependencies: { foottrace: '^3' }, peerDependenciesMeta: { foottrace: { optional: true } },
  dist: { integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
    tarball: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-1.2.3.tgz` },
});
const read = (doc, target = entry) => published(target, { fetcher: async () => Response.json(doc) });

test('one public GET, only contract fields retained, and no attempt to follow the tarball', async () => {
  const calls = [], doc = metadata();
  const result = await published(entry, { fetcher: async (url, init) => {
    calls.push({ url, ...init });
    return Response.json({ ...doc, scripts: { install: 'ignored' }, maintainers: ['private'], _npmUser: {},
      dist: { ...doc.dist, signatures: ['ignored'] }, repository: { ...doc.repository, other: 'ignored' } });
  } });
  assert.deepEqual(result, { manifest: doc });
  assert.equal(calls.length, 1);
  const [{ signal, ...request }] = calls;
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(request, { url: 'https://registry.npmjs.org/demo/latest', method: 'GET',
    redirect: 'manual', credentials: 'omit', headers: { accept: 'application/json' } });
});

test('scoped names encode only the slash and repository.directory must match when declared', async () => {
  const scoped = { ...entry, manifest: { name: '@org/demo' }, path: 'packages/core/package.json' };
  const doc = metadata('@org/demo');
  doc.repository.directory = 'packages/core';
  let address;
  const result = await published(scoped, { fetcher: async url => { address = url; return Response.json(doc); } });
  assert.equal(address, 'https://registry.npmjs.org/@org%2fdemo/latest');
  assert.deepEqual(result, { manifest: doc });
  doc.repository.directory = 'packages/other';
  assert.ok((await read(doc, scoped)).unknown);
});

test('invalid, private or non-family inputs never reach the network', async () => {
  let calls = 0;
  const names = ['../x', 'foo/bar', '@org/', '@scope/x/other', 'demo%2fmore', 'a?b', 'a#b', 'Demo', 'a'.repeat(215)];
  for (const manifest of [...names.map(name => ({ name })), { name: 'demo', private: true },
    { name: 'demo', publishConfig: { access: 'restricted' } }, {}]) {
    assert.ok((await published({ ...entry, manifest }, { fetcher: () => calls++ })).unknown);
  }
  assert.ok((await published({ ...entry, repo: 'other/Example' }, { fetcher: () => calls++ })).unknown);
  assert.equal(calls, 0);
});

test('uncertain identity, crossed versions and malformed answers remain unknown', async () => {
  const doc = metadata();
  for (const patch of [{ name: 'other' }, { version: '1.2' }, { version: '1.2.4' }, { private: true },
    { dist: {} }, { repository: undefined }, { repository: 'https://github.com/other/Example' },
    { repository: 'https://github.com.evil.invalid/footprintjs/example' },
    { repository: 'https://github.com/footprintjs/other/../example' },
    { repository: 'https://user@github.com/footprintjs/example' }]) {
    assert.ok((await read({ ...doc, ...patch })).unknown);
  }
});

test('404, redirects, invalid JSON, duplicate fields, oversized responses and failures return safe reasons', async () => {
  const duplicate = '{"name":"other",' + JSON.stringify(metadata()).slice(1);
  for (const fetcher of [
    async () => new Response('private', { status: 404 }), async () => Response.redirect('https://example.org'),
    async () => new Response('invalid'), async () => new Response(duplicate),
    async () => Response.json({ ...metadata(), extra: 'x'.repeat(1024 * 1024) }),
    async () => { throw Error('private'); },
  ]) {
    const result = await published(entry, { fetcher });
    assert.deepEqual(Object.keys(result), ['unknown']);
    assert.ok(result.unknown && !result.unknown.includes('private'));
  }
});

test('a prerelease under latest remains a prerelease with the same exact tarball version', async () => {
  const doc = metadata();
  doc.version = '1.2.3-alpha.4';
  doc.dist.tarball = doc.dist.tarball.replace('1.2.3.tgz', doc.version + '.tgz');
  assert.equal((await read(doc)).manifest.version, doc.version);
});
