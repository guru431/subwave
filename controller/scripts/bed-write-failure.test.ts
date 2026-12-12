import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const state = mkdtempSync(join(tmpdir(), 'subwave-bed-write-failure-'));
process.env.STATE_DIR = state;
after(() => rmSync(state, { recursive: true, force: true }));
const beds = await import('../src/broadcast/beds.js');

test('a failed bed sidecar write leaves neither a playable file nor a staging file', {
  skip: spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status !== 0,
}, async () => {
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

  const meta = join(state, 'beds.json');
  mkdirSync(meta);
  await assert.rejects(beds.importAudio(wav, { name: 'fixture', originalName: 'fixture.wav' }),
    /rename.*beds\.json/);
  assert.deepEqual(readdirSync(join(state, 'beds')), []);

  rmSync(meta, { recursive: true });
  const item = await beds.importAudio(wav, { name: 'fixture', originalName: 'fixture.wav' });
  assert.deepEqual(readdirSync(join(state, 'beds')), [item.file]);
  assert.deepEqual((await beds.list()).map(bed => bed.name), ['fixture']);
});
