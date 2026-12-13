# Library check summary

Run the existing compatibility and version-set decisions over one public snapshot. This adapter binds a public root manifest to a caller, keeps the checkout separate from the catalog revision, and prints a bounded review summary. It never collects test receipts or changes the set. See [the guide](../../docs/LIBRARY-CHECKS.md).

`npm run release:review` uses the same two recorded decisions for local committed roots.
See [the offline command](../../docs/LIBRARY-CHECKS.md#review-several-local-branches-in-one-command).
