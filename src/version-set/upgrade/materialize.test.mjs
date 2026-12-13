import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractFields } from '../../compatibility/catalog.mjs';
import { digest } from '../selection/state.mjs';
import { draftUpgrades } from './index.mjs';
import { materialize } from './materialize.mjs';

const repo = 'footprintjs/library';
const target = { name: 'engine', version: '15.0.0-rc.1' };
const root = { name: 'lib', version: '1.0.0', workspaces: ['ui'], scripts: { test: 'keep me' },
  dependencies: { engine: '^14' } };
const child = { name: 'ui', version: '1.0.0', peerDependencies: { engine: '^14' } };

function fixture(t, manifest = root) {
  const checkout = mkdtempSync(join(tmpdir(), 'version-set-checkout-'));
  t.after(() => rmSync(checkout, { recursive: true }));
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], {
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git('init', '-q', '--object-format=sha1');
  git('remote', 'add', 'origin', 'https://github.com/' + repo + '.git');
  mkdirSync(join(checkout, 'ui'));
  writeFileSync(join(checkout, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(checkout, 'ui/package.json'), JSON.stringify(child));
  git('add', 'package.json', 'ui/package.json');
  git('-c', 'user.name=Example', '-c', 'user.email=example@example.invalid', 'commit', '-qm', 'fixture');
  const sha = git('rev-parse', 'HEAD');
  const entries = [{ repo, path: 'package.json', sha, manifest: root }, { repo, path: 'ui/package.json', sha, manifest: child }];
  const members = entries.map(({ manifest, ...entry }) => ({ ...entry, name: manifest.name, version: manifest.version,
    manifestHash: digest([contractFields(manifest), false]) }));
  return { git, checkout, options: { checkout, repo, reviewPeers: true },
    report: { drafts: draftUpgrades(entries, [target]), targets: [target], members } };
}

test('render tracked exact bytes only and preserve unrelated fields despite a dirty tree and redirected Git environment', t => {
  const { git, checkout, report, options } = fixture(t);
  writeFileSync(join(checkout, 'package.json'), 'dirty');
  writeFileSync(join(checkout, '.gitattributes'), '*.json filter=inspect\n');
  git('config', 'filter.inspect.smudge', 'touch FILTER_RAN');
  const prior = process.env.GIT_DIR;
  process.env.GIT_DIR = join(checkout, 'missing');
  try {
    assert.deepEqual(materialize(report, options), [
      { path: 'package.json', manifest: { ...root, dependencies: { engine: target.version } } },
      { path: 'ui/package.json', manifest: { ...child, peerDependencies: { engine: '^14 || ' + target.version },
        devDependencies: { engine: target.version } } },
    ]);
  } finally {
    if (prior === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prior;
  }
  assert.equal(readFileSync(join(checkout, 'package.json'), 'utf8'), 'dirty');
  assert.equal(existsSync(join(checkout, 'FILTER_RAN')), false);
  assert.throws(() => materialize(report, { checkout, repo }), /peer/);
});

test('refuse mismatched checkout, commit, edited contracts, paths, targets and empty proposals', t => {
  const { git, checkout, report, options } = fixture(t);
  for (const change of [
    r => r.drafts.push(r.drafts[0]),
    r => { r.drafts[0].sha = 'b'.repeat(40); },
    r => { r.drafts[0].edits[0].path = '../package.json'; },
    r => { r.drafts[0].edits.length = 0; },
    r => { r.members[1].manifestHash = 'a'.repeat(64); },
    r => { r.targets[0].version = '15.0.0-rc.2'; },
  ]) {
    const edited = structuredClone(report);
    change(edited);
    assert.throws(() => materialize(edited, options));
  }
  assert.throws(() => materialize(report, { ...options, checkout: join(checkout, 'ui') }));
  git('remote', 'set-url', 'origin', 'git@github.com:footprintjs/other.git');
  assert.throws(() => materialize(report, options), /origin/);
});

test('actual root overrides block a projected workspace upgrade', t => {
  const { report, options } = fixture(t, { ...root, overrides: { engine: '14.0.0' } });
  report.drafts[0].edits = report.drafts[0].edits.filter(e => e.path === 'ui/package.json');
  assert.throws(() => materialize(report, options), /overrides/);
});

test('read the original object even when a replacement changes a field outside the public contract', t => {
  const { git, checkout, report, options } = fixture(t);
  git('remote', 'set-url', 'origin', 'git@github.com:' + repo + '.git');
  writeFileSync(join(checkout, 'alternate.json'), JSON.stringify({ ...root, scripts: { test: 'edited' } }));
  const replacement = git('hash-object', '-w', 'alternate.json');
  git('replace', git('rev-parse', 'HEAD:package.json'), replacement);
  assert.equal(JSON.parse(git('cat-file', 'blob', 'HEAD:package.json')).scripts.test, 'edited');
  assert.deepEqual(materialize(report, options)[0].manifest, { ...root, dependencies: { engine: target.version } });
});

test('no manifest is emitted for a directory that is outside the tracked workspace list', t => {
  const { report, options } = fixture(t, { ...root, workspaces: ['other'] });
  report.drafts[0].edits = report.drafts[0].edits.filter(e => e.path === 'ui/package.json');
  assert.throws(() => materialize(report, options), /workspace/);
});
