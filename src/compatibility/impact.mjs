// A range conflict can disprove compatibility. Even a perfect range match still needs a real install.
import semver from 'semver';

const sections = ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies'];

export function declarations(manifest) {
  const rows = [];
  for (const field of sections) {
    for (const [key, value] of Object.entries(manifest[field] ?? {})) {
      const alias = typeof value === 'string' && /^npm:((?:@[^/]+\/)?[^@]+)(?:@(.*))?$/is.exec(value.trim());
      const spec = alias ? alias[2] || '*' : value;
      const range = typeof spec === 'string' && spec.length <= 512 && spec.trim() && semver.validRange(spec);
      rows.push({ name: alias ? alias[1] : key, key, field, spec, range });
    }
  }
  return rows;
}

export function graph(entries) {
  const reverse = new Map();
  for (const entry of entries) {
    const rows = declarations(entry.manifest);
    for (const name of new Set(rows.map(r => r.name))) {
      if (!reverse.has(name)) reverse.set(name, []);
      reverse.get(name).push({ entry, rows });
    }
  }
  return reverse;
}

// npm's intersects() alone can accept a gap between adjacent patches. Demand a concrete witness.
function overlaps(left, right) {
  const a = new semver.Range(left), b = new semver.Range(right);
  if (a.set.length * b.set.length > 64) return undefined;
  for (const x of a.set) for (const y of b.set) {
    const v = semver.minVersion([...x, ...y].join(' '));
    if (v && a.test(v) && b.test(v)) return true;
  }
  return semver.intersects(a, b) ? undefined : false;
}

// Check the version and the shared peers separately. Matching engine versions alone missed the reader break.
function inspect({ entry, rows }, candidate) {
  const conflicts = [], unknown = [];
  const peers = candidate.peerDependencies ?? {};
  for (const { name, field, key, spec, range } of rows) {
    const engine = name === candidate.name;
    if (!engine && !Object.hasOwn(peers, key)) continue;
    if (!engine && key !== name) {
      unknown.push({ field: field + '.' + key, reason: 'Check the identity of the aliased peer.' });
      continue;
    }
    const target = engine ? candidate.version : peers[name];
    const label = field + '.' + key;
    if (!range || !semver.minVersion(range) || typeof target !== 'string' || !target.trim() || target.length > 512 ||
        !(engine ? semver.valid(target) : semver.validRange(target) && semver.minVersion(target))) {
      unknown.push({ field: label, reason: 'Resolve the local link, tag or unsupported spec in a strict install.' });
      continue;
    }
    const match = engine ? semver.satisfies(target, range) : overlaps(range, target);
    if (match === undefined) {
      unknown.push({ field: label, reason: 'No verified shared version. Check an exact installed version.' });
    } else if (!match) {
      conflicts.push({ field: label, requested: spec, needs: target, kind: engine ? 'version' : 'shared peer' });
    }
  }
  const { repo, path, sha, manifest } = entry;
  return { repo, path, sha, name: manifest.name, conflicts, unknown };
}

export function impact(reverse, candidate) {
  const direct = (reverse.get(candidate.name) ?? []).filter(({ entry }) =>
    entry.manifest.name !== candidate.name).map(link => inspect(link, candidate));
  const seen = new Set([candidate.name, ...direct.map(r => r.name)]);
  const indirect = [];
  for (const via of seen) {
    for (const { entry } of reverse.get(via) ?? []) {
      const name = entry.manifest.name;
      if (name && !seen.has(name)) {
        seen.add(name);
        indirect.push({ name, via, repo: entry.repo, path: entry.path, sha: entry.sha });
      }
    }
  }
  return { direct, indirect };
}
