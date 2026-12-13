const advice = {
  failed: 'Check the failing jobs and compare with the previously accepted set.',
  hold: 'Resolve the declaration and package issues before relying on integration results.',
  verify: 'Supply exact locks and results for every outstanding job.',
  unchanged: 'No membership or package changes since the recorded combination.',
  candidate: 'Prerelease checks are complete. Check the final archive separately.',
  propose: 'Review the proposed version file and the original test evidence.',
  rollback: 'Review the proposal to restore the previous combination.',
};

export function summary(report) {
  const { name, next, issues, drafts, targetImpact, jobs, outcomes, members } = report;
  const lines = [
    '# ' + name + ' · ' + next, '', advice[next], '',
    members.length + ' members · ' + targetImpact.affected.length + ' packages in the target impact · ' +
      jobs.length + ' qualification jobs · ' + issues.length + ' findings', '',
    'Targets include the selected producers. A new set needs evidence for every member.',
    'No merge, publication or external write is authorized.', '',
    '## Test order', '',
  ];
  report.graph.waves.forEach((wave, i) => lines.push((i + 1) + '. ' + wave.join(', ')));
  for (const cycle of report.graph.cycles) lines.push('- Review together — ' + cycle.join(', '));
  if (issues.length) lines.push('', '## Resolve first', '');
  for (const issue of issues) {
    const who = [issue.name, issue.field, issue.dependency].filter(Boolean).join(' → ');
    lines.push('- ' + issue.kind + ' ' + who + ' — ' + issue.reason);
  }
  if (drafts.length) lines.push('', '## Local upgrade proposals', '');
  for (const d of drafts) lines.push('- ' + d.repo + ' — ' + d.edits.length + ' edits, ' + d.manual.length + ' review items');
  if (jobs.length) lines.push('', '## Consumer checks', '');
  for (const result of outcomes) {
    const detail = result.reason ?? result.failures.map(row => row.node + ' ' + row.check).join(', ');
    lines.push('- ' + result.name + ' — ' + result.status + (detail ? ' — ' + detail : ''));
  }
  lines.push('', 'See report.json for exact versions, source commits, proposed edits and job IDs.', '');
  return lines.join('\n');
}
