import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, test, type TestContext } from 'node:test';
import { MixerFixture } from './fixtures/mixer.js';
import type { QueueApi, QueueItem } from '../src/broadcast/queue.js';

const state = mkdtempSync(join(tmpdir(), 'subwave-mixer-replay-'));
process.env.STATE_DIR = state;
process.env.NAVIDROME_URL = 'http://127.0.0.1:9';
process.env.NAVIDROME_USER = 'fixture';
process.env.NAVIDROME_PASS = 'fixture';

const { config } = await import('../src/config.js');
const { Queue } = await import('../src/broadcast/queue.js');
const library = await import('../src/music/library.js');
const { readReceipt, saveReceipt } = await import('../src/broadcast/request-receipts.js');
const { writeHandoff } = await import('../src/broadcast/queue/voice-io.js');
const { queueHandoffStatus } = await import('../src/broadcast/queue/handoff-status.js');
const files = config.liquidsoap;
const now = Date.parse('2026-11-18T12:00:00Z');
const song = { id: 'song', title: 'Song', artist: 'Artist', duration: 300 };
const realSetTimeout = globalThis.setTimeout;
after(() => {
  library.shutdown();
  rmSync(state, { recursive: true, force: true });
});

function isolate(t: TestContext, instance: QueueApi) {
  t.mock.method(instance, 'persist', () => {});
  t.mock.method(instance, 'persistRecentPlays', () => {});
  t.mock.method(instance, 'applyLoudnessGain', async () => {});
  t.mock.method(instance, 'verifyPushResolved', async () => {});
  t.mock.method(instance, '_considerIdRotationRecovery', async () => {});
  t.mock.method(instance, 'log', () => {});
  instance.autoPick = false;
  instance.autoLink = false;
}

for (const snapshotSent of [false, true]) {
  test(`restart after the first receipt was saved, with stale sent=${snapshotSent}`, { timeout: 30_000 }, async t => {
    t.mock.timers.enable({ apis: ['Date'], now });
    const mixer = new MixerFixture(files);
    const suffix = String(snapshotSent);
    const first: QueueItem = { track: song, sent: false, requestedBy: 'listener',
      requestId: `request-a-${suffix}`, playId: 'first', queuedAt: new Date(now).toISOString() };
    const second: QueueItem = { ...first, requestId: `request-b-${suffix}`, playId: 'second' };
    const before = new Queue();
    isolate(t, before);
    before.upcoming = [first, second];
    saveReceipt(first.requestId!, { phase: 'queued', track: song });
    saveReceipt(second.requestId!, { phase: 'queued', track: song });

    await before.drainToLiquidsoap();
    assert.equal(mixer.acceptNext(), 'first');
    writeFileSync(config.queue.file, JSON.stringify({ upcoming: [{ ...first, sent: snapshotSent }, second] }));
    before.onTrackStarted(mixer.startNext(song, now / 1000));
    assert.equal(readReceipt(first.requestId!)?.phase, 'aired');
    assert.equal(readReceipt(second.requestId!)?.phase, 'queued');
    assert.equal(JSON.parse(readFileSync(config.queue.file, 'utf8')).upcoming.length, 2);

    mixer.events.push('restart');
    const recovered = new Queue();
    isolate(t, recovered);
    const realDrain = recovered.drainToLiquidsoap.bind(recovered);
    const drain = t.mock.method(recovered, 'drainToLiquidsoap', realDrain);
    recovered.recover();
    await drain.mock.calls[0]?.result;
    assert.deepEqual(recovered.upcoming.map(item => item.requestId), [second.requestId]);
    assert.equal(mixer.acceptNext(), 'second');
    t.mock.timers.setTime(now + 300_000);
    recovered.onTrackStarted(mixer.startNext(song, now / 1000 + 300));
    assert.equal(readReceipt(first.requestId!)?.airedAt, new Date(now).toISOString());
    assert.equal(readReceipt(second.requestId!)?.airedAt, new Date(now + 300_000).toISOString());
    assert.equal(mixer.acceptNext(), null);
    assert.deepEqual(mixer.events, ['accept first', 'start first', 'restart', 'accept second', 'start second']);
  });
}

