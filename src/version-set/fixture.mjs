import { digest } from './selection/state.mjs';
// Synthetic three-level chain and an unrelated package. Never used as release input.
export const state = { schema: 1, name: 'example', roots: [], current: null, previous: null };
export function row(name, version = '1.0.0', deps = {}) {
  const manifest = { name, version, ...deps };
  const dist = { integrity: 'sha512-' + Buffer.alloc(64, version[0].charCodeAt(0)).toString('base64'),
    tarball: 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz' };
  const repo = 'footprintjs/' + name.split('/').at(-1);
  return { manifest, path: 'package.json', repo, sha: version[0].repeat(40),
    npm: { manifest: { ...structuredClone(manifest), repository: 'github:' + repo, dist } } };
}
export const upgrade = (name, version) => row(name, version);
export function catalog(first = row('core')) {
  return { schema: 1, entries: [first, row('lib', '1.0.0', { peerDependencies: { core: '^1' } }),
    row('view', '1.0.0', { dependencies: { lib: '^1' } }), row('other')], unknown: [], skipped: [] };
}

export function receipt({ name, job, entry, expected }) {
  const { version } = entry.manifest;
  const packages = { '': entry.manifest };
  for (const m of expected) {
    const { dist, repository, ...manifest } = catalog().entries.find(e => e.manifest.name === m.name).npm.manifest;
    packages['node_modules/' + m.name] = { ...manifest, ...m.runtime, version:m.version,
      integrity:m.integrity, resolved:'https://registry.npmjs.org/' + m.name + '/-/' + m.name + '-' + m.version + '.tgz' };
  }
  const lock = { name, version, lockfileVersion: 3, packages };
  const runs = ['22.16.0','24.21.0'].map(node => ({
    node, lockSha256: digest(lock), logSha256: digest([job, node]),
    checks: { install:'pass', build:'pass', integration:'pass', suite:'pass' },
  }));
  return { job, sha: entry.sha, lock, runs };
}
