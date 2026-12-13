import semver from 'semver';
import { execute } from '../release-route/chart/execute.mjs';
import { captureRecord } from '../record.mjs';
import { selection, stateAfter } from './selection/index.mjs';
import { digest } from './selection/state.mjs';
import { examine, checks, runtimes } from './evidence/index.mjs';
import { versionChart } from './chart.mjs';

// Give the release process only the decision, counts, and digests. The detailed report stays local.
export async function evaluate(catalog, set, options = {}) {
  let plan, outcomes;
  const chart = versionChart({
    select(scope) {
      plan = selection(catalog, set, options);
      scope.combination = plan.id;
      scope.issues = plan.issues.length;
      scope.issuesDigest = digest(plan.issues);
      scope.unchanged = Number(plan.changed.length === 0);
      scope.rollback = Number(plan.rollback);
      scope.prereleases = plan.members.filter(m => !m.private && semver.prerelease(m.version)).length;
    },
    verify(scope) {
      if (scope.combination !== plan.id) throw Error('Rebuild the version-set plan.');
      outcomes = plan.jobs.map(job => examine(job, options.read?.(job)));
      scope.proof = digest(outcomes);
      scope.failures = outcomes.filter(r => r.status === 'fail').length;
      scope.missing = outcomes.filter(r => r.status === 'unknown').length;
    },
  });
  const { snapshot, failure } = await execute(chart);
  if (failure) throw failure.error;
  const record = captureRecord({ snapshot, structure: chart.buildTimeStructure, completed:true });
  const { next, proof } = snapshot.sharedState;
  if (!record.complete || !next) throw Error('Incomplete version-set decision. Recollect the evidence.');
  const { id, members, changed, graph, drafts, issues } = plan;
  const jobs = plan.jobs.map(({ name, job, entry, expected }) => ({
    job, name, repo: entry.repo, sha: entry.sha, path: entry.path, pins: expected.map(p => p.name),
  }));
  const report = {
    schema: 1, authorized: false, name: set.name, roots: set.roots, next, prior: set.current?.id ?? null,
    id, members, changed, issues, drafts, targets: plan.targets, targetImpact: plan.targetImpact, jobs, checks, runtimes, outcomes, proof,
    graph: { ...graph, edges: graph.edges.map(({ consumer, dependency, field, key }) => ({ consumer, dependency, field, key })) },
  };
  const proposal = ['rollback','propose'].includes(next) ? stateAfter(plan, proof) : null;
  return { report, record, proposal };
}
