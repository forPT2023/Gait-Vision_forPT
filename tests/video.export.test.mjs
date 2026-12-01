import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExportFrames, createSourceFrameRateSampler, normalizeVideoRange, seekDecodedVideoFrame } from '../src/video/export.js';
import { getAnalysisTimestampOffset, getMediaPipeTimestamp } from '../src/video/runtime.js';

test('new source anchors at latest detection, including frames from camera preview', () => {
  const lastDetectionMs = 7600;
  for (const currentTime of [0.020, 7.6003, 9]) {
    const offset = getAnalysisTimestampOffset(currentTime * 1000, lastDetectionMs);
    const timestamp = getMediaPipeTimestamp({ hasStream: false, currentTime, offset });
    assert.ok(timestamp > lastDetectionMs);
    const later = getMediaPipeTimestamp({ hasStream: false, currentTime: currentTime + 0.120, offset });
    assert.ok(Math.abs(later - timestamp - 120) <= 1);
  }
});

test('source frame rate remains 30 fps even if only every sixth presented frame reached analysis', () => {
  const sampler = createSourceFrameRateSampler();
  for (let i = 0; i < 30; i += 6) sampler.add({ mediaTime: i / 30, presentedFrames: i + 1 });
  assert.equal(sampler.getRate(), 30);
});

test('trimmed video export includes lead-in without extrapolating marker samples into missing frames', () => {
  const first = { elapsedMs: 130 };
  const last = { elapsedMs: 450 };
  const range = normalizeVideoRange({ startSec: 2, endSec: 2.49 }, 10);
  const frames = buildExportFrames({ range, fps: 30, analysisVideoStartMs: 2000, analysisData: [first, last] });
  assert.equal(frames[0].targetSec, 2);
  assert.equal(frames[0].ptsMicros, 0);
  assert.equal(frames[0].dataPoint, null);
  assert.equal(frames[4].dataPoint, first);
  assert.equal(frames[8].dataPoint, null);
  assert.equal(frames[14].dataPoint, last);
  assert.equal(frames.at(-1).ptsMicros + frames.at(-1).durationMicros, 490000);
  assert.ok(frames.at(-1).targetSec < range.endSec);
  assert.equal(normalizeVideoRange({ startSec: 10, endSec: 11 }, 10), null);
});

class TestVideo extends EventTarget {
  readyState = 4;
  seeking = false;
  seeks = [];
  #time = 0;
  get currentTime() { return this.#time; }
  set currentTime(value) {
    this.seeking = true;
    this.#time = value;
    this.seeks.push(value);
  }
  finishSeek() {
    this.seeking = false;
    this.dispatchEvent(new Event('seeked'));
  }
}

test('30 fps seeks decode each target rather than use an earlier frame within 50 ms', async () => {
  const video = new TestVideo();
  for (const targetSec of [0, 1 / 30, 2 / 30, 3 / 30]) {
    const pending = seekDecodedVideoFrame({ video, targetSec, fps: 30 });
    video.finishSeek();
    await pending;
    assert.equal(video.currentTime, targetSec);
  }
  assert.deepEqual(video.seeks, [1 / 30, 2 / 30, 3 / 30]);
});

test('in-flight video seek can be cancelled and the same decoder used again', async () => {
  const video = new TestVideo();
  const controller = new AbortController();
  const pending = seekDecodedVideoFrame({ video, targetSec: 2, fps: 30, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  const retry = seekDecodedVideoFrame({ video, targetSec: 3, fps: 30 });
  video.finishSeek();
  await retry;
  assert.equal(video.currentTime, 3);
});
