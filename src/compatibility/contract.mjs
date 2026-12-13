import { types } from 'node:util';
import semver from 'semver';

function check(ok) { if (!ok) throw Error('Unsupported declaration'); }
function text(value) {
  check(typeof value === 'string' && value.length <= 256 && value.trim() && !/[\x00-\x1f]/.test(value));
  return value;
}
function record(value) {
  check(value && typeof value === 'object' && !types.isProxy(value));
  check([Object.prototype, null].includes(Object.getPrototypeOf(value)));
  const keys = Reflect.ownKeys(value);
  check(keys.length <= 512);
  for (const key of keys) {
    check(typeof key === 'string' && key.length <= 128 && key.trim() && /^[\w@.+*/~<>= -]+$/.test(key));
    check(Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value') && value[key] !== undefined);
  }
  return value;
}

// Find an actual excluded version. An OR split across multiple newer clauses
// can cover an old range even when semver.subset cannot prove that directly.
function compareRange(old, next, field, add) {
  const parse = value => {
    const range = new semver.Range(text(value));
    check(range.set.length <= 12 && range.set.some(group => group.length));
    check(semver.minVersion(range));
    return range;
  };
  const a = parse(old), b = parse(next);
  if (a.range === b.range) return;
  const candidates = a.set.map(group => semver.minVersion(group.join(' '))?.version);
  for (const c of b.set.flat()) if (c.value) {
    candidates.push(c.semver.version, semver.inc(c.semver, 'patch'));
  }
  const lost = candidates.find(v => v && a.test(v) && !b.test(v));
  if (lost) add('breaking', field, 'Previously accepted ' + lost + ' is excluded.');
  else if ([a, b].some(range => range.set.flat().some(c => c.semver?.prerelease?.length && !/^<\d+\.\d+\.\d+-0$/.test(c.value)))) {
    add('unknown', field, 'Check prerelease compatibility.');
  }
}

function peers({ peerDependencies = {}, peerDependenciesMeta: meta = {} }, inspect) {
  const map = new Map();
  const optional = new Map();
  for (const [key, entry] of Object.entries(record(meta))) {
    inspect('peerDependenciesMeta.' + key, () => {
      const { optional: flag = false } = record(entry);
      check(typeof flag === 'boolean');
      optional.set(key, flag);
    });
  }
  for (const [key, value] of Object.entries(record(peerDependencies))) {
    inspect('peerDependencies.' + key, () => {
      check(/^(?:@[\w.-]+\/)?[\w.-]+$/.test(key));
      map.set(key, { value, optional: optional.get(key) === true });
      check(semver.validRange(text(value)));
    });
  }
  return map;
}

// Literal public paths and nested Node conditions only. Patterns, alternative
// arrays and other unhandled shapes require inspection by a resolver.
function routes(value) {
  let budget = 1024;
  function target(node, depth) {
    check(--budget >= 0 && depth <= 8);
    if (node === null) return null;
    if (typeof node === 'string') {
      check(text(node).startsWith('./') && !/[*%\\]|\/(?:\.{1,2}|node_modules)(?:\/|$)/i.test(node));
      return node;
    }
    const result = new Map();
    for (const [key, child] of Object.entries(record(node))) {
      check(!key.startsWith('.') && !key.includes('*') && !/^\d+$/.test(key));
      result.set(key, target(child, depth + 1));
    }
    check(result.size);
    return result;
  }
  if (value === undefined || value === null) return new Map();
  if (typeof value === 'string' || !Object.keys(record(value)).some(k => k.startsWith('.'))) {
    return new Map([['.', target(value, 0)]]);
  }
  return new Map(Object.entries(value).map(([key, child]) => {
    check((key === '.' || key.startsWith('./')) && !/\*|\/(?:\.{1,2}|node_modules)(?:\/|$)/i.test(key));
    return [key, target(child, 0)];
  }));
}

function compareRoute(old, next, field, add) {
  if (old === null || old === next) return;
  if (!next) return add('breaking', field, 'Declared export path or condition removed.');
  if (typeof old === 'string' && typeof next === 'string') return add('review', field, 'Export target changed.');
  const a = typeof old === 'string' ? new Map([['default', old]]) : old;
  const b = typeof next === 'string' ? new Map([['default', next]]) : next;
  const retained = [...a.keys()].filter(k => b.has(k));
  if (retained.some((k, i) => [...b.keys()][i] !== k)) add('review', field, 'Condition priority changed.');
  for (const [key, child] of a) compareRoute(child, b.get(key), field + '.' + key, add);
}

function entrypoints(manifest) {
  const result = new Map();
  const { bin, name, typesVersions = {} } = manifest;
  if (typeof bin === 'string') {
    check(/^(?:@[\w.-]+\/)?[\w.-]+$/.test(text(name)));
    result.set('bin.' + name.split('/').at(-1), text(bin));
  }
  else if (bin !== undefined) for (const [key, file] of Object.entries(record(bin))) result.set('bin.' + key, text(file));
  for (const key of ['types', 'typings']) if (Object.hasOwn(manifest, key)) {
    check(!result.has('types') || result.get('types') === manifest[key]);
    result.set('types', text(manifest[key]));
  }
  for (const [version, paths] of Object.entries(record(typesVersions))) {
    check(semver.validRange(text(version)));
    for (const [path, files] of Object.entries(record(paths))) {
      check(result.size < 1024 && !types.isProxy(files) && Array.isArray(files) && files.length && files.length <= 16);
      const names = Array.from({ length: files.length }, (_, i) => text(Object.getOwnPropertyDescriptor(files, i)?.value));
      result.set('typesVersions[' + version + '][' + path + ']', JSON.stringify(names));
    }
  }
  return result;
}

/** Manifest-level changes only. This cannot establish signature or runtime compatibility. */
export function compareContract(before, after) {
  const rows = [];
  const add = (kind, field, reason) => rows.push({ kind, field, reason });
  function inspect(field, fn) {
    try { fn(); } catch { add('unknown', field, 'Invalid or unsupported declaration. Check both manifests.'); }
  }
  try { record(before); record(after); } catch {
    return [{ kind: 'unknown', field: 'package.json', reason: 'Invalid package manifest.' }];
  }
  inspect('peerDependencies', () => {
    const a = peers(before, inspect), b = peers(after, inspect);
    for (const [name, peer] of b) {
      const previous = a.get(name), field = 'peerDependencies.' + name;
      if (!peer.optional && (!previous || previous.optional)) add('breaking', field, 'Newly required peer.');
      if (previous) inspect(field, () => compareRange(previous.value, peer.value, field, add));
    }
  });
  inspect('engines.node', () => {
    const node = ({ engines = {} }) => record(engines).node;
    const a = node(before), b = node(after);
    if (a !== undefined && b !== undefined) compareRange(a, b, 'engines.node', add);
    else if (a !== undefined || b !== undefined) {
      check(semver.validRange(text(a ?? b)));
      if (b !== undefined) add('review', 'engines.node', 'Node support was previously unspecified.');
    }
  });
  inspect('exports', () => {
    const a = routes(before.exports), b = routes(after.exports);
    if (!a.size && b.size) add('review', 'exports', 'New export map can restrict deep imports.');
    for (const [key, old] of a) compareRoute(old, b.get(key), 'exports[' + key + ']', add);
  });
  inspect('bin/types', () => {
    const a = entrypoints(before), b = entrypoints(after);
    for (const [key, path] of a) {
      if (!b.has(key)) add('breaking', key, 'Declared entry point removed.');
      else if (path !== b.get(key)) add('review', key, 'Entry point target changed.');
    }
  });
  for (const key of ['type', 'main', 'module']) inspect(key, () => {
    for (const manifest of [before, after]) if (Object.hasOwn(manifest, key)) text(manifest[key]);
    if (before[key] !== after[key]) add('review', key, 'Check the changed module entry point.');
  });
  return rows;
}
