import semver from 'semver';
import { collect } from './collect.mjs';
import { published } from './registry.mjs';
import { isCommit, isPackageName } from '../release-route/identity.mjs';

const fields = new Set([
  'name', 'version', 'private', 'type', 'main', 'module', 'browser', 'types', 'typings', 'typesVersions',
  'exports', 'imports', 'bin', 'engines', 'os', 'cpu', 'libc', 'dependencies', 'devDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'optionalDependencies',
]);

export function contractFields(manifest) {
  return Object.fromEntries(Object.entries(manifest).filter(([key]) => fields.has(key)));
}

export function validateManifest(manifest) {
  if (!isPackageName(manifest?.name) || typeof manifest.version !== 'string' ||
      semver.valid(manifest.version) !== manifest.version || (manifest.private !== undefined && typeof manifest.private !== 'boolean')) {
    throw Error('Invalid manifest identity');
  }
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const map = manifest[field];
    if (map !== undefined && (!map || typeof map !== 'object' || Array.isArray(map) ||
      Object.values(map).some(v => typeof v !== 'string'))) throw Error('Invalid dependency table');
  }
}

// Save just the inputs used for this comparison. A replay has no authority over a future release.
export async function capture({ inventory = collect, latest = published } = {}) {
  const { entries, unknown, skipped } = await inventory();
  const rows = [];
  const names = new Set();
  for (const entry of entries) {
    const { manifest, repo, path, sha } = entry;
    try { validateManifest(manifest); } catch {
      unknown.push({ repo, reason: 'Invalid package metadata at ' + path });
      continue;
    }
    if (names.has(manifest.name)) unknown.push({ repo, reason: 'Duplicate package name ' + manifest.name });
    names.add(manifest.name);
    const npm = manifest.private ? null : await latest(entry);
    rows.push({ repo, path, sha, manifest: contractFields(manifest), npm,
      ...(Object.hasOwn(manifest, 'overrides') ? { hasOverrides: true } : {}) });
  }
  return { schema: 1, observed: new Date().toISOString(), entries: rows, unknown, skipped };
}

export function verifyCatalog(data) {
  if (data?.schema !== 1 || !Array.isArray(data.entries) || !data.entries.length ||
      !Array.isArray(data.unknown) || !Array.isArray(data.skipped)) throw Error('Incomplete inventory');
  const revisions = new Map(), paths = new Set(), packages = new Set();
  for (const { repo, path, sha, manifest, npm } of data.entries) {
    if (typeof repo !== 'string' || typeof path !== 'string' || !isCommit(sha)) throw Error('Missing source identity');
    validateManifest(manifest);
    const source = repo.toLowerCase();
    if ((revisions.has(source) && revisions.get(source) !== sha) ||
        paths.has(source + '/' + path) || packages.has(manifest.name)) throw Error('Mixed or duplicated source identity');
    revisions.set(source, sha);
    paths.add(source + '/' + path);
    packages.add(manifest.name);
    if (manifest.private ? npm !== null : !npm || Object.hasOwn(npm, 'manifest') === Object.hasOwn(npm, 'unknown')) {
      throw Error('Inconsistent registry observation');
    }
    if (npm?.manifest) {
      validateManifest(npm.manifest);
      if (npm.manifest.name !== manifest.name) throw Error('Crossed npm package');
    } else if (!manifest.private && !npm?.unknown) throw Error('Missing npm observation');
  }
  return data;
}
