import assert from 'node:assert/strict';
import test from 'node:test';
import { get, peek, setCache } from '../src/settings/store.js';
import { searchWeb } from '../src/skills/web-search.js';

test('Tavily receives the recency filter and caches each time range separately', async (t) => {
  const previous = peek();
  setCache({ ...get(), search: { provider: 'tavily', apiKey: 'fixture' } });
  t.after(() => setCache(previous));
  const requests: Array<{ time_range?: string }> = [];
  t.mock.method(globalThis, 'fetch', (_url, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Promise.resolve(Response.json({ answer: 'fixture' }));
  });

  await searchWeb('artist news', { recency: 'week' });
  await searchWeb('artist news');
  await searchWeb('artist news', { recency: 'week' });
  assert.deepEqual(requests.map((request) => request.time_range), ['week', undefined]);
});
