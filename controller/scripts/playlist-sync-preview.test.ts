import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('unavailable playlist previews keep recipes and a confirmed deletion can prune them', async t => {
  const state = mkdtempSync(join(tmpdir(), 'subwave-sync-preview-'));
  process.env.STATE_DIR = state;
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const recipes = await import('../src/music/playlist-recipes.js');
  const { planRecipeSync, syncAll } = await import('../src/music/playlist-sync.js');
  const entry = recipes.upsert({ playlistId: 'mix', name: 'Mix', recipe: { knobs: {}, sources: {} } });
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => new Response('temporarily unavailable', { status: 503 });
  await assert.rejects(planRecipeSync(entry), /503/);
  assert.deepEqual(await syncAll(), { synced: 0, added: 0 });
  assert.equal(recipes.get('mix')?.lastSyncedAt, null);
  globalThis.fetch = async () => Response.json({
    'subsonic-response': { status: 'failed', error: { code: 70, message: 'not found' } },
  });
  assert.equal(await planRecipeSync(entry), null);
  assert.ok(recipes.get('mix'), 'preview never removes recipes');
  await syncAll();
  assert.equal(recipes.get('mix'), undefined);
});

test('overwriting playlist songs preserves the owner’s sharing choice', async t => {
  const subsonic = await import('../src/music/subsonic.js');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const visibility: string[] = [];
  globalThis.fetch = async input => {
    const params = new URL(String(input)).searchParams;
    if (params.has('public')) visibility.push(params.get('public')!);
    return Response.json({ 'subsonic-response': { status: 'ok', playlist: { id: 'mix' } } });
  };
  await subsonic.createPlaylist('Mix', ['song'], { playlistId: 'mix' });
  assert.deepEqual(visibility, []);
  await subsonic.createPlaylist('New', ['song']);
  assert.deepEqual(visibility, ['true']);
});
