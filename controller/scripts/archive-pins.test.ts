import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const state = mkdtempSync(join(tmpdir(), 'subwave-archive-pins-'));
process.env.STATE_DIR = state;
process.env.TZ = 'UTC';
const archives = await import('../src/broadcast/archives.js');

test('retention keeps pinned hours and unrelated files; manual clear keeps the current recording', async () => {
  const now = Date.parse('2026-12-12T18:20:00Z');
  const old = '2026-11-01';
  const root = join(state, 'archive');
  const write = (relative: string) => {
    const file = join(root, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'audio');
    return file;
  };
  const pinned = write(`${old}/01-00.mp3`);
  const unpinned = write(`${old}/02-00.mp3`);
  const notes = write(`${old}/notes.txt`);
  const current = write('2026-12-12/18-00.mp3');
  try {
    assert.equal(await archives.updatePins([`${old}/01-00.mp3`], true), true);
    assert.equal(archives.retentionSummary(await archives.list(), 30, now).pinnedBytes, 5);
    assert.deepEqual(await archives.pruneOlderThan(30, now), { removed: 1, bytes: 5 });
    assert.equal(existsSync(unpinned), false);
    assert.equal(existsSync(pinned), true);
    assert.equal(existsSync(notes), true);
    assert.deepEqual(await archives.clearAll(now), { removed: 1, bytes: 5, failed: [] });
    assert.equal(existsSync(current), true);
    assert.equal(existsSync(notes), true);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});
