# Check a library change before the expensive jobs

Run this read-only check once in the shared CI checkout to find which packages need attention. Each library owns its installed API examples and behavior tests. Running a report never grants permission to merge or publish.

## One inventory, many local checks

Use Node 22.14 or later, a signed-in GitHub CLI and the locked tools from `npm ci --ignore-scripts`. The online scan reads the public footprintjs organization and public npm metadata. It never installs or executes the packages it finds. Save to a new file outside the source tree.

```sh
npm run --silent compat -- --save /tmp/library-inputs.json
npm run --silent compat -- --offline /tmp/library-inputs.json --candidate ../footPrint/package.json
npm run --silent compat -- --offline /tmp/library-inputs.json --candidate ../footPrint/package.json --target 15.0.0 --json
```

Use `--package footprintjs` without a candidate to inspect one default branch. A candidate selects the package by name. Its digest identifies the file you supplied. Use the proposed merge result when testing a branch that has fallen behind. A comparison of an older branch alone can report a newer export as missing.

`--target` projects a proposed version. All installed bytes and repository versions stay untouched. Stable ranges commonly exclude prereleases. A projection cannot replace an install of the actual release candidate.

## Read a result

- **major** means a stable npm contract would lose support inside the same major. For example, changing a reader peer from `^2.3.1 || ^3.1.0` to `^3.1.0` drops support for 2.3.1 even though some callers still install. Restore support or plan a major with migration notes.
- **verify** means a registry identity, declaration, source or link needs evidence. Check the exact manifest, package and lock.
- **review** means a public declaration changed or a consumer now has a conflicting request. Inspect its field and test the affected packages against a real candidate.
- **existing** means a conflict predates this candidate. Compare the same consumer revision and test with the published dependency before assigning responsibility.
- **exercise** means the next step is installed tests.

In advisory mode a completed report exits 0. `--strict` exits 2 for any route except exercise, including existing conflicts. Bad arguments, an unreadable inventory or a failed run exit 1. Use `--json` for the recorded decision, source commits, individual fields, current and prior conflicts and possible indirect consumers. Counts can overlap. A package may already have an unrelated stale development pin. The full report distinguishes a newly conflicting declaration from a previously clear consumer.

## Ownership and limits

1. The producer checks public entry points, package install rules, declarations and behavior. Compile old supported calls against the packed candidate and import its public paths from clean ESM and CommonJS projects. Keep a small positive and refusal case for promises such as ordering, missing evidence and saved-record reads.
2. Direct consumers check the candidate at an exact version beside their actual peers. Run the affected integration examples first. Consumers own their full product suites. Keep existing required checks and release approvals until a separately reviewed policy changes them.
3. For a major, test the release candidate through the normal channel. Verify the exact versions, tarballs and consumer results before stable promotion. A downstream failure on both versions is recorded separately and never counted as a passing suite.

The inventory covers public, active repositories with a root package manifest and explicitly named npm workspaces. Private manifests in those repositories participate as consumers only. Globs and incomplete workspace reads produce unknown. Independent nested packages, private repositories and third-party users need their own checks. The live scan records a commit per repository rather than a simultaneous global snapshot. An offline file is local planning input. Refresh it before making a release decision.

The scan compares declared peer and Node ranges, export paths and conditions, type entry points and command names. It reads published metadata for the same package and repository. It cannot authenticate archives, see lockfile resolutions or prove that function signatures, values, side effects or timing are compatible. A package with no verified npm latest remains unknown. The shared release workflow and all publishing permissions are unchanged.
