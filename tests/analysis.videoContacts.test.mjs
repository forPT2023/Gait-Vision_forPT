import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../src/analysis/constants.js';
import { detectVideoContacts, isVideoContactObservation } from '../src/analysis/videoContacts.js';

const SAGITTAL = { plane: 'sagittal', canvasWidth: 1000, canvasHeight: 1000, cameraNearSide: 'left' };
const FRONTAL = { plane: 'frontal', canvasWidth: 720, canvasHeight: 1280 };
const FOOT_INDICES = [[LM.LEFT_ANKLE, LM.LEFT_HEEL], [LM.RIGHT_ANKLE, LM.RIGHT_HEEL]];

function poses({ hipX, hipY, torsoSize, feet, timestamp }) {
  const landmarks = Array(33).fill(null);
  const point = (x, y) => ({ x, y, visibility: 0.95, presence: 0.95 });
  landmarks[LM.LEFT_HIP] = point(hipX + 0.03, hipY);
  landmarks[LM.RIGHT_HIP] = point(hipX - 0.03, hipY);
  landmarks[LM.LEFT_SHOULDER] = point(hipX + 0.04, hipY - torsoSize);
  landmarks[LM.RIGHT_SHOULDER] = point(hipX - 0.04, hipY - torsoSize);
  feet.forEach(({ x, y }, side) => {
    const [ankle, heel] = FOOT_INDICES[side];
    landmarks[ankle] = point(x, y - 0.026);
    landmarks[heel] = point(x, y);
  });
  return { timestamp, landmarks };
}

function sagittalFrame(timestamp, { moving = true, swapFarSwing = false, mirror = false } = {}) {
  const direction = mirror ? -1 : 1;
  const bodyX = time => (mirror ? 0.85 : 0.15) + direction * (moving ? time : 0) * 0.00017;
  const feet = [500, 1000].map((offset, side) => {
    const strike = Math.floor((timestamp - offset) / 1000) * 1000 + offset;
    const phase = timestamp - strike;
    const progression = Math.max(0, (phase - 550) / 450);
    const swing = progression ** 2 * (2 - progression);
    const x = bodyX(strike + (moving ? swing * 1000 : 0)) + direction * 0.07;
    const y = (side === 0 ? 0.846 : 0.819) + 0.035 * (x - 0.4) - (moving ? 0.07 * Math.sin(progression * Math.PI) : 0);
    return { x, y };
  });
  if (swapFarSwing && timestamp % 1000 >= 875) feet.reverse();
  return poses({ hipX: bodyX(timestamp), hipY: 0.53, torsoSize: 0.18, feet, timestamp });
}

function frontalFrame(timestamp, { moving = true } = {}) {
  const walkTime = moving ? Math.max(0, timestamp - 400) : 0;
  const midY = 0.746 + walkTime * 0.000042;
  const separation = 0.075 * Math.sin(walkTime * Math.PI / 500);
  const feet = [
    { x: 0.55, y: midY + separation / 2 },
    { x: 0.45, y: midY - separation / 2 }
  ];
  return poses({
    hipX: 0.5, hipY: 0.53, torsoSize: 0.17 + walkTime * 0.000026, feet, timestamp
  });
}

function samples(makeFrame, { begin = 0, end = 3900, samplingMs = 25 } = {}) {
  const frames = [];
  for (let i = begin; i <= end; i += samplingMs) frames.push(makeFrame(i));
  return frames;
}

function assertContacts(events, expected, toleranceMs) {
  assert.deepEqual(events.map(({ type }) => type.replace('_heel_strike', '')), expected.map(([side]) => side));
  for (const [i, event] of events.entries()) {
    assert.ok(Math.abs(event.timestamp - expected[i][1]) <= toleranceMs,
      `Expected ${event.type} near ${expected[i][1]} ms, got ${event.timestamp}`);
  }
}

test('estimates sagittal contacts in either direction without changing anatomical sides', () => {
  const expected = [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ];
  for (const mirror of [false, true]) {
    const frames = samples(time => sagittalFrame(time, { mirror }));
    assertContacts(detectVideoContacts(frames, SAGITTAL), expected, 90);
  }
});

