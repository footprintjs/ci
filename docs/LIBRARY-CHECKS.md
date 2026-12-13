# Start a library upgrade

1. Read the latest **Library compatibility report** in Actions. A successful job means a report was produced. Check both decisions and the inventory scope. A weekly report can be stale or partial. Review the actual package being released.
2. For a proposed manifest, use one recent, trusted inventory. Reuse matching records for the same inputs. Recollect when the source or registry changes. The [contract guide](COMPATIBILITY.md) explains public entry points, peer ranges, existing conflicts and missing baselines.
3. Open the version-set summary first. The [version-set guide](VERSION-SETS.md) covers the proposed edits, job IDs, matching locks and evidence. The first baseline requires all included members. Later changes select modified packages and reverse dependents. Hosts and consumers still own their required checks. An exact final package needs its own evidence.

## One inventory, two questions

In a trusted shared CI checkout with locked tools installed, point `MANIFEST` to a reviewed producer package.json. Capture once, or set `inventory` to a previously verified snapshot and omit the capture command.

```sh
out=$(mktemp -d)
inventory="$out/catalog.json"
npm run --silent compat -- --save "$inventory" --json > "$out/family.json"
npm run --silent compat -- --offline "$inventory" --candidate "$MANIFEST" --json > "$out/contract.json"
npm run --silent sets -- --offline "$inventory" --set version-sets/libraries.json --candidate "$MANIFEST" --out "$out/plan"
```

Read `chart.facts.next` and `replayedSnapshotSha256` in `contract.json`. A manifest preview always holds promotion. The planner exits 2 for a review decision, including a hold. Read `plan/summary.md`, then only the relevant rows in `plan/report.json`. Exit 1 means the tool failed. Check access, repository and package identity, and try a fresh output directory. Never count an unavailable test as a pass. Keep raw manifests and logs private.

For a handoff, share the producer commit, inventory digest, both decisions, affected consumers, missing evidence and a link to the report. Compare a failure with the published package before assigning it. Never change a consumer to mask a producer regression.

## Automatic reporting

After this workflow reaches the default branch, a Tuesday 07:17 UTC scan and manual runs on main inspect public default branches and npm declarations. Only observed manifests and explicit workspaces are covered. An unresolved baseline or partial inventory cannot establish compatibility. Reports do not publish, edit manifests, dispatch consumer suites or change any required checks.

For earlier feedback a public library in this organization can add the following caller. Replace the placeholder with a reviewed 40-character commit from footprintjs/ci that contains the workflow. The weekly scan also covers libraries without callers. A caller inspects just the public root package from the PR merge commit. Use the offline commands for workspaces. No target dependencies are installed. The tool reads the manifest as data and reports its digest and preview revision separately from the default branch.

```yaml
name: Library declarations
on:
  pull_request:
    paths: ['package.json']
permissions:
  contents: read
jobs:
  check:
    uses: footprintjs/ci/.github/workflows/library-advisory.yml@REVIEWED_COMMIT
```

## Review several local branches in one command

From a trusted CI checkout with the locked dependencies installed, use a previously collected inventory.
Choose a new file in a private directory. The example compares each checkout independently to the same
inventory. Use `npm run sets` for a joint proposal.

```sh
npm run --silent release:review -- --offline "$inventory" \
  --checkout ../foottrace --checkout ../footPrint --out "$out/previews.json"
```

The command reads the committed root package at HEAD from one to sixteen distinct local GitHub repositories.
It ignores worktree edits, refuses overrides and never installs or runs candidate code. A matching origin is
a local identity check. Verify the remote PR separately. The default set is `version-sets/libraries.json`.
Pass `--set path.json` to select another set.

Each result includes the source commit, catalog commit, parsed manifest digest, contract decisions and
the version-set run record. The affected count includes the producer. A missing result stays unknown.
No test receipts are loaded. Exit 2 means the preview was recorded with promotion held. Exit 1 means the
review failed. Check the error and use a new output path. No tags, releases or approvals are created.
