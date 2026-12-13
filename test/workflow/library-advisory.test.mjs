import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readWorkflow, PINS } from './support/route-workflow.mjs';

test('both agent entry points find the same release guide and offline planners', () => {
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    const text = readFileSync(file, 'utf8');
    assert.match(text, /docs\/LIBRARY-CHECKS.md/);
    assert.match(text, /npm run compat/);
    assert.match(text, /npm run sets/);
  }
  const guide = readFileSync('docs/LIBRARY-CHECKS.md', 'utf8');
  for (const file of ['COMPATIBILITY.md','VERSION-SETS.md']) assert.ok(guide.includes(file));
});

test('one advisory job uses only the pinned tool, with token confined to collection', () => {
  const { yaml, text } = readWorkflow('library-advisory.yml');
  assert.deepEqual(Object.keys(yaml.on).sort(), ['schedule','workflow_call','workflow_dispatch']);
  assert.deepEqual(yaml.permissions, {});
  assert.deepEqual(Object.keys(yaml.jobs), ['report']);
  const job = yaml.jobs.report;
  assert.deepEqual(job.permissions, { contents:'read' });
  assert.doesNotMatch(text, /secrets\.|pull_request_target|continue-on-error|npm publish/);
  const uses = job.steps.filter(s => s.uses);
  for (const s of uses) {
    const [action, sha] = s.uses.split('@');
    assert.equal(sha, PINS[action][0]);
  }
  const [tool, caller, setup] = uses;
  assert.equal(uses.length, 3);
  assert.equal(tool.with.repository, 'footprintjs/ci');
  assert.equal(tool.with.ref, '${{ job.workflow_sha }}');
  assert.equal(caller.with.ref, '${{ github.sha }}');
  assert.match(caller.if, /pull_request/);
  for (const checkout of [tool,caller]) assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(setup.with['package-manager-cache'], false);
  assert.equal(job.steps.filter(s => s.run?.includes('npm ci')).length, 1);
  const install = job.steps.find(s => s.run?.includes('npm ci'));
  assert.equal(install['working-directory'], tool.with.path);
  assert.match(install.run, /--ignore-scripts/);
  assert.equal(text.match(/github\.token/g)?.length, 1);
  const capture = job.steps.find(s => s.env?.GH_TOKEN);
  assert.equal(capture.run, 'node scripts/library-advisory.mjs collect');
  assert.ok(job.steps.find(s => s.run === 'node scripts/library-advisory.mjs report'));
});
