import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { verifyCatalog } from '../src/compatibility/catalog.mjs';
import { review } from '../src/library-advisory/index.mjs';
import { load } from '../src/version-set/files/index.mjs';
import { digest } from '../src/version-set/selection/state.mjs';
import { committedRoot } from '../src/version-set/upgrade/materialize.mjs';

const string = { type:'string' };
let remedy = 'Supply --offline, --out and one to sixteen --checkout roots.';
try {
  const { values:v } = parseArgs({ options:{
    offline:string, out:string, set:{ ...string, default:'version-sets/libraries.json' },
    checkout:{ ...string, multiple:true, default:[] },
  } });
  if (!v.offline || !v.out || !v.checkout.length || v.checkout.length > 16) throw Error();
  remedy = 'Check the frozen inventory and version set for malformed or duplicate entries.';
  const catalog = load(v.offline, 16), set = load(v.set, 4);
  const { entries } = verifyCatalog(catalog);
  const previews = [];
  for (const [index, dir] of v.checkout.entries()) {
    remedy = 'Check input ' + (index + 1) + '. Use distinct public GitHub roots with a matching origin, tracked package.json and no overrides.';
    const caller = committedRoot(dir, entries);
    if (previews.some(p => p.repo === caller.repo)) throw Error();
    const { source, candidate, comparison, report, record } = await review(catalog, set, caller);
    const [producer] = comparison.packages;
    if (comparison.packages.length !== 1 || producer.name !== candidate.name) throw Error();
    previews.push({
      repo:caller.repo, name:candidate.name, sha:caller.sha, catalogSha:source.sha, manifest:digest(candidate),
      contract:comparison.chart, newConflicts:producer.newConflictRows.length,
      affected:report.targetImpact.affected.length, versionSet:record, next:report.next,
      jobs:report.jobs.length, missing:report.outcomes.filter(o => o.status === 'unknown').length,
    });
  }
  remedy = 'Choose a new output file in a private directory.';
  const result = { schema:1, authorized:false, inventory:digest(catalog), set:digest(set), previews };
  writeFileSync(v.out, JSON.stringify(result, null, 2) + '\n', { flag:'wx', mode:0o600 });
  console.log('Independent previews only. No tests, approvals or publication performed.');
  for (const p of previews) {
    console.log(p.name, p.sha, p.contract.facts.next, '·', p.newConflicts, 'new conflicts ·',
      p.affected, 'in scope ·', p.next, '·', p.missing, 'without proof');
  }
  process.exitCode = 2; // Every preview withholds promotion, even with no new conflicts.
} catch {
  console.error('Cannot record library reviews.', remedy);
  process.exitCode = 1;
}
