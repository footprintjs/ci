import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capture, verifyCatalog } from '../src/compatibility/catalog.mjs';
import { load } from '../src/version-set/files/index.mjs';
import { advisory } from '../src/library-advisory/index.mjs';

const { RUNNER_TEMP, GITHUB_STEP_SUMMARY, GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
try {
  const file = join(RUNNER_TEMP, 'library-inventory.json');
  if (process.argv[2] === 'collect') {
    const catalog = verifyCatalog(await capture());
    writeFileSync(file, JSON.stringify(catalog), { flag:'wx', mode:0o600 });
  } else if (process.argv[2] === 'report') {
    const central = GITHUB_REPOSITORY === 'footprintjs/ci' &&
      ['schedule', 'workflow_dispatch'].includes(GITHUB_EVENT_NAME);
    if (!central && GITHUB_EVENT_NAME !== 'pull_request') throw Error();
    const caller = central ? undefined : {
      repo:GITHUB_REPOSITORY, sha:GITHUB_SHA, manifest:load('../caller/package.json'),
    };
    const summary = await advisory(load(file, 16), load('version-sets/libraries.json', 4), caller);
    appendFileSync(GITHUB_STEP_SUMMARY, summary);
  } else throw Error();
} catch {
  console.error('Library check incomplete. Verify inventory access, package identity and tool inputs. See docs/LIBRARY-CHECKS.md.');
  process.exitCode = 1;
}
