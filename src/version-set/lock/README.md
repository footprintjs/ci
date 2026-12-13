# Check the consumer's npm lock

`checkLock(entry, pins, lock)` compares a selected source manifest and its expected dependency pins against the npm v2 or v3 `packages` table. A workspace also needs its source `rootManifest`, an explicit workspace directory and the corresponding npm link. Even a producer with no family dependencies must present the matching root.

The check follows the closest package slot through ordinary semver declarations and explicit workspaces. It requires each expected dependency to be reachable, match the requested ranges and identify the exact public npm tarball and SHA-512. Each pin includes its source runtime declarations, or an explicit empty map for a leaf. Every canonical copy must match the selected dependencies, optional dependencies, peers and peer metadata, even when a different route reaches the same peer. A conflicting canonical copy elsewhere in the same lock also requires review. A separate development alias can keep its historical comparison tree. It cannot satisfy the current pin.

An empty finding list means the supplied declarations and family pins agree with this lock. The caller selects the expected pins and binds the lock to the checkout. Only install and test evidence can establish whether this tree actually works. The checker never downloads archives or executes project code.
