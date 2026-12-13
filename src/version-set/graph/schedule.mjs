// Tarjan's algorithm emits dependencies before their consumers. Recursion is
// bounded by the admitted inventory, never by the number of paths through it.
function components(dependencies) {
  const groups = [], stack = [], active = new Set(), order = new Map();
  function visit(name) {
    const index = order.size;
    order.set(name, index);
    stack.push(name);
    active.add(name);
    let low = index;
    for (const dep of dependencies.get(name)) {
      if (!order.has(dep)) low = Math.min(low, visit(dep));
      else if (active.has(dep)) low = Math.min(low, order.get(dep));
    }
    if (low === index) {
      const group = [];
      while (active.has(name)) {
        const member = stack.pop();
        active.delete(member);
        group.push(member);
      }
      groups.push(group.sort());
    }
    return low;
  }
  for (const name of dependencies.keys()) if (!order.has(name)) visit(name);
  return groups;
}

export function schedule(affected, edges) {
  const dependencies = new Map(affected.map(name => [name, new Set()]));
  for (const { consumer, dependency } of edges) {
    if (dependencies.has(dependency)) dependencies.get(consumer).add(dependency);
  }
  const levels = new Map(), waves = [], cycles = [];
  for (const group of components(dependencies)) {
    if (group.length > 1 || dependencies.get(group[0]).has(group[0])) cycles.push(group);
    let level = 0;
    for (const name of group) for (const dep of dependencies.get(name)) {
      // Dependencies within this group cannot impose an internal build order.
      if (levels.has(dep)) level = Math.max(level, levels.get(dep) + 1);
    }
    for (const name of group) levels.set(name, level);
    (waves[level] ??= []).push(...group);
  }
  return { waves: waves.map(wave => wave.sort()), cycles: cycles.sort((a, b) => a[0] < b[0] ? -1 : 1) };
}
