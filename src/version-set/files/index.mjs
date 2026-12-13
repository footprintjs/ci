import { summary } from './summary.mjs';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import strictJson from '../../release-route/archive/strict-json.cjs';

const MiB = 1024 * 1024;
function bytes(file, max) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > max) throw Error('Bad file size');
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const n = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!n) break;
      offset += n;
    }
    if (offset !== stat.size) throw Error('Input changed');
    return buffer.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export function load(file, limit = 1) {
  const maxBytes = limit * MiB;
  return strictJson.parseStrictJson(bytes(file, maxBytes), { maxBytes, maxValues:500000 });
}

// Lookup by the locally recomputed job digest only. Never open a filename from a supplied report.
export function readEvidence(directory, { job }) {
  if (!directory) return;
  try {
    const receipt = load(join(directory, job + '.json'), 16);
    if (!Array.isArray(receipt.runs) || receipt.runs.length !== 2) return;
    for (const run of receipt.runs) {
      if (typeof run.node !== 'string' || !/^(22|24)\./.test(run.node)) return;
      const log = bytes(join(directory, job + '-' + run.node.slice(0, 2) + '.log'), 8 * MiB);
      if (createHash('sha256').update(log).digest('hex') !== run.logSha256) return;
    }
    return receipt;
  } catch {
    return undefined; // Missing, malformed, too large, or unreadable remains unknown.
  }
}

export function save(directory, { report, record, proposal }, edits) {
  mkdirSync(directory, { mode:0o700 });
  const output = (file, value) => writeFileSync(join(directory, file), JSON.stringify(value, null, 2) + '\n',
    { flag:'wx', mode:0o600 });
  output('report.json', report);
  output('record.json', record);
  writeFileSync(join(directory, 'summary.md'), summary(report), { flag:'wx', mode:0o600 });
  if (edits) output('local-manifests.json', edits);
  if (proposal) output('proposed.json', proposal);
}
