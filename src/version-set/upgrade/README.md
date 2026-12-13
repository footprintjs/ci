# Downstream upgrade drafts

`draftUpgrades(entries, pins, edges)` groups direct consumers of changed pins by repository and source commit. Pass the verified inventory, proposed exact versions and dependency graph. Graph edges resolve workspace aliases. Keep the root override marker with the workspace entries, even when selecting a subset. The parent version set owns the package digests.

Each draft includes the PR text, exact before and after fields, and issues to review. A missing development pin is represented by `from: null`. Development and runtime changes pin the candidate for testing. An excluded peer receives a proposed union preserving its previous range and adding only the exact candidate. Test both before promising compatibility. Check root overrides in the actual checkout, especially with older snapshots. Resolve local links, aliases, tags and overrides manually. Keep historical comparison versions intact.

`applyDraft(draft, entry, pins, { reviewPeers: true })` returns one new manifest object. The caller verifies the repository, revision and full source bytes independently and supplies the original parsed manifest. Set `entry.hasOverrides` to false for workspaces only after verifying the root. Leave `reviewPeers` unset to refuse changes to a peer range. Edits are regenerated from the supplied manifest and pins, then compared with the draft. This module performs no checkout, writes, installs or network operations. The caller still needs a strict lockfile refresh, archive checks and passing downstream tests.

## Prepare files from a checkout

`materialize(report, { checkout, repo, reviewPeers })` reads one local checkout at its recorded commit. Pass the report from the same evaluation. The checkout must be at the repository root, with a single GitHub HTTPS or SSH origin matching the repository. Local Git configuration can be edited, so this is an identity check only. Use a trusted Git installation and a trusted local object store. The checkout cannot supply release authority.

The adapter reads regular tracked root and workspace manifests from the commit, ignores working-tree edits and replacement objects, and disables implicit fetches. The package identity, declared contract and proposed before/after fields must agree. Returned manifests include the complete original fields, including scripts, and belong only in private review output. No script is executed. No file is written to the checkout.
