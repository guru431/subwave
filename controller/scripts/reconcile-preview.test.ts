import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';

test('a complete preview reports transfers and losses without writing, and refuses a partial album', async t => {
  const state = mkdtempSync(join(tmpdir(), 'subwave-reconcile-preview-'));
  process.env.STATE_DIR = state;
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const { canonicalId } = await import('../src/music/id-canonical.js');
  const { startReconcilePreview, reconcilePreviewState } = await import('../src/music/reconcile-preview.js');
  const old = '81652100404923fa4ff42d42084f4fdc';
  const rotated = canonicalId(old);
  const path = join(state, 'library.db');
  const db = new Database(path);
  db.exec('CREATE TABLE tracks (id TEXT, title TEXT, artist TEXT, original_year_source TEXT, source TEXT, loudness_source TEXT)');
  db.prepare('INSERT INTO tracks VALUES (?, ?, ?, ?, ?, ?)').run(old, 'Moved', 'Artist', null, null, null);
  db.prepare('INSERT INTO tracks VALUES (?, ?, ?, ?, ?, ?)').run('gone', 'Deleted', 'Artist', 'manual', 'manual', 'full');
  db.close();
  const before = readFileSync(path);
  let albumsRead = 0;
  let incomplete = true;
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/getAlbumList2')) {
      return Response.json({ 'subsonic-response': { status: 'ok', albumList2: { album: [{ id: 'album', songCount: 2 }] } } });
    }
    albumsRead++;
    const song = [{ id: rotated }, ...(!incomplete ? [{ id: 'ordinary' }] : [])];
    return Response.json({ 'subsonic-response': { status: 'ok', album: { id: 'album', songCount: 2, song } } });
  };
  await startReconcilePreview();
  assert.equal(reconcilePreviewState().status, 'error');
  assert.equal(albumsRead, 2, 'partial data gets one retry');

  incomplete = false;
  await startReconcilePreview();
  const preview = reconcilePreviewState();
  assert.equal(preview.status, 'ready');
  if (preview.status !== 'ready') return;
  assert.equal(preview.report.moves, 1);
  assert.equal(preview.report.removals, 1);
  assert.equal(preview.report.manualYears, 1);
  assert.equal(preview.report.manualTags, 1);
  assert.equal(preview.report.fullLoudness, 1);
  assert.equal(preview.report.affected.find(track => track.id === old)?.newId, rotated);
  assert.deepEqual(readFileSync(path), before);
});
