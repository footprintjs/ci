import semver from 'semver';
import { clean } from '../shared/text.mjs';
import { validateManifest, verifyCatalog } from './catalog.mjs';
import { compareContract } from './contract.mjs';
import { graph, impact } from './impact.mjs';

function assess(entry, reverse, candidate, target) {
  const { repo, path, sha, manifest, npm } = entry;
  const baseline = npm?.manifest;
  const actual = candidate ?? manifest;
  const version = target ?? actual.version;
  if (!semver.valid(version)) throw Error('Expected a semantic target version');
  const changes = [];
  function compare(from, source) {
    for (const change of compareContract(from, actual)) {
      changes.push({ source, ...change });
    }
  }
  if (baseline) compare(baseline, 'npm');
  if (candidate) compare(manifest, 'branch');
  if (!baseline && !manifest.private) {
    changes.push({ source: 'npm', kind: 'unknown', field: 'baseline', reason: npm.unknown });
  }
  const breaking = changes.some(r => r.kind === 'breaking');
  const majorNeeded = changes.some(r => {
    const old = r.source === 'npm' ? baseline : undefined;
    return r.kind === 'breaking' && old && semver.valid(old.version) && semver.major(old.version) > 0
      && semver.major(version) <= semver.major(old.version);
  });
  const affected = impact(reverse, { ...actual, version });
  const previous = baseline ? impact(reverse, baseline).direct : [];
  // Compare each declaration with the published contract. A pre-existing mismatch isn't a new regression.
  for (const row of affected.direct) {
    const prior = previous.find(p => p.repo === row.repo && p.path === row.path);
    row.priorClear = Boolean(prior && !prior.conflicts.length && !prior.unknown.length);
    for (const issue of row.conflicts) {
      issue.previous = !prior || prior.unknown.some(p => p.field === issue.field) ? 'unknown'
        : prior.conflicts.some(p => p.field === issue.field) ? 'conflict' : 'no conflict detected';
    }
  }
  const step = majorNeeded ? 'Plan a major release or restore the previous contract.'
    : breaking ? 'Prepare a migration note and test the real release candidate before promotion.'
    : changes.some(r => r.kind === 'unknown') ? 'Verify the missing baseline or unsupported declaration.'
    : changes.length ? 'Review the changed public interface before testing.'
    : 'Run the installed package and consumer checks.';
  const newConflicts = affected.direct.filter(row => row.conflicts.some(c => c.previous === 'no conflict detected'));
  return {
    newConflictRows: newConflicts.map(r => r.name),
    newlyAffected: newConflicts.filter(r => r.priorClear).map(r => r.name),
    repo, path, baseSha: sha, name: manifest.name, version,
    published: baseline?.version ?? null, local: Boolean(candidate), projected: Boolean(target),
    breaking, majorNeeded, changes, step, ...affected,
  };
}

export function plan(data, { candidate, name = candidate?.name, target } = {}) {
  const { entries, observed, unknown, skipped } = verifyCatalog(data);
  if (candidate) validateManifest(candidate);
  if (candidate?.private) throw Error('Select a public library candidate');
  if ((candidate && candidate.name !== name) || (target && !name)) throw Error('Select one matching package');
  const rows = entries.filter(e => !e.manifest.private && (!name || e.manifest.name === name));
  if (!rows.length || (name && rows.length !== 1)) throw Error('Select one unambiguous package in the inventory');
  const reverse = graph(entries);
  const packages = rows.map(entry => assess(entry, reverse, candidate, target));
  return {
    observed, authorized: false, scope: 'Declared package contracts only. Archive, types and runtime tests still required.',
    sources: entries.length, unknown, skipped, packages,
  };
}

// Keep changed declarations in view. Preserve pre-existing conflicts and unresolved links in JSON.
export function summary(result) {
  const lines = [result.packages.length + ' package(s) checked against ' + result.sources + ' manifests. ' + result.scope];
  for (const { repo, reason } of result.unknown) lines.push('Unknown ' + repo + ' — ' + reason);
  for (const p of result.packages) {
    const conflicts = p.direct.filter(row => row.conflicts.some(c => c.previous === 'conflict'));
    const unresolved = p.direct.filter(row => row.unknown.length);
    if (result.packages.length > 1 && !p.changes.length && !p.newConflictRows.length && !unresolved.length) continue;
    lines.push([p.name, p.published ?? '?', '→', p.version + (p.projected ? ' (planned)' : ''),
      '·', p.direct.length, 'direct,', p.newConflictRows.length, 'with new conflicts,', conflicts.length,
      'with older conflicts,', unresolved.length, 'unresolved,', p.indirect.length, 'indirect.', p.step].join(' '));
    for (const message of new Set(p.changes.map(c => c.kind + ' ' + c.field + ' — ' + c.reason +
      (c.source === 'branch' && !p.changes.some(b => b.source === 'npm' && b.field === c.field && b.kind === c.kind)
        ? ' (compared with the branch)' : '')))) {
      lines.push(message);
    }
    const groups = new Map();
    for (const row of p.direct) for (const c of row.conflicts) {
      if (c.previous === 'conflict') continue;
      const issue = c.field.split('.').slice(1).join('.') + ' needs ' + c.needs
        + (c.previous === 'unknown' ? ' (previous support unknown)' : '');
      if (!groups.has(issue)) groups.set(issue, new Set());
      groups.get(issue).add(row.name);
    }
    for (const [issue, names] of groups) lines.push(issue + ' — ' + [...names].join(', '));
  }
  if (lines.length === 1) lines.push('No new declaration conflicts found. See JSON for existing pins and unresolved links.');
  return lines.map(s => clean(s, 510)).join('\n');
}
