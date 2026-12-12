// Hourly archive index over the MP3s radio.liq writes to
// `${STATE_DIR}/archive/%Y-%m-%d/%H-00.mp3`. Each GET re-scans (a
// two-level walk, one entry per hour).

import { readdir, lstat, readFile, mkdir, unlink, rmdir } from 'node:fs/promises';
import { createReadStream, existsSync, lstatSync } from 'node:fs';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { config } from '../config.js';
import { writeFileAtomic } from '../util/atomic-file.js';

const ARCHIVE_ROOT = join(config.stateDir, 'archive');
const PINS = join(ARCHIVE_ROOT, '.pins.json');

// Date directories: "YYYY-MM-DD". Hour files: "HH-00.mp3".
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_RE = /^([01]\d|2[0-3])-00\.mp3$/;
const PATH_RE = /^\d{4}-\d{2}-\d{2}\/(?:[01]\d|2[0-3])-00\.mp3$/;
const DAY_MS = 86_400_000;

export interface ArchiveEntry {
  // YYYY-MM-DD/HH-00.mp3 — the safe relative path used by the download route.
  path: string;
  date: string;   // YYYY-MM-DD
  hour: number;   // 0-23
  bytes: number;
  mtime: string;  // ISO
  pinned: boolean;
}

async function loadPins(): Promise<Set<string>> {
  try {
    const data: unknown = JSON.parse(await readFile(PINS, 'utf8'));
    if (!Array.isArray(data) || data.some(p => typeof p !== 'string' || !PATH_RE.test(p))) {
      throw new Error('Invalid archive pins file');
    }
    return new Set(data as string[]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
    throw error; // Retention must stop if it cannot tell which recordings are protected.
  }
}

let mutations: Promise<unknown> = Promise.resolve();
function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutations.then(operation, operation);
  mutations = next;
  return next;
}

export function updatePins(paths: string[], pinned: boolean) {
  return mutate(async () => {
    const pins = await loadPins();
    if (paths.some(path => !PATH_RE.test(path) || (pinned && !resolveEntry(path)))) return false;
    for (const path of paths) {
      if (pinned) pins.add(path);
      else pins.delete(path);
    }
    await mkdir(ARCHIVE_ROOT, { recursive: true });
    await writeFileAtomic(PINS, JSON.stringify([...pins].sort()));
    return true;
  });
}

// Scan the archive tree, newest first. `limit` bounds the response size.
export async function list({ limit = 500 }: { limit?: number } = {}): Promise<ArchiveEntry[]> {
  if (!existsSync(ARCHIVE_ROOT)) return [];
  let dayDirs: string[] = [];
  try {
    dayDirs = (await readdir(ARCHIVE_ROOT, { withFileTypes: true }))
      .filter(d => d.isDirectory() && DATE_RE.test(d.name)).map(d => d.name).sort().reverse();
  } catch {
    return [];
  }

  const out: ArchiveEntry[] = [];
  const pins = await loadPins();
  for (const date of dayDirs) {
    let files: string[] = [];
    try {
      files = await readdir(join(ARCHIVE_ROOT, date));
    } catch {
      continue;
    }
    // Hours descending so each day's newest hour appears first.
    files.sort().reverse();
    for (const f of files) {
      const m = f.match(HOUR_RE);
      if (!m) continue;
      const abs = join(ARCHIVE_ROOT, date, f);
      try {
        const st = await lstat(abs);
        if (!st.isFile()) continue;
        out.push({
          path: `${date}/${f}`,
          date,
          hour: parseInt(m[1], 10),
          bytes: st.size,
          mtime: st.mtime.toISOString(),
          pinned: pins.has(`${date}/${f}`),
        });
        if (out.length >= limit) return out;
      } catch {}
    }
  }
  return out;
}

