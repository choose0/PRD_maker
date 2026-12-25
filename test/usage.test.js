import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseUsage, cached } from '../src/usage.js';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

const bucket = (window, remaining_fraction, reset_time) => ({ window, remaining_fraction, reset_time });
const raw = {
  claude: { available: true, error: false, fiveHourPercent: 55, sevenDayPercent: 10, fiveHourReset: '2026-12-25T19:20:00.000Z', sevenDayReset: null },
  agy: { command: { data: { groups: [
    { name: 'Gemini Models', buckets: [bucket('weekly', 0.928, '2026-12-27T11:31:04Z'), bucket('5h', 0.754, '2026-12-25T18:53:21Z')] },
    { name: 'Claude and GPT models', buckets: [bucket('weekly', 0.5), bucket('5h', 1)] },
  ] } } },
};

test('남은 비율을 5시간과 주간으로 나눠 보여준다', () => {
  assert.deepEqual(parseUsage(raw), [
    { label: 'Claude 5시간', left: 45, reset: '2026-12-25T19:20:00.000Z' },
    { label: 'Claude 주간', left: 90, reset: null },
    { label: 'Gemini 5시간', left: 75, reset: '2026-12-25T18:53:21Z' },
    { label: 'Gemini 주간', left: 93, reset: '2026-12-27T11:31:04Z' },
  ]);
});

test('읽지 못한 곳은 남은 비율을 비운다', () => {
  const list = parseUsage({ claude: { error: true, fiveHourPercent: 3 }, agy: null });
  assert.deepEqual(list.map(u => u.left), [null, null, null, null]);
});

test('1분 안에 다시 물으면 새로 읽지 않는다', async () => {
  let reads = 0, now = 0;
  const get = cached(async () => ++reads, 60_000, () => now);
  assert.deepEqual([await get(), await get()], [1, 1]);
  now = 60_000;
  assert.equal(await get(), 2);
  assert.equal(await get(true), 3); // 새로 고침은 시간을 기다리지 않는다
});

test('화면에 사용량을 내준다', async () => {
  const store = createStore(await mkdtemp(path.join(tmpdir(), 'prd-usage-')));
  const app = createApp({ store, usage: async () => parseUsage(raw) });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${app.address().port}/api/usage`);
  assert.equal((await res.json())[0].left, 45);
  app.closeAllConnections();
  app.close();
});
