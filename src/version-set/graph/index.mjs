import { posix } from 'node:path';
import { declarations } from '../../compatibility/impact.mjs';
import { isPackageName } from '../../release-route/identity.mjs';
import { schedule } from './schedule.mjs';

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const location = (repo, path) => JSON.stringify([repo?.toLowerCase(), path]);

function workspaceName(entry, row, locations) {
  const alias = /^workspace:((?:@[^/]+\/)?[^@]+)@.+$/.exec(row.spec);
  if (alias) return alias[1];
  const spec = row.spec.trim();
  const relative = /^(?:file|link):([^/].*)$/i.exec(spec)?.[1] ??
    /^(?:workspace:)?(\.\.?(?:\/.*)?)$/i.exec(spec)?.[1];
  if (relative && entry.path && entry.repo) {
    const manifest = posix.join(posix.dirname(entry.path), relative, 'package.json');
    return locations.get(location(entry.repo, manifest)) ?? row.name;
  }
  return row.name;
}

// Caller supplies verified inventory rows. Raw specs stay local to the comparison.
export function dependencyPlan(entries, changed) {
  if (!Array.isArray(entries) || entries.length > 512) throw Error('Use at most 512 packages per catalog');
  const locations = new Map(), consumers = new Map();
  for (const { repo, path, manifest: { name } } of entries) {
    if (!isPackageName(name) || consumers.has(name)) throw Error('Use unique package names');
    consumers.set(name, new Set());
    if (repo && path) locations.set(location(repo, path), name);
  }
  if (!Array.isArray(changed) || changed.length > entries.length || new Set(changed).size !== changed.length ||
      changed.some(name => !consumers.has(name))) throw Error('Select distinct packages present in the inventory');

  const edges = [];
  let count = 0;
  for (const entry of entries) {
    const consumer = entry.manifest.name;
    for (const row of declarations(entry.manifest)) {
      if (++count > 16384) throw Error('Use at most 16384 dependency declarations per catalog');
      const dependency = workspaceName(entry, row, locations);
      if (!consumers.has(dependency)) continue;
      consumers.get(dependency).add(consumer);
      edges.push({ consumer, dependency, field: row.field, key: row.key, spec: row.spec });
    }
  }
  edges.sort((a, b) => compare(a.consumer, b.consumer) || compare(a.dependency, b.dependency)
    || compare(a.field, b.field) || compare(a.key, b.key));

  // Each package enters the queue once, even for diamonds and cycles.
  const seen = new Set(changed);
  for (const name of seen) for (const consumer of consumers.get(name)) seen.add(consumer);
  const affected = [...seen].sort();
  return { edges, affected, ...schedule(affected, edges) };
}
