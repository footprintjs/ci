import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import strictJson from '../../release-route/archive/strict-json.cjs';
import { contractFields, validateManifest } from '../../compatibility/catalog.mjs';
import { digest, validLocation } from '../selection/state.mjs';
import { applyDraft } from './index.mjs';

const rootPath = 'package.json';

// Fixed local reads only. Discard inherited Git paths, helpers, config and credentials.
// Missing objects must stay missing even in a partial clone.
function localGit(checkout) {
  const env = {
    PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_ATTR_NOSYSTEM: '1',
  };
  return (...args) => {
    try {
      return execFileSync('git', ['--no-pager', '--no-replace-objects', '--no-optional-locks', '-C', checkout,
        '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', ...args], {
        env, timeout: 5000, maxBuffer: 512 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      throw Error('Use a complete local checkout with a GitHub origin and all selected manifests.');
    }
  };
}

function verifySource(git, checkout, repo, sha) {
  const origin = git('config', '--local', '--no-includes', '-z', '--get-all', 'remote.origin.url').toString().toLowerCase();
  const bases = ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'];
  if (!bases.some(base => ['', '.git'].some(end => origin === base + repo.toLowerCase() + end + '\0'))) {
    throw Error('Use a single GitHub origin matching the draft repository.');
  }
  if (git('rev-parse', '--show-toplevel').toString() !== checkout + '\n' ||
      git('rev-parse', '--verify', 'HEAD^{commit}').toString() !== sha + '\n') {
    throw Error('Select the checkout root at the exact draft commit.');
  }
}

function trackedManifests(git, sha, paths) {
  const files = new Map();
  const listing = git('ls-tree', '-z', sha, '--', ...paths).toString().split('\0');
  for (const item of listing) {
    const [object, path] = item.split('\t');
    if (paths.has(path) && /^100(?:644|755) blob [a-f0-9]{40}$/.test(object)) {
      const bytes = git('cat-file', 'blob', sha + ':' + path);
      const doc = strictJson.parseStrictJson(bytes);
      if (Object.hasOwn(doc, 'overrides')) throw Error('Review local overrides before preparing changes.');
      files.set(path, doc);
    }
  }
  if (files.size !== paths.size) throw Error('Use tracked regular manifest files at the draft commit.');
  return files;
}

// Preview only the tracked root. Neither local edits nor a matching origin prove publication.
export function committedRoot(checkout, entries) {
  const directory = realpathSync(checkout);
  const git = localGit(directory);
  const sha = git('rev-parse', '--verify', 'HEAD^{commit}').toString().trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error('Use a full Git commit.');
  const manifest = trackedManifests(git, sha, new Set([rootPath])).get(rootPath);
  validateManifest(manifest);
  const matches = entries.filter(e => e.path === rootPath && e.manifest.name === manifest.name);
  if (matches.length !== 1) throw Error('Select one known package.');
  const { repo } = matches[0];
  verifySource(git, directory, repo, sha);
  return { repo, sha, manifest };
}

export function materialize(report, { checkout, repo, reviewPeers = false }) {
  const matches = report.drafts.filter(d => d.repo === repo);
  const draft = matches[0];
  if (matches.length !== 1 || !draft.edits.length) throw Error('Select one repository with proposed edits.');
  const { sha } = draft;
  const edits = new Set(draft.edits.map(edit => edit.path));
  const paths = new Set([rootPath, ...edits]);
  if (paths.size > 33 || [...paths].some(path => !validLocation({ repo, sha, path }))) {
    throw Error('Choose a valid repository revision with at most 32 literal workspace paths.');
  }
  const directory = realpathSync(checkout);
  const git = localGit(directory);
  verifySource(git, directory, repo, sha);
  const files = trackedManifests(git, sha, paths);
  const { workspaces } = files.get(rootPath);
  const directories = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  return [...edits].map(path => {
    if (path !== rootPath && (!Array.isArray(directories) || !directories.some(d => d + '/' + rootPath === path))) {
      throw Error('Verify the workspace path against the tracked root manifest.');
    }
    const manifest = files.get(path);
    validateManifest(manifest);
    const members = report.members.filter(m => m.repo === repo && m.path === path);
    const member = members[0];
    if (members.length !== 1 || member.sha !== sha || member.name !== manifest.name ||
        member.version !== manifest.version || member.manifestHash !== digest([contractFields(manifest), false])) {
      throw Error('Refresh the version set with the exact tracked package contract.');
    }
    const entry = { repo, sha, path, manifest, hasOverrides: false };
    return { path, manifest: applyDraft(draft, entry, report.targets, { reviewPeers }) };
  });
}
