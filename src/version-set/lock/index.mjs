import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';
import { isPackageName } from '../../release-route/identity.mjs';
import { declarations } from '../../compatibility/impact.mjs';

const runtimeFields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'];
const fields = [...runtimeFields, 'devDependencies'];
const map = value => value && typeof value === 'object' && !Array.isArray(value);
const exact = value => typeof value === 'string' && semver.valid(value) === value;
const refuse = reason => [{ name: 'lock', reason }];
const workspace = path => typeof path === 'string' && path.length <= 512 &&
  path.split('/').every(segment => /^[a-zA-Z0-9@_-][a-zA-Z0-9@_.-]*$/.test(segment) && segment !== 'node_modules');

function sameMaps(source, record, keys) {
  return keys.every(key => (record[key] === undefined || map(record[key])) &&
    isDeepStrictEqual(source[key] ?? {}, record[key] ?? {}));
}

function sameManifest(source, record) {
  return isPackageName(source?.name) && exact(source.version) && map(record) && !record.link &&
    source.name === record.name && source.version === record.version &&
    sameMaps(source, record, fields);
}

function consumerLocation(entry, lock) {
  const { packages: table } = lock;
  const root = entry.path === 'package.json' ? entry.manifest : entry.rootManifest;
  if (!sameManifest(root, table['']) || root.name !== lock.name || root.version !== lock.version) return null;
  if (entry.path === 'package.json') return '';
  if (typeof entry.path !== 'string' || !entry.path.endsWith('/package.json')) return null;
  const dir = entry.path.slice(0, -'/package.json'.length);
  if (!workspace(dir) || !sameManifest(entry.manifest, table[dir]) ||
    !Array.isArray(table[''].workspaces) || !table[''].workspaces.includes(dir)) return null;
  const link = table['node_modules/' + entry.manifest.name];
  return link?.link === true && link.resolved === dir ? dir : null;
}

// Resolve the closest slot before checking version or digest, including a workspace-local shadow.
const parent = dir => dir.slice(0, Math.max(0, dir.lastIndexOf('/')));
function nearest(table, dir, key) {
  for (;;) {
    const path = (dir && dir + '/') + 'node_modules/' + key;
    if (Object.hasOwn(table, path)) return path;
    if (!dir) return null;
    dir = parent(dir);
    if (dir === 'node_modules' || dir.endsWith('/node_modules')) dir = parent(dir);
  }
}

function withinComparator(path, comparisons) {
  for (let at = path.lastIndexOf('/node_modules/'); at > 0; at = path.lastIndexOf('/node_modules/', at - 1)) {
    if (comparisons.has(path.slice(0, at))) return true;
  }
  return false;
}

function matches(pin, row, key) {
  const file = pin.name.split('/').at(-1) + '-' + pin.version + '.tgz';
  return map(row) && !row.link && (row.name === undefined ? key : row.name) === pin.name &&
    row.version === pin.version && row.integrity === pin.integrity &&
    row.resolved === 'https://registry.npmjs.org/' + pin.name + '/-/' + file;
}

function checkReachable(table, dir, expected) {
  const pending = new Set([dir]), found = new Set(), problems = new Map(), comparisons = new Set();
  let visits = 0;
  for (const location of pending) {
    const row = table[location];
    if (!map(row) || location.length > 2048 || location.split('/').length > 96 ||
      fields.some(key => row[key] !== undefined && !map(row[key]))) return refuse('Recreate the malformed lock.');
    for (const { name, key, field, range } of declarations(row)) {
      if (++visits > 200000) return refuse('Inspect this dependency graph separately.');
      // Historical dev aliases have independent subtrees and cannot witness a canonical pin.
      if (field === 'devDependencies' && location !== dir) continue;
      if (!isPackageName(key)) return refuse('Check unsupported dependency names.');
      const path = nearest(table, location, key);
      const pin = expected.get(name);
      if (expected.has(key) && name !== key) problems.set(key, 'Resolve the crossed package alias.');
      if (field === 'devDependencies' && key !== name) {
        if (path && table[path]?.dev === true && table[path].name === name) comparisons.add(path);
        continue;
      }
      if (pin) {
        found.add(name);
        if (!range || !semver.satisfies(pin.version, range)) problems.set(name, 'Review the requested dependency range.');
        if (!path || !matches(pin, table[path], key)) problems.set(name, 'Refresh the locked version, source and integrity.');
      }
      if (!path) continue;
      const target = table[path];
      if (target?.link) {
        if (workspace(target.resolved) && table[target.resolved]?.name === name &&
          Array.isArray(table[''].workspaces) && table[''].workspaces.includes(target.resolved)) {
          pending.add(target.resolved);
        }
      } else if (range && exact(target?.version) && semver.satisfies(target.version, range) &&
        (target.name === undefined ? key : target.name) === name) {
        pending.add(path);
      }
    }
  }
  // A comparator reached through any ordinary dependency is no longer isolated.
  for (const path of pending) comparisons.delete(path);
  checkCopies(table, expected, comparisons, pending, problems);
  for (const name of expected.keys()) {
    if (!found.has(name)) problems.set(name, 'Supply a reachable locked dependency.');
  }
  return [...problems.keys()].sort().map(name => ({ name, reason: problems.get(name) }));
}

function checkCopies(table, expected, comparisons, pending, problems) {
  // Check canonical slots and every reached alias. A development-only comparator
  // outside the runtime walk must neither witness nor invalidate a current pin.
  for (const [path, record] of Object.entries(table)) {
    const key = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path)?.[1];
    if (!key) continue; // Checkout roots are sources, never downloaded package slots.
    const pin = expected.get(key) ?? (pending.has(path) && expected.get(record?.name));
    if (!pin || withinComparator(path, comparisons)) continue;
    if (!matches(pin, record, key)) {
      problems.set(pin.name, 'Refresh the locked version, source and integrity.');
    } else if (!sameMaps(pin.runtime, record, runtimeFields)) {
      // Check each copy once. A second path to a peer cannot excuse a dropped dependency.
      problems.set(pin.name, 'Match the locked runtime declarations to the selected package.');
    }
  }
}

// Pure lockfile evidence. No registry fetches, file resolution, install or credential handling.
export function checkLock(entry, pins, lock) {
  if (!entry || ![2, 3].includes(lock?.lockfileVersion) || !map(lock.packages) ||
    Object.keys(lock.packages).length > 32768 ||
    Object.keys(lock.packages).some(path => path.length > 2048)) {
    return refuse('Supply a bounded npm v2 or v3 package lock.');
  }
  const table = lock.packages;
  const dir = consumerLocation(entry, lock);
  if (dir === null) return refuse('Refresh the root and workspace lock against this exact manifest.');
  if (!Array.isArray(pins) || pins.length > 512) return refuse('Supply the expected family pins.');
  const expected = new Map();
  for (const pin of pins) {
    if (!isPackageName(pin?.name) || !exact(pin.version) || expected.has(pin.name) ||
      typeof pin.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(pin.integrity)) {
      return refuse('Use one exact version and SHA-512 per package.');
    }
    if (!map(pin.runtime) || Object.keys(pin.runtime).some(key =>
      !runtimeFields.includes(key) || !map(pin.runtime[key]))) {
      return refuse('Supply the runtime declaration maps for every selected package.');
    }
    expected.set(pin.name, pin);
  }
  return expected.size ? checkReachable(table, dir, expected) : [];
}
