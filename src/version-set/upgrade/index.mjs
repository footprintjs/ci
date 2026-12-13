// Prepare review data only. The candidate record owns archive integrity and test evidence.
import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';
import { declarations } from '../../compatibility/impact.mjs';
import { isCommit, isPackageName } from '../../release-route/identity.mjs';
import { isRepository } from '../../shared/github.mjs';

const peer = 'peerDependencies';
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byLocation = (a, b) => order(a.path, b.path) || order(a.field, b.field) || order(a.key, b.key);

function checkLocation({ path, repo, sha }) {
  const parts = path.split('/');
  if (!isRepository(repo) || !isCommit(sha) || path.length > 220 || parts.pop() !== 'package.json' ||
      parts.some(p => !/^[a-zA-Z0-9_@-][a-zA-Z0-9_.-]*$/.test(p) || p === 'node_modules')) {
    throw Error('Use an exact repository commit and a literal workspace manifest path.');
  }
}

function reasonForReview(rows, manifest, overrides) {
  if (overrides) return 'Inspect repository overrides and reconcile them before changing any pin.';
  if (rows.some(r => manifest.name === r.key)) return 'Inspect the self-reference separately.';
  if (rows.some(r => /^npm:/i.test(manifest[r.field][r.key].trim()))) {
    return 'Check the purpose of this alias and keep comparison versions independent.';
  }
  if (rows.some(r => !r.range || /[^ -~]/u.test(r.spec) || !semver.minVersion(r.range))) {
    return 'Resolve the nonstandard request or empty range in the source manifest.';
  }
}

// Treat one key as a unit. An unsupported install request must never silently widen a peer.
function suggest(draft, { path, manifest }, key, rows, version, overrides) {
  if (!isPackageName(key)) throw Error('Inspect the invalid dependency key before drafting an upgrade.');
  const reason = reasonForReview(rows, manifest, overrides);
  for (const { field, spec: from, range } of rows) {
    const location = { path, field, key };
    if (reason) {
      draft.manual.push({ ...location, reason });
    } else if (field === peer) {
      if (semver.satisfies(version, range)) continue;
      draft.manual.push({ ...location, reason: 'Review the proposed peer change. Test old and new support before acceptance.' });
      draft.edits.push({ ...location, from, to: from + ' || ' + version });
    } else if (from !== version) {
      draft.edits.push({ ...location, from, to: version });
    }
  }
  if (!reason && rows.every(r => r.field === peer)) {
    draft.edits.push({ path, field: 'devDependencies', key, from: null, to: version });
  }
}

function proposal({ repo, sha, targets, edits, manual }) {
  const body = [
    'Test these exact versions against commit `' + sha + '`.',
    ...[...targets].sort().map(target => '- `' + target + '`'),
    '',
    'Check overrides, aliases and every proposed peer range before editing. Keep comparison packages pinned.',
    'Refresh the lockfile with strict peers and verify installed versions and archive integrity.',
    'Run the build, integration tests and required checks. Keep this draft open until the results are reviewed.',
  ].join('\n');
  return { repo, sha, title: 'Test the proposed dependency versions', body,
    edits: edits.sort(byLocation), manual: manual.sort(byLocation) };
}

const edgeKey = (consumer, field, key) => JSON.stringify([consumer, field, key]);

export function draftUpgrades(entries, pins, edges = []) {
  const links = new Map(edges.map(e => [edgeKey(e.consumer, e.field, e.key), e.dependency]));
  const selected = new Map();
  for (const { name, version } of pins) {
    if (!isPackageName(name) || typeof version !== 'string' || semver.valid(version) !== version || selected.has(name)) {
      throw Error('Select one exact version per package for the upgrade draft.');
    }
    selected.set(name, version);
  }
  const overrides = new Set(entries.filter(e => e.hasOverrides || Object.hasOwn(e.manifest, 'overrides'))
    .map(e => e.repo.toLowerCase()));
  const drafts = new Map();
  for (const entry of entries) {
    const { manifest, repo, sha } = entry;
    const id = repo.toLowerCase();
    for (const [key, rows] of Map.groupBy(declarations(manifest), row => row.key)) {
      const names = new Set(rows.map(r => links.get(edgeKey(manifest.name, r.field, key)) ?? r.name)
        .filter(name => name !== manifest.name && selected.has(name)));
      if (!names.size) continue;
      checkLocation(entry);
      if (!drafts.has(id)) drafts.set(id, { repo, sha, targets: new Set(), edits: [], manual: [] });
      const draft = drafts.get(id);
      for (const name of names) draft.targets.add(name + '@' + selected.get(name));
      suggest(draft, entry, key, rows, selected.get(key), overrides.has(id));
    }
  }
  return [...drafts.values()].sort((a, b) => order(a.repo, b.repo)).map(proposal);
}

// Caller supplies the verified checkout identity, full parsed manifest and independently selected pins.
// Regenerate the edit list, then use only those derived values. The PR text never supplies instructions.
export function applyDraft(draft, entry, pins, { reviewPeers = false } = {}) {
  const { repo, sha, path, manifest, hasOverrides } = entry;
  checkLocation(entry);
  if (repo !== draft.repo || sha !== draft.sha) throw Error('Refresh the draft at this exact repository commit.');
  if (Object.hasOwn(manifest, 'overrides') || hasOverrides || (path !== 'package.json' && hasOverrides !== false)) {
    throw Error('Verify root overrides before preparing a manifest change.');
  }
  const edits = draftUpgrades([entry], pins)[0]?.edits;
  if (!edits?.length || !isDeepStrictEqual(edits, draft.edits.filter(row => row.path === path))) {
    throw Error('Generate a new draft from the current manifest and candidate versions.');
  }
  if (edits.some(row => row.field === peer) && reviewPeers !== true) {
    throw Error('Inspect all proposed peer changes and explicitly accept them for testing.');
  }
  const next = { ...manifest };
  for (const { field, key, to } of edits) {
    next[field] = { ...next[field], [key]: to };
  }
  return next;
}
