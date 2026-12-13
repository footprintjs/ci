import test from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../../src/compatibility/collect.mjs';

const sha = 'b'.repeat(40);
const repo = (name = 'sample') => ({
  id: 'id-' + name, nameWithOwner: 'footprintjs/' + name, visibility: 'PUBLIC', isArchived: false,
  isEmpty: false, defaultBranchRef: { target: { oid: sha } },
});
const page = (nodes, totalCount = nodes.length, endCursor = null) => ({
  data: { organization: { repositories: {
    nodes, totalCount, pageInfo: { hasNextPage: endCursor !== null, endCursor },
  } } },
});
const blob = (value) => {
  const text = JSON.stringify(value);
  return { text, byteSize: Buffer.byteLength(text), isTruncated: false };
};
const row = (node, ...files) => ({
  ...node, snapshot: { oid: sha }, ...Object.fromEntries(files.map((file, i) => ['f' + i, file])),
});

async function run(...pages) {
  const queries = [];
  const result = await collect({ graphql: async query => {
    queries.push(query);
    const response = pages.shift();
    if (response instanceof Error) throw response;
    return response;
  } });
  assert.equal(pages.length, 0);
  assert(queries.every(query => query.startsWith('query ')));
  return { ...result, queries };
}

test('batched public roots and named workspaces use the same fixed commits across pages', async () => {
  const a = repo('a'), b = repo('b'), c = repo('c');
  const one = { private: true, workspaces: ['ui', 'bridges/vega-lite'], description: 'é' };
  const two = { workspaces: { packages: ['demo'] } };
  const ui = { name: 'ui', dependencies: { foottrace: '^3.1.0' } };
  const { entries, queries, skipped, unknown } = await run(
    page([a, b], 3, 'cursor'), page([c], 3),
    { data: { r0: row(a, blob(one)), r1: row(b, blob(two)), r2: row(c, blob({ name: 'c' })) } },
    { data: { r0: row(a, blob(ui), blob({ name: 'bridge' })), r1: row(b, blob({ name: 'demo' })) } },
  );
  assert.deepEqual([skipped, unknown], [[], []]);
  assert.equal(queries.length, 4);
  assert.match(queries[0], /privacy:PUBLIC/);
  assert.match(queries[1], /after:"cursor"/);
  assert(queries[2].includes(sha + ':package.json'));
  assert(queries[3].includes(sha + ':bridges/vega-lite/package.json'));
  assert(!queries.some(query => query.includes('HEAD:')));
  assert.equal(entries.length, 6);
  assert(entries.every(entry => entry.sha === sha));
  assert.deepEqual(entries.find(e => e.path === 'ui/package.json'),
    { repo: a.nameWithOwner, sha, path: 'ui/package.json', manifest: ui });
});

test('archive, empty, absent root and unavailable default branch are distinct', async () => {
  const a = repo('a');
  const { entries, skipped, unknown, queries } = await run(
    page([{ ...repo('old'), isArchived: true }, { ...repo('empty'), isEmpty: true, defaultBranchRef: null },
      { ...repo('missing'), defaultBranchRef: null }, a]),
    { data: { r0: row(a, null) } },
  );
  assert.deepEqual(entries, []);
  assert.deepEqual(skipped.map(s => s.reason), ['archived', 'empty', 'no root package.json']);
  assert.deepEqual(unknown.map(s => s.repo), ['footprintjs/missing']);
  assert.doesNotMatch(queries[1], /"(old|empty|missing)"/);
});

test('an incomplete or crossed inventory is never a clean empty scan', async () => {
  const a = repo('a');
  for (const responses of [
    [page([a], 2)], [page([a, repo('A')])], [page([a, { ...repo('b'), id: a.id }])],
    [page([null])], [page([{ ...a, visibility: 'PRIVATE' }])], [page([repo('bad"name')])],
    [page([a], 2, 'after'), page([repo('b')], 3)], [{ ...page([a]), errors: [{ message: 'partial' }] }],
    [new Error('private transport details')],
  ]) {
    const { entries, unknown, queries } = await run(...responses);
    assert.deepEqual(entries, []);
    assert.equal(queries.length, responses.length);
    assert.deepEqual(unknown, [{ repo: 'footprintjs/*', reason: 'public repository inventory incomplete' }]);
  }
});

test('omissions, changed identity, errors, invalid JSON and incomplete blobs fail closed', async () => {
  const a = repo(), content = blob({ name: 'example' }), good = row(a, content);
  for (const r0 of [
    undefined, null, row(repo('other'), null), { ...good, snapshot: { oid: 'a'.repeat(40) } },
    { ...good, visibility: 'PRIVATE' }, { ...good, isArchived: true }, row(a), row(a, {}),
    row(a, { ...content, isTruncated: true }), row(a, { ...content, byteSize: 1 }),
    row(a, { text: '{', byteSize: 1, isTruncated: false }), row(a, blob([])),
  ]) {
    const result = await run(page([a]), { data: { r0 } });
    assert.deepEqual(result.entries, []);
    assert.deepEqual(result.skipped, []);
    assert.equal(result.unknown[0].repo, a.nameWithOwner);
  }
  const partial = await run(page([a]), { data: { r0: good }, errors: [{ message: 'private details' }] });
  assert.deepEqual(partial.entries, []);
  assert.deepEqual(partial.unknown, [{ repo: a.nameWithOwner, reason: 'manifest query incomplete' }]);
});

test('unsupported workspace paths cannot become queries or partial compatibility claims', async () => {
  const a = repo();
  for (const workspaces of [['packages/*'], ['../x'], ['a/../b'], ['a//b'], ['/bad'], ['x"'], ['a', 'a'], {}]) {
    const result = await run(page([a]), { data: { r0: row(a, blob({ workspaces })) } });
    assert.deepEqual(result.entries, []);
    assert.equal(result.queries.length, 2);
    assert.equal(result.unknown[0].repo, a.nameWithOwner);
  }
  const refused = await run(page([a]), { data: { r0: row(a, blob({ workspaces: ['ui', 'app'] })) } },
    { data: { r0: row(a, blob({ name: 'ui' }), null) } });
  assert.deepEqual(refused.entries, []);
  assert.equal(refused.unknown[0].repo, a.nameWithOwner);
});
