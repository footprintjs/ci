import { flowChart, decide } from 'footprintjs';
import { execute } from '../release-route/chart/execute.mjs';
import { plan } from './report.mjs';

// Only bounded facts enter the decision. The full comparison stays alongside the recorded branch.
export async function runComparison(catalog, options) {
  let report;
  const chart = flowChart('Compare the public declarations', scope => {
    report = plan(catalog, options);
    const rows = report.packages;
    scope.major = rows.filter(p => p.majorNeeded).length;
    scope.changes = rows.filter(p => p.changes.length || p.newConflictRows.length).length;
    scope.unknown = report.unknown.length + rows.filter(p =>
      p.changes.some(c => c.kind === 'unknown') ||
      p.direct.some(d => d.unknown.length || d.conflicts.some(c => c.previous === 'unknown'))).length;
    scope.existing = rows.filter(p => p.direct.some(d => d.conflicts.some(c => c.previous === 'conflict'))).length;
  }, 'compare-contracts')
    .addDeciderFunction('What must happen before testing?', scope => decide(scope, [
      { when: { major: { gt: 0 } }, then: 'major', label: 'Stable support would be lost within a major' },
      { when: { unknown: { gt: 0 } }, then: 'verify', label: 'Some declarations are unresolved' },
      { when: { changes: { gt: 0 } }, then: 'review', label: 'A declaration needs review' },
      { when: { existing: { gt: 0 } }, then: 'existing', label: 'An existing mismatch needs classification' },
    ], { branch: 'exercise', label: 'Test the actual package' }), 'choose-next-check')
      .addFunctionBranch('major', 'Plan a major or restore compatibility', s => { s.next = 'major'; })
      .addFunctionBranch('verify', 'Resolve incomplete evidence', s => { s.next = 'verify'; })
      .addFunctionBranch('review', 'Check the affected contracts', s => { s.next = 'review'; })
      .addFunctionBranch('existing', 'Separate existing failures', s => { s.next = 'existing'; })
      .addFunctionBranch('exercise', 'Run installed tests', s => { s.next = 'exercise'; })
      .setDefault('exercise')
      .end()
    .build();
  const { snapshot, control, failure } = await execute(chart);
  if (failure) throw failure.error;
  const decisions = control.getDecisions();
  const facts = snapshot.sharedState;
  if (!facts.next || !decisions.length) throw Error('No compatibility decision recorded');
  return { ...report, chart: { runId: snapshot.runId, facts, decisions } };
}
