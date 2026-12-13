import { parseArgs } from 'node:util';
import { evaluate } from '../src/version-set/run.mjs';
import { load, readEvidence, save } from '../src/version-set/files/index.mjs';
import { materialize } from '../src/version-set/upgrade/materialize.mjs';

const string = { type: 'string' }, flag = { type:'boolean' }, list = { ...string, multiple:true, default:[] };
let stage = 'supply --set, --offline and a new --out directory';
try {
  const { values:v } = parseArgs({ options: {
    set:string, offline:string, out:string, candidate:list, release:list, evidence:string,
    rollback:flag, checkout:string, repo:string, 'review-peers':flag,
  } });
  if (!v.set || !v.offline || !v.out || Boolean(v.checkout) !== Boolean(v.repo) ||
      v['review-peers'] && !v.checkout || v.candidate.length + v.release.length > 128) throw Error();
  stage = 'check the frozen inventory, reviewed set and package files for malformed or duplicate data';
  const catalog = load(v.offline, 16), set = load(v.set, 4);
  const previews = v.candidate.map(file => load(file)), releases = v.release.map(file => load(file));
  stage = 'check package identities, registry contracts, prior versions and rollback inputs';
  const result = await evaluate(catalog, set, {
    previews, releases, rollback:v.rollback, read: job => readEvidence(v.evidence, job),
  });
  stage = 'verify checkout origin, exact commit, overrides and peer changes before preparing edits';
  const { report:r } = result;
  const edits = v.checkout && materialize(r, { checkout:v.checkout, repo:v.repo, reviewPeers:v['review-peers'] });
  stage = 'use a new private output directory and check available space';
  save(v.out, result, edits);
  const count = status => r.outcomes.filter(row => row.status === status).length;
  console.log(r.name, r.next, '·', r.members.length, 'members ·', r.jobs.length, 'affected ·',
    r.issues.length, 'issues ·', count('pass'), 'passed ·', count('unknown'), 'unknown ·', count('fail'), 'failed');
  console.log(r.drafts.length, 'local drafts. Inspect report.json before any action. No release authority.');
  if (!['propose', 'rollback', 'unchanged'].includes(r.next)) process.exitCode = 2;
} catch {
  console.error('Cannot evaluate the version set. Please ' + stage + '. See docs/VERSION-SETS.md.');
  process.exitCode = 1;
}
