import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog, state } from '../../src/version-set/fixture.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-check-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const file = (path, value) => writeFileSync(join(root,path), JSON.stringify(value));
  file('catalog.json', catalog());
  file('state.json', state);
  const output = join(root, 'report.json');
  const run = (...dirs) => spawnSync(process.execPath, ['scripts/review-libraries.mjs',
    '--offline', join(root, 'catalog.json'), '--set', join(root, 'state.json'), '--out', output,
    ...dirs.flatMap(dir => ['--checkout', dir])], { encoding:'utf8' });
  function repo(name, extra = {}, origin = name) {
    const dir = join(root, name);
    mkdirSync(dir);
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], {encoding:'utf8'}).trim();
    git('init', '-q');
    git('remote', 'add', 'origin', 'https://github.com/footprintjs/' + origin + '.git');
    file(name + '/package.json', { name, version:'2.0.0', ...extra });
    git('add', 'package.json');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false',
      'commit','-qm','fixture');
    return {dir, sha:git('rev-parse','HEAD')};
  }
  return {run, repo, output, file};
}

test('one offline command records both charts for each committed manifest in isolation', t => {
  const {run, repo, output, file} = setup(t);
  const a = repo('core', {scripts:{preinstall:'never-display-this'}});
  const b = repo('other');
  file('core/package.json', {name:'other', version:'5.0.0'});
  const result = run(a.dir, b.dir);
  assert.equal(result.status, 2, result.stderr);
  const text = readFileSync(output, 'utf8');
  const {authorized, previews} = JSON.parse(text);
  assert.equal(authorized, false);
  assert.deepEqual(previews.map(p => p.sha), [a.sha, b.sha]);
  assert.deepEqual(previews.map(p => p.affected), [3, 1]);
  assert.deepEqual(previews.map(p => p.newConflicts), [1, 0]);
  assert.ok(previews.every(p => p.contract.decisions.length && p.versionSet.complete && p.next === 'hold'));
  assert.doesNotMatch(text + result.stdout, /never-display-this/);
  assert.equal(run(a.dir).status, 1);
  assert.equal(readFileSync(output, 'utf8'), text);
});

test('a crossed origin, repeated package or private caller refuses the whole report', t => {
  const {run, repo, output} = setup(t);
  const a = repo('core');
  for (const b of [repo('lib', {}, 'core'), repo('view', {private:true}), a]) {
    assert.equal(run(a.dir, b.dir).status, 1);
    assert.equal(existsSync(output), false);
  }
});
