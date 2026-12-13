# Check an upgrade once per affected consumer

The shared tool plans library integration work. A named set keeps the exact source commits, package versions, SHA-512 integrity values, a digest of the check results and the previous accepted combination. npm locks still own installation. Each consumer owns its build and tests. Required workflows, approvals and the release process stay in place.

## Plan from one saved inventory

Use the locked tools in this checkout on Node 22.14 or later. Collect the public catalog once as described in [the compatibility guide](COMPATIBILITY.md). Run the remaining commands offline. Pick a new output path for each run.

```sh
npm ci --ignore-scripts
npm run --silent compat -- --save /tmp/family.json
npm run --silent sets -- --set version-sets/libraries.json --offline /tmp/family.json --out /tmp/baseline
npm run --silent sets -- --set version-sets/libraries.json --offline /tmp/family.json --candidate ../footPrint/package.json --out /tmp/preview
```

Start with `summary.md`. The full `report.json` has exact jobs, the proposed combination, dependency paths, test waves, results and local PR drafts. `record.json` records the FootPrint decision. The command never calls GitHub or npm. It never installs or runs anything from a target.

- Empty `roots` selects the catalog. For an independent library copy the empty template, give it a unique name and set `roots` to a sorted array of its consumer package names. The planner includes their family dependencies. Keep the scope under review. A scoped result cannot stand in for the entire family.
- An empty baseline is unqualified. The first proposal requires every member. Later comparisons test source or pin changes and their reverse dependents once each. A cycle forms a joint test group. A historical comparison alias cannot substitute for a canonical install.
- `--candidate` accepts a local package manifest for a preview. It always holds promotion. `--release` accepts an exact npm version document with matching source, repository, distribution and contract, including an RC outside the latest tag. Both options repeat for separate targets. Supply a catalog of the exact reviewed revisions. The automatic collector observes default branches. It cannot infer unpublished branch heads.
- `targetImpact` covers the specified targets and their downstream users. `jobs` covers all changes since the reviewed set, even when the preview focuses on fewer targets. New sets cannot inherit unverified results.
- A release candidate can reach `candidate` once its checks pass. A new final version requires its own matching locks and results. Never relabel one archive as another.

## Prepare one downstream review

Each draft groups manifest edits by repository and commit. Check every peer range and any manual entries before making a PR. To prepare proposed manifest copies from a local checkout, include these options in the same evaluation.

```sh
npm run --silent sets -- --set version-sets/libraries.json --offline /tmp/family.json \
  --candidate ../footPrint/package.json --out /tmp/consumer \
  --repo footprintjs/agentfootprint --checkout ../agentfootprint
```

The adapter reads the matching Git commit and leaves the checkout untouched. Peer changes need `--review-peers` after inspection. Preserve old support only when it is tested. Aliases, local links and overrides can require manual work. A proposed exact version is for testing. Do not copy it blindly into a published compatibility range. Keep `local-manifests.json` private. It includes full source manifests and scripts. No PR is sent. Refresh the lock using strict peers in the isolated consumer job and retain any required controls against the published package.

## Supply existing CI results

Dispatch the entries in `report.jobs` in wave order to the ordinary unprivileged consumer jobs. Each job names the exact commit, manifest, package pins and a SHA-256 identifier. Use the actual tested checkout and archived log from each Node job. Collect files in a private, trusted directory. For job ID `J`, supply `J-22.log`, `J-24.log` and `J.json`. The following shows how the consumer's trusted collector assembles the JSON from CI results. All four check values come from terminal job outcomes. Never generate successes from versions or from a missing run.

```js
import { createHash } from 'node:crypto';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const receipt = {
  job: job.job,
  sha: testedCommit,
  lock: testedLock, // parsed npm v2/v3 lock shared by both jobs
  runs: results.map(({ node, checks, logBytes, lock }) => ({
    node, // exact runtime, e.g. 22.16.0
    checks, // install, build, integration, suite. Each value is "pass" or "fail"
    logSha256: hash(logBytes),
    lockSha256: hash(JSON.stringify(lock)),
  })),
};
```

Use the original job ID assigned before testing. The lock digest uses the JSON serialization of the parsed object in its original key order. Keep the files local. Each log has an 8 MiB limit, and each receipt has a 16 MiB limit. Missing, duplicate, mismatched or unreadable evidence cannot establish a pass. Check the producer, log origin, installed bytes and required checks independently. These are local comparisons against supplied evidence. They do not authenticate a CI runner, interpret log text, prove that tests were run, or grant any release authority.

```sh
npm run --silent sets -- --set version-sets/libraries.json --offline /tmp/family.json \
  --evidence /tmp/results --out /tmp/checked
```

## Review or restore a combination

Exit 2 means hold, failed, verify or prerelease only. Exit 1 means the operation failed. Discard incomplete output. Exit 0 means unchanged or a local proposal for review. Only `propose` and `rollback` produce a separate `proposed.json`. Review that file against the latest accepted set in Git and the supporting artifacts. A stale base requires a new evaluation. Keep the original reports alongside the reviewed change.

To restore, use the current set file and the frozen inventory of its previous combination with `--rollback`. Collect fresh results for every restored member. The proposed file preserves the displaced combination. Nothing rewinds a ref, modifies a consumer, publishes or deploys.

This is a source-only review tool. The catalog is bounded to observed repositories and declared workspaces. External consumers and unsupported links need separate qualification. A baseline template with null snapshots is deliberate. Latest versions often conflict and have no joint test evidence.
