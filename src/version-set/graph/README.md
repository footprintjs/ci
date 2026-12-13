# Dependency graph

`dependencyPlan(entries, changed)` reads one verified inventory, including its
workspaces. Edges retain every declared family dependency, its field and install
key. npm alias specs retain the target range. Named workspace aliases and
relative workspace paths can identify a different package from the install key.
External packages are outside this inventory. No package content is executed.
Raw specs are local input and must be redacted before display.

The affected set includes each changed package and all downstream consumers
once. Each wave waits for affected dependencies from earlier waves. Members of
a cycle share a wave and need joint review. Even a development alias pointing
back to the same package is visible. The schedule only selects tests. Check
the actual installation separately before accepting a dependency update.
Plans accept at most 512 packages and 16,384 declarations.
