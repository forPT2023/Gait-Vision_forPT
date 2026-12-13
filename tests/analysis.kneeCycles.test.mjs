import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeKneeCycles } from '../src/analysis/kneeCycles.js';

function gaitIntervals(times, segmentId = 1) {
  return times.slice(1).map((toMs, index) => ({
    fromMs: times[index],
    toMs,
    fromSide: index % 2 === 0 ? 'left' : 'right',
    toSide: index % 2 === 0 ? 'right' : 'left',
    segmentId
  }));
}

function kneeFrames(end = 2500, { offsetMs = 0, rightAngleOffset = 0 } = {}) {
  const frames = [];
  const knee = (time) => 60 * Math.abs(Math.sin(Math.PI * time / 1000));
  for (let time = offsetMs; time <= end; time += 50) {
    frames.push({
      mpTimestamp: time,
      angles: { leftKnee: knee(time), rightKnee: knee(time - 500) + rightAngleOffset }
    });
  }
  return frames;
}

const gait = gaitIntervals([0, 500, 1000, 1500, 2000, 2500]);
const continuous = [{ id: 1, startMs: 0, endMs: 2500 }];

test('reports stride extrema and ROM, and compares knee waveforms at matching cycle phases', () => {
  const frames = kneeFrames();
  assert.equal(frames[0].angles.leftKnee, 0);
  assert.equal(frames[0].angles.rightKnee, 60);

  const result = summarizeKneeCycles(frames, gait, { segments: continuous, cameraNearSide: 'left' });

  assert.equal(result.leftStrideCount, 2);
  assert.equal(result.rightStrideCount, 2);
  assert.equal(result.leftMaxFlexionMedian, 60);
  assert.ok(Math.abs(result.leftRomMedian - 60) < 1e-10);
  assert.ok(Math.abs(result.rightRomMedian - 60) < 1e-10);
  assert.equal(result.pairedCycleCount, 2);
  assert.ok(result.samePhaseDifferenceDeg < 1e-10);

  const offsetResult = summarizeKneeCycles(kneeFrames(2500, { rightAngleOffset: 10 }), gait,
    { segments: continuous, cameraNearSide: 'right' });
  assert.equal(offsetResult.cameraNearSide, 'right');
  assert.ok(Math.abs(offsetResult.samePhaseDifferenceDeg - 10) < 1e-10);
});

test('excludes strides spanning nonconsecutive contacts, a segment break, or no opposite-side contact', () => {
  const separated = [...gaitIntervals([0, 500], 1), ...gaitIntervals([1000, 1500, 2000], 2)];
  const result = summarizeKneeCycles(kneeFrames(), separated, { cameraNearSide: 'left' });
  assert.equal(result.leftStrideCount, 1);
  assert.equal(result.rightStrideCount, 0);
  assert.equal(result.leftRomMedian, null);
  assert.equal(result.samePhaseDifferenceDeg, null);

  const uninterruptedButNonAlternating = [
    { fromMs: 0, toMs: 500, fromSide: 'left', toSide: 'left', segmentId: 1 },
    { fromMs: 500, toMs: 1000, fromSide: 'left', toSide: 'left', segmentId: 1 }
  ];
  assert.equal(summarizeKneeCycles(kneeFrames(), uninterruptedButNonAlternating).leftStrideCount, 0);
});

test('rejects an occlusion with insufficient knee coverage even when EMA angles remain available', () => {
  const frames = kneeFrames().map((frame) => frame.mpTimestamp >= 150 && frame.mpTimestamp <= 400
    ? { ...frame, angles: { ...frame.angles, leftKnee: null }, leftKnee: 149 }
    : frame);

  const result = summarizeKneeCycles(frames, gait, { segments: continuous, cameraNearSide: 'left' });

  assert.equal(result.leftStrideCount, 1);
  assert.equal(result.rightStrideCount, 2);
  assert.equal(result.leftMinFlexionMedian, null);
  assert.equal(result.leftMaxFlexionMedian, null);
  assert.equal(result.samePhaseDifferenceDeg, null);
});

test('interpolates review edits only when the contacts are bracketed inside the same segment', () => {
  const edited = gaitIntervals([25, 525, 1025, 1525, 2025, 2475]);
  const result = summarizeKneeCycles(kneeFrames(), edited, { segments: continuous, cameraNearSide: null });
  assert.equal(result.leftStrideCount, 2);
  assert.equal(result.rightStrideCount, 2);
  assert.equal(result.cameraNearSide, null);
  assert.equal(result.samePhaseDifferenceDeg, null);

  const unbracketed = summarizeKneeCycles(kneeFrames(), edited, {
    segments: [{ id: 1, startMs: 25, endMs: 2475 }],
    cameraNearSide: 'left'
  });
  assert.equal(unbracketed.leftStrideCount, 1);
  assert.equal(unbracketed.rightStrideCount, 1);
  assert.equal(unbracketed.samePhaseDifferenceDeg, null);
});

test('does not compare isolated bilateral pairs from separate passes', () => {
  const intervals = [...gaitIntervals([0, 500, 1000, 1500], 1), ...gaitIntervals([2500, 3000, 3500, 4000], 2)];
  const result = summarizeKneeCycles(kneeFrames(4000), intervals, { cameraNearSide: 'left' });
  assert.equal(result.leftStrideCount, 2);
  assert.equal(result.rightStrideCount, 2);
  assert.equal(result.samePhaseDifferenceDeg, null);
});

test('does not compare isolated pairs across rejected contact intervals in one visible segment', () => {
  const intervals = [...gaitIntervals([0, 500, 1000, 1500]), ...gaitIntervals([2500, 3000, 3500, 4000])];
  const result = summarizeKneeCycles(kneeFrames(4000), intervals, {
    segments: [{ id: 1, startMs: 0, endMs: 4000 }],
    cameraNearSide: 'left'
  });
  assert.equal(result.leftStrideCount, 2);
  assert.equal(result.rightStrideCount, 2);
  assert.equal(result.samePhaseDifferenceDeg, null);
});