test('the foreground/background ground tracks recover side when a sagittal foot is briefly relabeled', () => {
  const frames = samples(time => sagittalFrame(time, { swapFarSwing: true }));
  assertContacts(detectVideoContacts(frames, SAGITTAL), [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ], 90);
});

test('frontal contacts follow support transitions as a person approaches the camera', () => {
  const frames = samples(frontalFrame, { end: 3250 }).map(frame => ({
    ...frame, mpTimestamp: frame.timestamp + 90000
  }));
  assertContacts(detectVideoContacts(frames, FRONTAL), [
    ['left', 90500], ['right', 91000], ['left', 91500],
    ['right', 92000], ['left', 92500], ['right', 93000]
  ], 70);
  const originalTimes = new Set(frames.map(frame => frame.mpTimestamp));
  assert.ok(detectVideoContacts(frames, FRONTAL).every(event => originalTimes.has(event.timestamp)));
});

test('a stance, camera pan of a stance, and sparse samples do not produce automatic contacts', () => {
  for (const [makeFrame, options] of [[sagittalFrame, SAGITTAL], [frontalFrame, FRONTAL]]) {
    const staticFrames = samples(time => makeFrame(time, { moving: false }));
    assert.deepEqual(detectVideoContacts(staticFrames, options), []);
    const panningFrames = staticFrames.map(frame => ({
      ...frame,
      landmarks: frame.landmarks.map(point => point ? { ...point, x: point.x + 0.0001 * frame.timestamp } : null)
    }));
    assert.deepEqual(detectVideoContacts(panningFrames, options), []);
    for (const samplingMs of [67, 100]) {
      const sparse = samples(makeFrame, { samplingMs });
      assert.deepEqual(detectVideoContacts(sparse, options), []);
    }
    const resampled = samples(makeFrame);
    assert.deepEqual(detectVideoContacts(resampled, { ...options, sourceFps: 15 }), []);
  }
});

test('a rejected or missing sample splits the observations supporting a candidate', () => {
  const approach = time => {
    const frame = frontalFrame(time);
    frame.landmarks[LM.LEFT_SHOULDER].y -= 0.000035 * Math.max(0, time - 400);
    frame.landmarks[LM.RIGHT_SHOULDER].y -= 0.000035 * Math.max(0, time - 400);
    return frame;
  };
  const frames = samples(approach, { begin: 250, end: 950 });
  assertContacts(detectVideoContacts(frames, FRONTAL), [['left', 500]], 50);
  assert.deepEqual(detectVideoContacts(frames.map(frame => frame.timestamp === 500
    ? { ...frame, observation: { contactUsable: false } } : frame), FRONTAL), []);

  const withoutCoverage = [
    ...samples(approach, { begin: 375, end: 475 }),
    ...samples(approach, { begin: 750, end: 800 })
  ];
  assert.deepEqual(detectVideoContacts(withoutCoverage, FRONTAL), []);
});

test('contact sampling requires legs and torso inside the image with usable landmarks', () => {
  const frame = frontalFrame(750);
  assert.equal(isVideoContactObservation(frame), true);
  const landmarks = frame.landmarks.slice();
  landmarks[LM.RIGHT_HEEL] = { ...landmarks[LM.RIGHT_HEEL], y: 1.1 };
  assert.equal(isVideoContactObservation({ ...frame, landmarks }), false);
  landmarks[LM.RIGHT_HEEL] = { ...frame.landmarks[LM.RIGHT_HEEL], presence: 0.2 };
  assert.equal(isVideoContactObservation({ ...frame, landmarks }), false);
  assert.equal(isVideoContactObservation({ ...frame, contactUsable: false }), false);
});

test('sagittal fallback does not assign an anatomically uncertain landmark track', () => {
  const frames = samples(sagittalFrame).map(frame => ({
    ...frame, reliability: { left: false, right: true }
  }));
  const events = detectVideoContacts(frames, { ...SAGITTAL, cameraNearSide: null });
  assertContacts(events, [['right', 1000], ['right', 2000], ['right', 3000]], 90);
});
