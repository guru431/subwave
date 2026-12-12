import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import * as subsonic from './subsonic.js';
import { planRotatedIds } from './library-db/id-adoption.js';
import { DB_PATH } from './library-db/handle.js';

interface StoredTrack {
  id: string;
  title: string | null;
  artist: string | null;
  original_year_source: string | null;
  source: string | null;
  loudness_source: string | null;
}

function storedTracks(): StoredTrack[] {
  if (!existsSync(DB_PATH)) return [];
  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  try {
    const columns = new Set((db.pragma('table_info(tracks)') as { name: string }[]).map(column => column.name));
    if (!columns.has('id')) return [];
    const fields = ['id', 'title', 'artist', 'original_year_source', 'source', 'loudness_source'];
    const projection = fields.map(field => columns.has(field) ? field : `NULL AS ${field}`).join(', ');
    return db.prepare(`SELECT ${projection} FROM tracks ORDER BY id`).all() as StoredTrack[];
  } finally {
    db.close();
  }
}

async function buildPreview() {
  const live = new Set<string>();
  for await (const song of subsonic.iterateAllSongs({ requireComplete: true })) live.add(song.id);
  if (!live.size) throw new Error('Navidrome returned no tracks. Reconcile would skip deletion.');
  const stored = storedTracks();
  const rotated = new Map(planRotatedIds(stored.map(track => track.id), live));
  const result = {
    live: live.size,
    moves: 0,
    removals: 0,
    manualYears: 0,
    manualTags: 0,
    fullLoudness: 0,
  };
  const affected = stored.filter(track => !live.has(track.id)).map(track => {
    const newId = rotated.get(track.id) ?? null;
    const manualYear = track.original_year_source === 'manual';
    const manualTags = track.source === 'manual';
    const fullLoudness = track.loudness_source === 'full';
    if (newId) result.moves++;
    else {
      result.removals++;
      if (manualYear) result.manualYears++;
      if (manualTags) result.manualTags++;
      if (fullLoudness) result.fullLoudness++;
    }
    return { id: track.id, artist: track.artist, title: track.title, newId, manualYear, manualTags, fullLoudness };
  });
  return { ...result, affected, checkedAt: new Date().toISOString() };
}

export type ReconcilePreview = Awaited<ReturnType<typeof buildPreview>>;
type PreviewState = { status: 'idle' | 'running' } | { status: 'error'; error: string }
  | { status: 'ready'; report: ReconcilePreview };
let state: PreviewState = { status: 'idle' };

export function reconcilePreviewState(): PreviewState { return state; }

export async function startReconcilePreview(): Promise<void> {
  if (state.status === 'running') return;
  state = { status: 'running' };
  try {
    state = { status: 'ready', report: await buildPreview() };
  } catch (error) {
    state = { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}
