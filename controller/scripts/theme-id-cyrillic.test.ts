// A custom theme's id is derived from its name when the create form sends none
// (web/components/admin/settings/ThemeSection.tsx). slugifyThemeId keeps only
// [a-z0-9], so every all-Cyrillic name used to slug to the same "t-" and the
// second such theme silently overwrote the first file (fork fix, see
// station/docs/controller-changes.md, «Находки авто-ревью 2026-10-17»).

import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const stateRoot = mkdtempSync(path.join(tmpdir(), 'subwave-theme-id-'));
process.env.STATE_DIR = stateRoot;

test.after(() => rmSync(stateRoot, { recursive: true, force: true }));
const { slugifyThemeId, saveUserTheme, deleteUserTheme, loadUserThemes } = await import('../src/themes.js');

const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

test('different Cyrillic names get different valid ids', () => {
  const a = slugifyThemeId('Ночь');
  const b = slugifyThemeId('Утро');
  assert.notEqual(a, b);
  assert.match(a, THEME_ID_RE);
  assert.match(b, THEME_ID_RE);
  // Mixed names keep their Latin part and still stay apart.
  assert.notEqual(slugifyThemeId('Ночь 2'), slugifyThemeId('Утро 2'));
  assert.match(slugifyThemeId('Очень длинное название темы для эфира vol 2'), THEME_ID_RE);
});

test('the same name maps to the same id, so a re-save stays an upsert', () => {
  assert.equal(slugifyThemeId('Ночь'), slugifyThemeId('Ночь'));
});

test('ASCII names and existing ids are unchanged', () => {
  assert.equal(slugifyThemeId('My Theme'), 'my-theme');
  assert.equal(slugifyThemeId('Neon 80s!'), 'neon-80s');
  // The edit path re-slugs the stored id; an id minted here must survive it.
  const id = slugifyThemeId('Ночь');
  assert.equal(slugifyThemeId(id), id);
});

test('two Cyrillic themes are saved as two files', async () => {
  const theme = { mode: 'dark', tokens: {} };
  await saveUserTheme({ ...theme, name: 'Ночь' });
  await saveUserTheme({ ...theme, name: 'Утро' });
  const files = readdirSync(path.join(stateRoot, 'themes')).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 2, `expected two theme files, got ${files.join(', ')}`);
});

test('a name collision cannot overwrite a theme, explicit edits can', async () => {
  const theme = { mode: 'dark', tokens: {}, name: 'My Theme' };
  const writes = await Promise.allSettled([saveUserTheme(theme), saveUserTheme({ ...theme, name: 'My-Theme' })]);
  assert.equal(writes.filter(w => w.status === 'fulfilled').length, 1);
  const saved = await saveUserTheme({ ...theme, id: 'my-theme', name: 'New name' });
  assert.equal(saved.find(t => t.id === 'my-theme')?.name, 'New name');
});

test('file-drop themes are updated and deleted by declared id', async () => {
  const theme = { mode: 'dark', tokens: {}, name: 'File drop' };
  await saveUserTheme(theme);
  const dir = path.join(stateRoot, 'themes');
  renameSync(path.join(dir, 'file-drop.json'), path.join(dir, 'odd.json'));
  assert.ok((await loadUserThemes(true)).some(t => t.id === 'file-drop'));
  await assert.rejects(saveUserTheme(theme), /already exists/);
  await saveUserTheme({ ...theme, id: 'file-drop', name: 'Updated' });
  assert.equal((await loadUserThemes(true)).filter(t => t.id === 'file-drop').length, 1);
  await deleteUserTheme('file-drop');
  assert.ok(!readdirSync(dir).includes('odd.json'));
});
