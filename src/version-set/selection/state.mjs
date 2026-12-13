import { createHash } from 'node:crypto';
import { isCommit, isPackageName } from '../../release-route/identity.mjs';
import { isRepository } from '../../shared/github.mjs';
import semver from 'semver';

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export const hash = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const integrity = v => typeof v === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(v) &&
  Buffer.from(v.slice(7), 'base64').toString('base64') === v.slice(7);
export function validLocation({ repo, path, sha }) {
  return isRepository(repo) && repo.startsWith('footprintjs/') && isCommit(sha) &&
    typeof path === 'string' && path.length <= 220 && !path.split('/').includes('node_modules') &&
    /^(?:[a-zA-Z0-9_@-][a-zA-Z0-9_@.-]*\/)*package\.json$/.test(path);
}
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
const validNames = names => Array.isArray(names) && names.length <= 512 &&
  names.every((n, i) => isPackageName(n) && (!i || names[i - 1] < n));

function checkSnapshot(set, snapshot) {
  if (snapshot === null) return;
  if (!exact(snapshot, ['id', 'members', 'proof', 'seal']) || !hash(snapshot.proof) ||
      !Array.isArray(snapshot.members) || !snapshot.members.length ||
      !validNames(snapshot.members.map(m => m.name)) ||
      snapshot.id !== combination(set, snapshot.members) ||
      snapshot.seal !== digest([snapshot.id, snapshot.proof])) throw Error('Restore the reviewed version set.');
  for (const m of snapshot.members) {
    if (!exact(m, ['name', 'version', 'repo', 'path', 'sha', 'manifestHash', 'private', 'integrity']) ||
        !validLocation(m) || typeof m.version !== 'string' || semver.valid(m.version) !== m.version ||
        !hash(m.manifestHash) || typeof m.private !== 'boolean' ||
        (m.private ? m.integrity !== null : !integrity(m.integrity) || semver.prerelease(m.version))) {
      throw Error('Restore the exact reviewed package and source identities.');
    }
  }
}

export function validateState(set) {
  if (!exact(set, ['schema', 'name', 'roots', 'current', 'previous']) || set.schema !== 1 ||
      typeof set.name !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(set.name) ||
      !validNames(set.roots) || (!set.current && set.previous !== null)) {
    throw Error('Supply a named v1 set with sorted unique roots and reviewed snapshots.');
  }
  checkSnapshot(set, set.current);
  checkSnapshot(set, set.previous);
}

export const combination = (set, members) => digest([set.schema, set.name, set.roots, members]);

// Output is always a separate proposal. Only the reviewed file in Git is an accepted base.
export function stateAfter({ set, id, members }, proof) {
  const current = { id, members, proof, seal: digest([id, proof]) };
  const proposal = { ...set, previous: set.current, current };
  validateState(proposal);
  return proposal;
}
