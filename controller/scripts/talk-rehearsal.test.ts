import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const state = mkdtempSync(join(tmpdir(), 'subwave-talk-rehearsal-'));
process.env.STATE_DIR = state;
process.env.TZ = 'UTC';
const { rehearsalStart, rehearseTalkHour } = await import('../src/broadcast/scheduler.js');
const settings = await import('../src/settings.js');

test('clock selection handles a skipped and a repeated hour', () => {
  assert.equal(rehearsalStart('2026-03-08T02:00', 'America/New_York'), null);
  assert.equal(rehearsalStart('2026-11-01T01:00', 'America/New_York'), Date.parse('2026-11-01T05:00Z'));
});

test('track boundary airs a deferred ident without running the station', async () => {
  await settings.load();
  const before = readdirSync(state);
  const start = Date.parse('2026-12-12T10:00:00Z');
  const result = rehearseTalkHour(start, [17, 47]);
  assert.equal(result.minutes.length, 60);
  assert.ok(result.minutes[17]?.trackBoundary);
  assert.ok(result.minutes[15]?.events.some(event => event.kind === 'station-id' && event.outcome === 'Queued for next track'));
  assert.ok(result.minutes[17]?.events.some(event => event.kind === 'station-id' && event.outcome === 'Airs at track boundary'));
  assert.deepEqual(readdirSync(state), before);
});

test.after(() => rmSync(state, { recursive: true, force: true }));
