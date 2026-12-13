import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';
import { contractFields, verifyCatalog, validateManifest } from '../../compatibility/catalog.mjs';
import { matchesRepo } from '../../compatibility/registry.mjs';
import { isPackageName } from '../../release-route/identity.mjs';
import { dependencyPlan } from '../graph/index.mjs';
import { draftUpgrades } from '../upgrade/index.mjs';
import { combination, digest, integrity, validateState, validLocation } from './state.mjs';
export { stateAfter } from './state.mjs';

const byName = (a, b) => a.manifest.name < b.manifest.name ? -1 : 1;
function sameContract(source, published) {
  const read = doc => {
    const fields = contractFields(doc);
    delete fields.devDependencies;
    delete fields.private;
    return fields;
  };
  // Registry metadata may sort subpaths. Within a condition map the first match wins.
  const subpaths = obj => Object.keys(obj).some(k => k.startsWith('.') || k.startsWith('#'));
  const sameOrder = (a, b) => !a || typeof a !== 'object' ||
    ((subpaths(a) || isDeepStrictEqual(Object.keys(a), Object.keys(b))) &&
      Object.keys(a).every(k => sameOrder(a[k], b[k])));
  return isDeepStrictEqual(read(source), read(published)) &&
    sameOrder(source.exports, published.exports) && sameOrder(source.imports, published.imports);
}
function observed(entry, doc) {
  const { name, version } = entry.manifest;
  const tarball = 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz';
  return doc && doc.name === name && doc.version === version && !doc.private &&
    doc.dist?.tarball === tarball && integrity(doc.dist.integrity) && matchesRepo(doc.repository, entry) &&
    sameContract(entry.manifest, doc);
}

// Roots select independent combinations. The full comparison still sees all library declarations.
export function closure(roots, edges, installed = false) {
  const names = new Set(roots);
  const outgoing = Map.groupBy(edges, e => e.consumer);
  for (const name of names) for (const e of outgoing.get(name) ?? []) {
    if (installed && e.field === 'devDependencies' && (!roots.includes(name) || e.key !== e.dependency)) continue;
    names.add(e.dependency);
  }
  return names;
}

function sources(data, previews, releases) {
  const { entries } = verifyCatalog(data);
  const replacements = new Map();
  for (const doc of [...previews, ...releases]) {
    validateManifest(doc);
    if (doc.private || replacements.has(doc.name) ||
        !entries.some(e => e.manifest.name === doc.name && !e.manifest.private)) {
      throw Error('Select a public package once and include it in the inventory.');
    }
    replacements.set(doc.name, doc);
  }
  const overrides = new Set(entries.filter(e => e.hasOverrides || Object.hasOwn(e.manifest, 'overrides'))
    .map(e => e.repo.toLowerCase()));
  return entries.map(e => {
    if (!validLocation(e)) throw Error('Refresh the inventory with exact public source paths.');
    const { name } = e.manifest;
    const doc = replacements.get(name);
    const preview = !!doc && previews.includes(doc);
    const manifest = preview ? contractFields(doc) : e.manifest;
    const release = doc ?? e.npm?.manifest;
    if (doc && !preview && e.npm?.manifest?.version === doc.version &&
        (!observed(e, e.npm.manifest) || e.npm.manifest.dist?.integrity !== doc.dist?.integrity)) {
      throw Error('Reconcile contradictory registry observations.');
    }
    if (doc && !preview && !observed(e, doc)) throw Error('Match the registry pin to its source and integrity.');
    return { ...e, manifest, preview, release, hasOverrides: overrides.has(e.repo.toLowerCase()) };
  }).sort(byName);
}

function member(entry, issues) {
  const { manifest, repo, path, sha, preview, release, hasOverrides } = entry;
  const { name, version } = manifest;
  const local = !!manifest.private;
  const matched = !local && !preview && observed(entry, release);
  if (preview) issues.push({ name, kind: 'preview', reason: 'Collect the exact source and registry release before qualification.' });
  else if (!local && !matched) issues.push({ name, kind: 'registry', reason: 'Match the source version, declarations and npm archive.' });
  return { name, version, repo, path, sha, private: local,
    manifestHash: digest([contractFields(manifest), hasOverrides]), integrity: matched ? release.dist.integrity : null };
}

function changedMembers(members, current, issues) {
  const old = new Map(current?.members.map(m => [m.name, m]));
  const changed = [];
  for (const m of members) {
    const prior = old.get(m.name);
    old.delete(m.name);
    if (isDeepStrictEqual(m, prior)) continue;
    changed.push(m.name);
    if (prior && (m.repo !== prior.repo || m.path !== prior.path || m.private !== prior.private ||
        (m.version === prior.version && prior.integrity !== m.integrity))) {
      issues.push({ name: m.name, kind: 'identity', reason: 'Reconcile changed ownership or archive bytes before proposing a new baseline.' });
    }
  }
  for (const name of old.keys()) issues.push({ name, kind: 'missing', reason: 'Restore the missing member or review the change of scope separately.' });
  return changed;
}

