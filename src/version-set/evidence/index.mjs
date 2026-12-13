import semver from 'semver';
import { checkLock } from '../lock/index.mjs';
import { digest, hash } from '../selection/state.mjs';

export const runtimes = [22, 24];
export const checks = ['install', 'build', 'integration', 'suite'];
const exact = (o, fields) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === fields.length && fields.every(f => Object.hasOwn(o, f));

export function examine(task, receipt) {
  const { name, job, entry, expected } = task;
  const unknown = reason => ({ name, job, status: 'unknown', reason });
  if (!exact(receipt, ['job', 'sha', 'lock', 'runs']) || receipt.job !== job || receipt.sha !== entry.sha ||
      !Array.isArray(receipt.runs) || receipt.runs.length !== runtimes.length) {
    return unknown('Supply one matching receipt and lock covering both Node versions.');
  }
  const problems = checkLock(entry, expected, receipt.lock);
  if (problems.length) return { ...unknown('Reconcile the locked packages.'), problems };
  const lockSha256 = digest(receipt.lock);
  const seen = new Set(), failures = [];
  let incomplete = false;
  for (const run of receipt.runs) {
    if (!exact(run, ['node', 'checks', 'lockSha256', 'logSha256']) || !hash(run.logSha256) ||
        typeof run.node !== 'string' || semver.valid(run.node) !== run.node || semver.prerelease(run.node) ||
        !runtimes.includes(semver.major(run.node)) || seen.has(semver.major(run.node)) ||
        run.lockSha256 !== lockSha256 || !exact(run.checks, checks)) {
      return unknown('Match each runtime and proof digest to the exact lock.');
    }
    if (task.engines.some(range => typeof range !== 'string' || !range.trim() || range.length > 512 ||
        !semver.satisfies(run.node, range))) return unknown('Run the checks on a supported Node version.');
    seen.add(semver.major(run.node));
    for (const check of checks) {
      if (run.checks[check] === 'fail') failures.push({ node: run.node, check });
      else if (run.checks[check] !== 'pass') incomplete = true;
    }
  }
  if (incomplete && !failures.length) return unknown('Supply every required build and test result.');
  return { name, job, status: failures.length ? 'fail' : 'pass', failures,
    lockSha256, runs: receipt.runs.map(r => ({ node:r.node, logSha256:r.logSha256 })),
    receiptSha256: digest(receipt) };
}
