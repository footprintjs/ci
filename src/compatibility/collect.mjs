import strictJson from '../release-route/archive/strict-json.cjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const owner = 'footprintjs';
const rootPath = 'package.json';
const identity = 'id nameWithOwner visibility isArchived';
const batchSize = 50;

async function github(query) {
  const { stdout } = await exec('gh', ['api', 'graphql', '--hostname', 'github.com', '-f', 'query=' + query],
    { timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function read(graphql, query) {
  const response = await graphql(query);
  if (!response?.data || (response.errors !== undefined &&
      (!Array.isArray(response.errors) || response.errors.length))) throw Error('incomplete GraphQL response');
  return response.data;
}

async function inventory(graphql) {
  const repos = [], names = new Set(), ids = new Set(), cursors = new Set();
  let after = null, expected;
  for (let page = 0; page < 10; page++) {
    const data = await read(graphql, `query { organization(login:"${owner}") {
      repositories(first:100, after:${JSON.stringify(after)}, privacy:PUBLIC, orderBy:{field:NAME,direction:ASC}) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { ${identity} isEmpty defaultBranchRef { target { ... on Commit { oid } } } }
      } } }`);
    const { nodes, pageInfo, totalCount } = data.organization.repositories;
    expected ??= totalCount;
    if (!Number.isSafeInteger(totalCount) || totalCount < 1 || totalCount !== expected ||
        !Array.isArray(nodes) || !nodes.length || nodes.length > 100) throw Error('incomplete list');
    for (const node of nodes) {
      const { id, nameWithOwner: repo } = node;
      if (typeof repo !== 'string' || !/^footprintjs\/[a-zA-Z0-9_.-]{1,100}$/.test(repo) ||
          !id || typeof id !== 'string' || ids.has(id) || names.has(repo.toLowerCase()) ||
          node.visibility !== 'PUBLIC') throw Error('unexpected repository');
      names.add(repo.toLowerCase());
      ids.add(id);
      repos.push(node);
    }
    if (pageInfo.hasNextPage === false && repos.length === expected) return repos;
    after = pageInfo.endCursor;
    if (pageInfo.hasNextPage !== true || repos.length >= expected || typeof after !== 'string' ||
        !after || after.length > 512 || cursors.has(after)) throw Error('incomplete page');
    cursors.add(after);
  }
  throw Error('inventory limit');
}

function parse(blob) {
  if (blob?.isTruncated !== false || typeof blob.text !== 'string' || blob.byteSize > 512 * 1024 ||
      blob.byteSize !== Buffer.byteLength(blob.text)) throw Error('incomplete manifest');
  const manifest = strictJson.parseStrictJson(blob.text);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw Error('invalid manifest');
  return manifest;
}

function workspacePaths({ workspaces }) {
  if (workspaces === undefined) return [];
  const paths = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  if (!Array.isArray(paths) || paths.length > 32 || new Set(paths).size !== paths.length ||
      paths.some(path => typeof path !== 'string' || path.length > 200 || path.split('/').some(segment =>
        !/^[A-Za-z0-9_@-][A-Za-z0-9_.-]*$/.test(segment) || segment === 'node_modules'))) {
    throw Error('expected unique literal workspace directories');
  }
  return paths.map(path => `${path}/${rootPath}`);
}

// Pin both reads to the enumerated commit. A moving HEAD cannot relabel a manifest.
function selection({ repo, sha, paths }, index) {
  const aliases = paths.map((path, i) => `f${i}:object(expression:"${sha}:${path}") {
    ... on Blob { byteSize isTruncated text } }`);
  return `r${index}:repository(owner:"${owner}",name:"${repo.split('/')[1]}") {
    ${identity} snapshot:object(expression:"${sha}") { ... on Commit { oid } } ${aliases.join(' ')} }`;
}

async function manifests(graphql, targets, result) {
  const next = [];
  for (let offset = 0; offset < targets.length; offset += batchSize) {
    const batch = targets.slice(offset, offset + batchSize);
    let data;
    try {
      data = await read(graphql, `query { ${batch.map(selection).join('\n')} }`);
    } catch {
      for (const { repo } of batch) result.unknown.push({ repo, reason: 'manifest query incomplete' });
      continue;
    }
    for (const [i, target] of batch.entries()) {
      const { id, repo, sha, paths, root } = target;
      const row = data['r' + i];
      if (row?.id !== id || row.nameWithOwner !== repo || row.visibility !== 'PUBLIC' ||
          row.isArchived !== false || row.snapshot?.oid !== sha) {
        result.unknown.push({ repo, reason: 'repository or commit unavailable' });
      } else if (!root && row.f0 === null) {
        result.skipped.push({ repo, reason: 'no root package.json' });
      } else {
        let entries;
        try {
          entries = paths.map((path, j) => ({ repo, sha, path, manifest: parse(row['f' + j]) }));
        } catch {
          result.unknown.push({ repo, reason: 'missing, malformed or incomplete manifest' });
          continue;
        }
        if (root) {
          result.entries.push(root, ...entries);
          continue;
        }
        try {
          const paths = workspacePaths(entries[0].manifest);
          if (paths.length) next.push({ id, repo, sha, paths, root: entries[0] });
          else result.entries.push(entries[0]);
        } catch {
          result.unknown.push({ repo, reason: 'requires unique literal workspace directories' });
        }
      }
    }
  }
  return next;
}

/** Public roots and explicitly declared workspaces only. No checkout or package execution. */
export async function collect({ graphql = github } = {}) {
  const result = { entries: [], skipped: [], unknown: [] };
  let repos;
  try {
    repos = await inventory(graphql);
  } catch {
    result.unknown.push({ repo: owner + '/*', reason: 'public repository inventory incomplete' });
    return result;
  }
  const targets = [];
  for (const { id, nameWithOwner: repo, isArchived, isEmpty, defaultBranchRef } of repos) {
    const sha = defaultBranchRef?.target?.oid;
    if (isArchived === true || isEmpty === true) {
      result.skipped.push({ repo, reason: isArchived ? 'archived' : 'empty' });
    } else if (isArchived !== false || isEmpty !== false || typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) {
      result.unknown.push({ repo, reason: 'default branch commit unavailable' });
    } else {
      targets.push({ id, repo, sha, paths: [rootPath] });
    }
  }
  const workspaces = await manifests(graphql, targets, result);
  await manifests(graphql, workspaces, result);
  return result;
}
