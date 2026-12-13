import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { capture, contractFields, verifyCatalog } from '../src/compatibility/catalog.mjs';
import { runComparison } from '../src/compatibility/run.mjs';
import { summary } from '../src/compatibility/report.mjs';
import strictJson from '../src/release-route/archive/strict-json.cjs';
import { clean } from '../src/shared/text.mjs';

function load(file, maxBytes) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > maxBytes) throw Error('Use a bounded regular JSON file');
  const bytes = readFileSync(file);
  return { data: strictJson.parseStrictJson(bytes, { maxBytes, maxValues: 500000 }),
    sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function main() {
  const string = { type: 'string' };
  const { values } = parseArgs({ options: {
    package: string, candidate: string, target: string, offline: string, save: string,
    json: { type: 'boolean' }, strict: { type: 'boolean' },
  } });
  if (Object.values(values).includes('') || (values.offline && values.save)) throw Error('Invalid inputs');
  const input = values.candidate && load(values.candidate, 1024 * 1024);
  const snapshot = values.offline && load(values.offline, 16 * 1024 * 1024);
  const catalog = verifyCatalog(snapshot ? snapshot.data : await capture());
  const report = await runComparison(catalog, {
    candidate: input && contractFields(input.data), name: values.package, target: values.target,
  });
  if (input) report.candidateSha256 = input.sha256;
  if (snapshot) report.replayedSnapshotSha256 = snapshot.sha256;
  if (values.save) writeFileSync(values.save, JSON.stringify(catalog) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(values.json ? JSON.stringify(report) : summary(report));
  // A green preflight is never a release permit. Even a completed advisory scan can contain refusals.
  if (values.strict && report.chart.facts.next !== 'exercise') process.exitCode = 2;
}

main().catch(error => {
  console.error('Cannot complete compatibility scan. ' + clean(error.message, 180) + ' See docs/COMPATIBILITY.md.');
  process.exitCode = 1;
});
