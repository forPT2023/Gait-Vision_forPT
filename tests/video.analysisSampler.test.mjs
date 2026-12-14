import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoAnalysisSampler } from '../src/video/analysisSampler.js';

test('video analysis samples the same range in order independent of seek duration', async () => {
  const range = { startSec: 0.5, endSec: 0.6 };
  const runs = [];
  for (const delay of [0, 4]) {
    const requested = [];
    const sampler = createVideoAnalysisSampler({
      video: {},
      range,
      async seek({ targetSec }) {
        requested.push(targetSec);
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      }
    });
    const sourceTimes = [];
    for (let time; (time = await sampler.next()) !== null;) sourceTimes.push(time);
    assert.deepEqual(sourceTimes, [0.5, 0.5 + 1 / 30, 0.5 + 2 / 30]);
    assert.ok(requested.every((time, index) => time > sourceTimes[index] && time < range.endSec));
    runs.push(requested);
  }
  assert.deepEqual(...runs);
});

test('video analysis does not submit a decoded sample after cancellation', async () => {
  const controller = new AbortController();
  const sampler = createVideoAnalysisSampler({
    video: {},
    range: { startSec: 0, endSec: 10 },
    signal: controller.signal,
    seek: async () => controller.abort()
  });
  await assert.rejects(sampler.next(), { name: 'AbortError' });
});