// Resolve a client-supplied relative path against the archive root, rejecting
// anything that escapes the tree or doesn't match the canonical naming scheme.
// Returns the absolute path on success, or null if the input is unsafe / missing.
export function resolveEntry(rel: string): string | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 64) return null;
  if (!PATH_RE.test(rel)) return null;
  const abs = resolve(ARCHIVE_ROOT, rel);
  const within = relative(ARCHIVE_ROOT, abs);
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return null;
  try {
    return lstatSync(dirname(abs)).isDirectory() && lstatSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

export function openStream(abs: string) {
  return createReadStream(abs);
}

// Retention sweep: delete unpinned hour files in days older than `days`. 0 means keep
// forever and callers gate on that before calling. Day-granular on purpose —
// a YYYY-MM-DD cutoff can never touch the file Liquidsoap holds open, since
// today's dir is inside any positive window. `.ndignore` is untouched.
export function pruneOlderThan(days: number, now = Date.now()) {
  return mutate(() => prune(days, now));
}

async function prune(days: number, now: number): Promise<{ removed: number; bytes: number }> {
  if (!Number.isFinite(days) || days <= 0) return { removed: 0, bytes: 0 };
  if (!existsSync(ARCHIVE_ROOT)) return { removed: 0, bytes: 0 };
  const cutoff = new Date(now - days * DAY_MS).toISOString().slice(0, 10);
  const pins = await loadPins();
  let dayDirs: string[] = [];
  try {
    dayDirs = (await readdir(ARCHIVE_ROOT, { withFileTypes: true }))
      .filter(d => d.isDirectory() && DATE_RE.test(d.name) && d.name < cutoff).map(d => d.name);
  } catch {
    return { removed: 0, bytes: 0 };
  }

  let removed = 0;
  let bytes = 0;
  for (const date of dayDirs) {
    const dir = join(ARCHIVE_ROOT, date);
    try {
      for (const f of await readdir(dir)) {
        const path = `${date}/${f}`;
        if (!PATH_RE.test(path) || pins.has(path)) continue;
        try {
          const file = join(dir, f);
          const st = await lstat(file);
          if (!st.isFile()) continue;
          await unlink(file);
          removed += 1;
          bytes += st.size;
        } catch {}
      }
    } catch {}
    try {
      await rmdir(dir);
    } catch {}
  }
  return { removed, bytes };
}

// Liquidsoap names its files in process-local time. The broadcast and controller
// containers share TZ, which can differ from the programme schedule's zone.
function currentRecordingPath(now: number): string {
  const date = new Date(now);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}/${pad(date.getHours())}-00.mp3`;
}

export function retentionSummary(entries: ArchiveEntry[], days: number, now = Date.now()) {
  let pinnedBytes = 0;
  let clearableBytes = 0;
  let clearableCount = 0;
  const current = currentRecordingPath(now);
  let oldest: string | null = null;
  for (const entry of entries) {
    if (entry.path !== current) {
      clearableCount++;
      clearableBytes += entry.bytes;
    }
    if (entry.pinned) pinnedBytes += entry.bytes;
    else if (!oldest || entry.date < oldest) oldest = entry.date;
  }
  const eligibleAt = oldest && days > 0 ? Date.parse(oldest) + (days + 1) * DAY_MS : NaN;
  return {
    pinnedBytes,
    clearableCount,
    clearableBytes,
    retentionDays: days,
    nextEligibleDate: Number.isFinite(eligibleAt) ? new Date(Math.max(eligibleAt, now)).toISOString().slice(0, 10) : null,
  };
}

// Explicit clear includes pins. Keep the current hour and files the recorder
// did not create.
export function clearAll(now = Date.now()) {
  return mutate(() => clearRecordings(now));
}

async function clearRecordings(now: number) {
  const result = { removed: 0, bytes: 0, failed: [] as string[] };
  if (!existsSync(ARCHIVE_ROOT)) return result;
  const pins = await loadPins();
  const keep = currentRecordingPath(now);
  const touched = new Set<string>();
  const entries = await list({ limit: Infinity });
  for (const entry of entries) {
    if (entry.path === keep || entry.path === currentRecordingPath(Date.now())) continue;
    try {
      await unlink(join(ARCHIVE_ROOT, entry.path));
      result.removed++;
      result.bytes += entry.bytes;
      pins.delete(entry.path);
      touched.add(entry.date);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.failed.push(entry.path);
    }
  }
  for (const date of touched) await rmdir(join(ARCHIVE_ROOT, date)).catch(() => {});
  if (existsSync(PINS)) await writeFileAtomic(PINS, JSON.stringify([...pins]));
  return result;
}
