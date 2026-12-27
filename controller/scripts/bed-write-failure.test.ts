import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, promises as files, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const state = mkdtempSync(join(tmpdir(), 'subwave-bed-write-failure-'));
const meta = join(state, 'beds.json');
process.env.STATE_DIR = state;
process.env.SOUNDS_DIR = state;
after(() => rmSync(state, { recursive: true, force: true }));
const beds = await import('../src/broadcast/beds.js');

test('only a missing bed registry is empty, failed reads stop mutations', { timeout: 5000 }, async (t) => {
  t.after(() => rmSync(meta, { recursive: true, force: true }));
  assert.deepEqual(await beds.list(), []);
  mkdirSync(meta);
  await assert.rejects(beds.ensureDefaults(), { code: 'EISDIR' });
  rmSync(meta, { recursive: true });

  for (const damaged of ['{"items":{"keep":', '{}', '{"items":[]}', '{"items":null}']) {
    writeFileSync(meta, damaged);
    await assert.rejects(beds.ensureDefaults(), /beds\.json/);
    await assert.rejects(beds.remove('keep'), /beds\.json/);
    assert.equal(readFileSync(meta, 'utf8'), damaged);
  }
  writeFileSync(meta, '{"items":{},"retired":[]}');
  await beds.ensureDefaults();
  assert.deepEqual(await beds.list(), []);
});

test('a failed bed sidecar write leaves neither a playable file nor a staging file', {
  timeout: 10000,
  skip: spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status !== 0,
}, async (t) => {
  const rate = 8000;
  const riffHeader = 44;
  const pcmBytes = 2 * rate * (beds.MIN_DURATION_SEC + 1);
  const wav = Buffer.alloc(riffHeader + pcmBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcmBytes, 40);

  // Fail only the final rename. A directory in place of beds.json would
  // already fail the initial read, leaving the rollback path untested.
  const rename = files.rename;
  const fault = t.mock.method(files, 'rename', async (...args: Parameters<typeof rename>) => {
    if (String(args[1]).endsWith('/beds.json')) throw new Error('rename failed on beds.json');
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(beds.importAudio(wav, { name: 'fixture', originalName: 'fixture.wav' }),
      /rename.*beds\.json/);
    assert.deepEqual(readdirSync(join(state, 'beds')), []);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }

  const item = await beds.importAudio(wav, { name: 'fixture', originalName: 'fixture.wav' });
  assert.deepEqual(readdirSync(join(state, 'beds')), [item.file]);
  assert.deepEqual((await beds.list()).map(bed => bed.name), ['fixture']);
});
