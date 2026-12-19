import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const script = fileURLToPath(new URL('./import.mjs', import.meta.url));
const tracks = ['new', 'empty', 'tagged'].map(id => ({ id, tempo: 100, mood_vector: 'rock:0.9' }));
const fixture = 'data:text/javascript,' + encodeURIComponent(
  `globalThis.fetch = async () => Response.json({ tracks: ${JSON.stringify(tracks)} });`,
);
const run = (...args) => spawnSync(process.execPath, ['--import', fixture, script, ...args],
  { encoding: 'utf8', timeout: 5000 });

test('invalid limits fail before opening the library', () => {
  const result = run('--limit', '-5');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--limit/);
});

for (const version of [15, 27]) {
  test(`v${version} fills missing genres and preserves existing tags`, t => {
    const root = mkdtempSync(join(tmpdir(), 'audiomuse-'));
    const file = join(root, 'library.db');
    const db = new Database(file);
    t.after(() => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    });
    const genre = version < 16 ? 'genre TEXT' :
      "genres TEXT, genre TEXT GENERATED ALWAYS AS (json_extract(genres, '$[0]')) VIRTUAL";
    db.exec(`PRAGMA user_version = ${version};
      CREATE TABLE tracks (id TEXT PRIMARY KEY, title, artist, album, year, ${genre},
        bpm, musical_key, moods, energy, source, tagger_version, tagged_at);
      INSERT INTO tracks (id) VALUES ('empty');`);
    db.prepare(`INSERT INTO tracks (id, ${version < 16 ? 'genre' : 'genres'}) VALUES ('tagged', ?)`)
      .run(version < 16 ? 'jazz' : '["jazz","folk"]');
    const result = run('--audiomuse-url', 'http://fixture.invalid', '--library-db', file);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(db.prepare('SELECT genre FROM tracks ORDER BY id').pluck().all(), ['rock', 'rock', 'jazz']);
    if (version >= 16) assert.equal(db.prepare("SELECT genres FROM tracks WHERE id='tagged'").pluck().get(), '["jazz","folk"]');
  });
}
