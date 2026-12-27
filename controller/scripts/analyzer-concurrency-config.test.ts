import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAnalyzerConfig } from './fixtures/analyzer-config.js';

async function readConcurrency(value?: string) {
  return (await readAnalyzerConfig('ANALYZE_CONCURRENCY', value)).concurrency;
}

test('ANALYZE_CONCURRENCY defaults to one and accepts the supported range', async () => {
  assert.equal(await readConcurrency(undefined), 1);
  assert.equal(await readConcurrency(''), 1);
  assert.equal(await readConcurrency('4'), 4);
  assert.equal(await readConcurrency('8'), 8);
});

test('ANALYZE_CONCURRENCY malformed and out-of-range values fall back without throwing', async () => {
  assert.equal(await readConcurrency('many'), 1);
  assert.equal(await readConcurrency('0'), 1);
  assert.equal(await readConcurrency('9'), 1);
});
