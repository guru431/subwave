// Admin-gated index + download of the hourly broadcast archives that
// Liquidsoap writes under state/archive/. See broadcast/archives.ts for the
// on-disk layout.
import express from 'express';
import { statSync } from 'node:fs';
import { requireAdmin } from '../middleware/auth.js';
import { list, resolveEntry, openStream, clearAll, updatePins, retentionSummary } from '../broadcast/archives.js';
import { queue } from '../broadcast/queue.js';
import * as settings from '../settings.js';

export const router = express.Router();

router.get('/archives', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(parseInt(String(req.query.limit ?? ''), 10) || 500, 5000);
    const entries = await list({ limit: Infinity });
    res.json({
      archives: entries.slice(0, Math.max(1, limit)),
      ...retentionSummary(entries, settings.get().archive.retentionDays),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/archives/pins', requireAdmin, async (req, res) => {
  const { paths, pinned } = req.body ?? {};
  if (!Array.isArray(paths) || !paths.length || paths.length > 5000
      || paths.some(path => typeof path !== 'string') || typeof pinned !== 'boolean') {
    return res.status(400).json({ error: 'expected recording paths and pinned status' });
  }
  try {
    if (!await updatePins(paths, pinned)) return res.status(400).json({ error: 'recording unavailable' });
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Collection-level DELETE keeps the hour the mixer is currently recording.
router.delete('/archives', requireAdmin, async (_req, res) => {
  try {
    const result = await clearAll();
    queue.log('scheduler', `archive cleared — ${result.removed} hour(s), ${result.bytes} bytes freed`);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Forces a download rather than inline playback: an hour-long MP3 played inline
// reads as if it were the live stream.
router.get('/archives/file/:date/:hour', requireAdmin, (req, res) => {
  const rel = `${req.params.date}/${req.params.hour}`;
  const abs = resolveEntry(rel);
  if (!abs) return res.status(404).json({ error: 'archive not found' });
  const st = statSync(abs);
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Content-Length', String(st.size));
  res.setHeader('Content-Disposition', `attachment; filename="${rel.replace('/', '_')}"`);
  openStream(abs).pipe(res);
});