test('a millisecond timestamp is not a valid mixer read in seconds', async () => {
  writeFileSync(files.queueReadFile, JSON.stringify({ readAt: now }));
  assert.equal((await queueHandoffStatus(now)).lastReadAt, null);
});


test('a paused mixer leaves the first handoff intact and the diagnostic advances when polling resumes', { timeout: 5000 }, async () => {
  const mixer = new MixerFixture(files);
  rmSync(files.queueReadFile, { force: true });
  assert.deepEqual(await queueHandoffStatus(now), { state: 'idle', pendingAgeMs: null, lastReadAt: null });
  await writeHandoff(files.queueFile, 'track.wav', { maxWaitMs: 20 });
  const writtenAt = statSync(files.queueFile).mtimeMs;
  const next = writeHandoff(files.queueFile, 'transition.wav', { maxWaitMs: 20 });
  await delay(80);
  assert.equal(readFileSync(files.queueFile, 'utf8'), 'track.wav');
  assert.deepEqual(await queueHandoffStatus(writtenAt + 5000), {
    state: 'waiting', pendingAgeMs: 5000, lastReadAt: null,
  });

  assert.equal(mixer.acceptNext(now / 1000), 'track.wav');
  await next;
  assert.equal(mixer.acceptNext(now / 1000 + 1), 'transition.wav');
  assert.deepEqual(await queueHandoffStatus(now), {
    state: 'idle', pendingAgeMs: null, lastReadAt: new Date(now + 1000).toISOString(),
  });
  assert.deepEqual(mixer.events, ['accept track.wav', 'accept transition.wav']);
});

test('a sticky state directory gives the mixer ownership before publishing commands', { timeout: 5000 }, async t => {
  const calls: string[] = [];
  const rename = fs.rename;
  const owner = { uid: 2300, gid: 2400 };
  t.mock.method(fs, 'lstat', async (path: string) => {
    if (path === config.stateDir) return { mode: 0o1775 };
    assert.equal(path, `${config.stateDir}/liquidsoap-tmp`);
    return { ...owner, isDirectory: () => true };
  });
  t.mock.method(fs, 'lchown', async (path: string, uid: number, gid: number) => {
    assert.deepEqual({ uid, gid }, owner);
    assert.equal(readFileSync(path, 'utf8'), 'handoff');
    calls.push(path);
  });
  t.mock.method(fs, 'rename', async (path: string, dest: string) => {
    assert.deepEqual(calls, [path]);
    assert.equal(dest, files.sayFile);
    await rename(path, dest);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(files.sayFile, { force: true });
  });
  await writeHandoff(files.sayFile, 'handoff', { maxWaitMs: 0 });
  assert.equal(readFileSync(files.sayFile, 'utf8'), 'handoff');
});

test('a slow older queue snapshot cannot replace a completed removal', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rename = fs.rename;
  const firstStaged = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  const commits: number[] = [];
  const mocked = t.mock.method(fs, 'rename', async (source: string, target: string) => {
    if (target !== config.queue.file) return rename(source, target);
    const count: number = JSON.parse(readFileSync(source, 'utf8')).upcoming.length;
    if (count === 1) {
      firstStaged.resolve();
      await releaseFirst.promise;
    }
    await rename(source, target);
    commits.push(count);
    if (commits.length === 2) written.resolve();
  });
  syncBuiltinESMExports();
  t.after(() => {
    releaseFirst.resolve();
    mocked.mock.restore();
    syncBuiltinESMExports();
  });

  const controller = new Queue();
  controller.upcoming = [{ track: song, sent: false }];
  controller.persist();
  t.mock.timers.tick(500);
  await firstStaged.promise;
  controller.upcoming = [];
  controller.history = [{ track: song }];
  controller.persist();
  t.mock.timers.tick(500);
  await new Promise<void>(resolve => realSetTimeout(resolve, 50));
  releaseFirst.resolve();
  await written.promise;

  const recovered = new Queue();
  recovered.recover();
  assert.deepEqual(commits, [1, 0]);
  assert.deepEqual(recovered.upcoming, []);
  assert.deepEqual(recovered.history, [{ track: song }]);
});
