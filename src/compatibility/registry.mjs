import { isRepository } from '../shared/github.mjs';
import { boundedGet, HttpFailure } from '../shared/http.mjs';
import semver from 'semver';
import { isPackageName } from '../release-route/identity.mjs';
import strictJson from '../release-route/archive/strict-json.cjs';

const origin = 'https://registry.npmjs.org';
const fields = [
  'name', 'version', 'type', 'main', 'module', 'browser', 'types', 'typings', 'typesVersions',
  'exports', 'imports', 'bin', 'sideEffects', 'engines', 'os', 'cpu', 'libc', 'dependencies',
  'peerDependencies', 'peerDependenciesMeta', 'optionalDependencies', 'bundleDependencies',
  'bundledDependencies',
];
const pick = (doc, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(doc, k)).map(k => [k, doc[k]]));
const publicName = name => isPackageName(name) && !['node_modules', 'favicon.ico'].includes(name);

export function matchesRepo(repository, { repo, path }) {
  const url = typeof repository === 'string' ? repository : repository?.url;
  if (typeof url !== 'string' || (repository?.type !== undefined && repository.type !== 'git')) return false;
  // Match the literal GitHub path. No userinfo, path normalization, fragments or alternate hosts.
  const match = /^(?:(?:git\+)?https:\/\/github\.com\/|github:)([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url);
  if (match?.[1].toLowerCase() !== repo.toLowerCase()) return false;
  const dir = repository.directory;
  return dir === undefined || (typeof dir === 'string' && (dir === '.' ? 'package.json' : dir + '/package.json') === path);
}

// A public metadata comparison only. Matching declarations do not authenticate an archive.
export async function published(entry, { fetcher = globalThis.fetch } = {}) {
  const { manifest, repo } = entry ?? {};
  const name = manifest?.name;
  if (!isRepository(repo) || !repo.startsWith('footprintjs/') || !publicName(name) ||
      (manifest.private !== undefined && manifest.private !== false) || manifest.publishConfig?.access === 'restricted') {
    return { unknown: 'public package identity unavailable' };
  }
  try {
    const { status, bytes } = await boundedGet({
      fetcher: (url, init) => fetcher(url, { ...init, credentials: 'omit' }),
      url: `${origin}/${name.replace('/', '%2f')}/latest`, headers: { accept: 'application/json' },
      maxBytes: 1024 * 1024, timeoutMs: 10000,
    });
    if (status !== 200) return { unknown: status === 404 ? 'npm latest not found' : 'npm latest unavailable' };
    const doc = strictJson.parseStrictJson(bytes);
    if (doc.name !== name || typeof doc.version !== 'string' || semver.valid(doc.version) !== doc.version || (doc.private !== undefined && doc.private !== false)) {
      return { unknown: 'npm name or version unverified' };
    }
    if (!matchesRepo(doc.repository, entry)) return { unknown: 'npm repository unverified' };
    const tarball = `${origin}/${name}/-/${name.split('/').at(-1)}-${doc.version}.tgz`;
    if (doc.dist?.tarball !== tarball || typeof doc.dist.integrity !== 'string' ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(doc.dist.integrity)) return { unknown: 'npm distribution unverified' };
    const repository = typeof doc.repository === 'string' ? doc.repository : pick(doc.repository, ['type', 'url', 'directory']);
    return { manifest: { ...pick(doc, fields), repository, dist: pick(doc.dist, ['integrity', 'tarball', 'shasum']) } };
  } catch (error) {
    return { unknown: error instanceof HttpFailure ? 'npm request ' + error.kind : 'npm metadata unreadable' };
  }
}
