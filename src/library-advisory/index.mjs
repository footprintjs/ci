import { isCommit, isPackageName } from '../release-route/identity.mjs';
import { contractFields, verifyCatalog } from '../compatibility/catalog.mjs';
import { runComparison } from '../compatibility/run.mjs';
import { evaluate } from '../version-set/run.mjs';
import { digest } from '../version-set/selection/state.mjs';

function preview(entries, { repo, sha, manifest }) {
  if (!isCommit(sha) || typeof repo !== 'string' || !repo.startsWith('footprintjs/')) throw Error('Invalid caller');
  const source = entries.find(e => e.repo.toLowerCase() === repo.toLowerCase() && e.path === 'package.json');
  if (!source || source.manifest.private || manifest?.private || source.manifest.name !== manifest?.name) {
    throw Error('Match the public root package and repository before planning a preview.');
  }
  return source;
}

// Only validated identifiers, fixed labels, hashes and counts go to the Actions summary.
function names(rows) {
  const list = [...new Set(rows)];
  if (!list.every(isPackageName)) throw Error('Invalid package identity');
  return list.slice(0, 12).map(n => '`' + n + '`').join(', ') +
    (list.length > 12 ? ' and ' + (list.length - 12) + ' more' : '') || 'none observed';
}

export async function review(catalog, set, caller) {
  const { entries } = verifyCatalog(catalog);
  const source = caller && preview(entries, caller);
  const candidate = caller?.manifest;
  const comparison = await runComparison(catalog, { candidate: candidate && contractFields(candidate) });
  const { report, record } = await evaluate(catalog, set, { previews: source ? [candidate] : [] });
  return { source, candidate, comparison, report, record };
}

export async function advisory(catalog, set, caller) {
  const { source, candidate, comparison, report } = await review(catalog, set, caller);
  const { packages, chart } = comparison;
  const unknown = report.outcomes.filter(o => o.status === 'unknown').length;
  const lines = [
    '### Library checks · ' + (source ? 'root package preview' : 'public default branches'),
    'Advisory only. No consumer tests ran here. Existing checks and approvals still apply.',
    '',
    ...(source ? [
      'Preview of ' + names([candidate.name]) + ' at `' + caller.sha + '`. Catalog source `' + source.sha + '`.',
      'Parsed preview digest `' + digest(candidate) + '`. This preview always holds promotion.', '',
    ] : []),
    '**Declarations** · ' + chart.facts.next + ' · ' + packages.length + ' producers in ' + comparison.sources + ' observed manifests',
    '- Possible major version changes needed · ' + names(packages.filter(p => p.majorNeeded).map(p => p.name)),
    '- Consumers with new range conflicts · ' + names(packages.flatMap(p => p.newConflictRows)),
    '- Unresolved inventory entries · ' + catalog.unknown.length + ' · skipped entries · ' + catalog.skipped.length,
    '',
    '**Version set** · ' + report.next + ' · ' + report.issues.length + ' issues · ' + report.jobs.length +
      ' planned jobs · ' + unknown + ' without test evidence',
    '- Target impact including producers · ' + report.targetImpact.affected.length,
    '- First qualification wave · ' + names(report.graph.waves[0] ?? []),
    '- Combination `' + report.id + '`',
    '- Inventory digest `' + digest(catalog) + '`',
    '',
    'See footprintjs/ci docs/LIBRARY-CHECKS.md for the next checks. Missing evidence stays unknown.',
  ];
  return lines.join('\n') + '\n';
}
