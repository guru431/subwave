// The bug this pins (#1636): the sidecar base URL defaulted to '', so a
// controller whose compose file predated the ANALYZE_URL line got an EMPTY
// candidate list and reported "no analysis engine running" with a healthy
// analyzer container one DNS name away. The default is now the compose service
// name, exactly as config.navidrome.url has always resolved Navidrome.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAnalyzerConfig } from './fixtures/analyzer-config.js';

async function readUrls(value?: string) {
  return (await readAnalyzerConfig('ANALYZE_URL', value)).urls;
}

test('an unset ANALYZE_URL still points at the compose sidecar', async () => {
  assert.deepEqual(await readUrls(undefined), ['http://analyzer:8080']);
});

test('an EMPTY ANALYZE_URL is absent, not a disabled sidecar', async () => {
  // `ANALYZE_URL=` is an ordinary compose line; the documented way to run with
  // no local analyzer is ANALYZER_REPLICAS=0, which removes the container and
  // leaves this candidate as a plain probe miss.
  assert.deepEqual(await readUrls(''), ['http://analyzer:8080']);
});

test("an explicit URL wins — a remote analyzer is still the operator's call", async () => {
  assert.deepEqual(await readUrls('http://analyzer.example:8080'), ['http://analyzer.example:8080']);
});

test('a malformed URL falls back to the sidecar rather than emptying the list', async () => {
  assert.deepEqual(await readUrls('not a url'), ['http://analyzer:8080']);
});