function inspectEdges(edges, members, issues) {
  const index = new Map(members.map(m => [m.name, m]));
  const canonical = new Set(edges.filter(e => e.key === e.dependency).map(e => e.consumer + ':' + e.key));
  for (const { consumer: name, dependency, key, field, spec } of edges) {
    const { version } = index.get(dependency);
    if (!isPackageName(key)) throw Error('Review an unsupported dependency key.');
    if (key !== dependency && field === 'devDependencies' && semver.validRange(spec) &&
        (name === dependency || canonical.has(name + ':' + dependency))) continue; // independent comparator
    if (index.get(dependency).private || name === dependency || key !== dependency || !spec.trim() || spec.length > 512 || !semver.validRange(spec)) {
      issues.push({ name, dependency, field, kind: 'unknown', reason: 'Resolve the alias, workspace or local link before qualification.' });
    } else if (!semver.satisfies(version, spec)) {
      issues.push({ name, dependency, field, kind: 'range', reason: 'Test the proposed dependency version and update the incompatible declaration.' });
    }
  }
}

export function selection(data, set, { previews = [], releases = [], rollback = false } = {}) {
  validateState(set);
  const all = sources(data, previews, releases);
  const allEdges = dependencyPlan(all, []).edges;
  const names = closure(set.roots, allEdges);
  const entries = set.roots.length ? all.filter(e => names.has(e.manifest.name)) : all;
  if (!entries.length || (set.roots.length && names.size !== entries.length) ||
      [...previews, ...releases].some(doc => set.roots.length && !names.has(doc.name))) {
    throw Error('Include every named root and target in the selected combination.');
  }
  const issues = [];
  if (data.unknown.length) issues.push({ kind: 'inventory', reason: 'Repeat the incomplete inventory before qualification.' });
  const members = entries.map(entry => member(entry, issues));
  const id = combination(set, members);
  if (rollback && id !== set.previous?.id) throw Error('Restore the previous exact source and registry snapshot for rollback.');
  // Always requalify the entire earlier combination, even if the only delta is a removed member.
  const changed = rollback ? members.map(m => m.name) : changedMembers(members, set.current, issues);
  if (!rollback && set.current && members.some(m => {
    const old = set.current.members.find(x => x.name === m.name);
    return old && !m.private && semver.lt(m.version, old.version);
  })) issues.push({ kind: 'downgrade', reason: 'Use rollback with the previous approved snapshot.' });
  const graph = dependencyPlan(entries, changed);
  inspectEdges(graph.edges, members, issues);
  const pins = members.filter(m => !m.private && m.integrity).map(m => {
    const { manifest } = entries.find(e => e.manifest.name === m.name);
    const fields = ['peerDependencies', 'peerDependenciesMeta', 'dependencies', 'optionalDependencies'];
    return { ...m, runtime: Object.fromEntries(fields.filter(k => manifest[k]).map(k => [k, manifest[k]])) };
  });
  const targets = [...previews, ...releases].map(d => d.name);
  const proposed = members.filter(m => !m.private && (targets.length ? targets : changed).includes(m.name));
  const drafts = draftUpgrades(entries, proposed, graph.edges);
  const { waves, affected } = dependencyPlan(entries, proposed.map(m => m.name));
  const roots = new Map(all.filter(e => e.path === 'package.json').map(e => [e.repo, e.manifest]));
  const jobs = graph.affected.map(name => {
    const entry = entries.find(e => e.manifest.name === name);
    const deps = closure([name], graph.edges, true);
    const returnsToSelf = graph.edges.some(e => e.dependency === name && deps.has(e.consumer) &&
      e.field !== 'devDependencies');
    const expected = pins.filter(p => deps.has(p.name) && (p.name !== name || returnsToSelf));
    const job = digest(['library-tests-v1', set.current?.seal ?? null, id, rollback, name]);
    const engines = entries.filter(e => deps.has(e.manifest.name) && e.manifest.engines !== undefined)
      .map(({ manifest: { engines } }) => {
        if (!engines || typeof engines !== 'object' || Array.isArray(engines)) return null;
        return Object.hasOwn(engines, 'node') ? engines.node : '*';
      });
    return { name, job, entry: { ...entry, rootManifest: roots.get(entry.repo) }, expected, engines };
  });
  return { id, set, members, graph, jobs, drafts, changed, issues, rollback,
    targetImpact: { waves, affected }, targets: proposed.map(({ name, version }) => ({ name, version })) };
}
