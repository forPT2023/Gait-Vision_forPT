import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoAnalysisSampler } from '../src/video/analysisSampler.js';

function createPresentationHarness(t) {
  const paints = new Map();
  const frames = new Map();
  let nextId = 0;
  const schedule = (queue, callback) => {
    const id = nextId++;
    queue.set(id, callback);
    return id;
  };
  for (const [key, implementation] of [
    ['requestAnimationFrame', callback => schedule(paints, callback)],
    ['cancelAnimationFrame', id => paints.delete(id)]
  ]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: implementation });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }

  function runCallbacks(queue, ...args) {
    const callbacks = [...queue.values()];
    queue.clear();
    for (const callback of callbacks) callback(...args);
  }

  return {
    paints, frames,
    video: {
      paused: true, currentTime: 0,
      requestVideoFrameCallback: callback => schedule(frames, callback),
      cancelVideoFrameCallback: id => frames.delete(id)
    },
    present: mediaTime => runCallbacks(frames, 0, { mediaTime }),
    paint: () => runCallbacks(paints, 0)
  };
}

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

test('a paused seek waits for a fresh first presentation even when the VFR frame starts before the sample', async t => {
  const harness = createPresentationHarness(t);
  const sampler = createVideoAnalysisSampler({
    video: harness.video, range: { startSec: 0.5, endSec: 0.57 },
    async seek({ video, targetSec }) { video.currentTime = targetSec; }
  });
  const first = sampler.next();
  await Promise.resolve();
  harness.present(0); // The decoder still presents the frame from before the seek.
  assert.equal(harness.paints.size, 0);
  harness.present(0.46);
  assert.equal(harness.paints.size, 1);
  harness.paint();
  assert.equal(await first, 0.5);

  const repeated = sampler.next();
  await Promise.resolve();
  // The same source frame can extend into the next sample without a new callback.
  for (let tick = 0; tick < 3; tick++) harness.paint();
  assert.equal(await repeated, 0.5 + 1 / 30);
  assert.equal(harness.frames.size, 0);
});

test('aborting a paused seek cancels its pending frame and paint callbacks', async t => {
  const harness = createPresentationHarness(t);
  const controller = new AbortController();
  const sampler = createVideoAnalysisSampler({
    video: harness.video, range: { startSec: 0, endSec: 1 },
    signal: controller.signal,
    async seek({ video, targetSec }) { video.currentTime = targetSec; }
  });

  const pending = sampler.next();
  await Promise.resolve();
  assert.equal(harness.frames.size, 1);
  assert.equal(harness.paints.size, 1);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(harness.frames.size, 0);
  assert.equal(harness.paints.size, 0);
});
