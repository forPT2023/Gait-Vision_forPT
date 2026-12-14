import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../src/analysis/constants.js';
import {
  mergeInitialContactRecovery,
  planInitialContactRecovery,
  supportsRecoveredInitialContact
} from '../src/analysis/contactRecovery.js';

const DIMENSIONS = { canvasWidth: 1280, canvasHeight: 720 };

function observation(timestamp, { x = 0.5, rightDepth = -0.12 } = {}) {
  const contactPoint = (dx, y) => ({ x: x + dx, y, visibility: 0.9 });
  const landmarks = Array(33).fill(null);
  landmarks[LM.LEFT_SHOULDER] = contactPoint(0.035, 0.35);
  landmarks[LM.RIGHT_SHOULDER] = contactPoint(-0.035, 0.35);
  landmarks[LM.LEFT_HIP] = contactPoint(0.025, 0.52);
  landmarks[LM.RIGHT_HIP] = contactPoint(-0.025, 0.52);
  landmarks[LM.LEFT_ANKLE] = contactPoint(0.05, 0.77);
  landmarks[LM.LEFT_HEEL] = contactPoint(0.05, 0.8);
  landmarks[LM.RIGHT_ANKLE] = contactPoint(-0.05, 0.79);
  landmarks[LM.RIGHT_HEEL] = contactPoint(-0.05, 0.82);
  const worldLandmarks = [];
  worldLandmarks[LM.LEFT_HEEL] = { z: 0, visibility: 0.95 };
  worldLandmarks[LM.RIGHT_HEEL] = { z: rightDepth, visibility: 0.95 };
  return { timestamp, landmarks, worldLandmarks, contactUsable: true };
}

function samples(firstUsableIndex, length = 30, options) {
  return Array.from({ length }, (_, index) => {
    const timestamp = 281 + Math.round(index * 1000 / 30);
    return index >= firstUsableIndex ? observation(timestamp, options) : { timestamp, contactUsable: false };
  });
}

test('plans a short center crop only for a delayed, centrally framed first track', () => {
  const plan = planInitialContactRecovery(samples(17), DIMENSIONS);
  assert.deepEqual(plan, {
    firstUsableIndex: 17, endIndex: 22, warmupFrames: 3, crop: { x: 0.25, y: 0, w: 0.5, h: 1 }
  });
  assert.equal(planInitialContactRecovery(samples(3), DIMENSIONS), null);
  assert.equal(planInitialContactRecovery(samples(13), DIMENSIONS), null);
  assert.equal(planInitialContactRecovery(samples(39, 50), DIMENSIONS), null);
  assert.equal(planInitialContactRecovery(samples(17, 21), DIMENSIONS), null);
  assert.equal(planInitialContactRecovery(samples(17, 30, { x: 0.22 }), DIMENSIONS), null);
});

test('inserts exact matching observations only and preserves the original usable track', () => {
  const primary = samples(17);
  const retry = samples(3);
  const plan = planInitialContactRecovery(primary, DIMENSIONS);
  const merged = mergeInitialContactRecovery(primary, retry, plan, DIMENSIONS);
  assert.deepEqual(merged.recoveredIndices, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  for (const index of merged.recoveredIndices) {
    assert.equal(merged.frames[index].timestamp, primary[index].timestamp);
    assert.equal(merged.frames[index].landmarks, retry[index].landmarks);
    assert.equal(primary[index].contactUsable, false);
  }
  assert.equal(merged.frames[2], primary[2]);
  assert.ok(merged.frames.slice(17).every((frame, index) => frame === primary[index + 17]));
});

test('keeps the primary track when the retry differs in identity or exact overlap time', () => {
  const primary = samples(17);
  const plan = planInitialContactRecovery(primary, DIMENSIONS);
  const shifted = samples(3, 30, { x: 0.61 });
  const offset = samples(3).map(frame => ({ ...frame, timestamp: frame.timestamp + 1 }));
  const incompatibleFeet = samples(3);
  for (const frame of incompatibleFeet.slice(17, 23)) {
    frame.landmarks[LM.RIGHT_HEEL] = { ...frame.landmarks[LM.RIGHT_HEEL], x: 0.7 };
  }
  for (const retry of [shifted, offset, incompatibleFeet]) {
    const merged = mergeInitialContactRecovery(primary, retry, plan, DIMENSIONS);
    assert.equal(merged.frames, primary);
    assert.deepEqual(merged.recoveredIndices, []);
  }
});

test('does not bridge a missing or discontinuous observation within the retry', () => {
  const primary = samples(17);
  const plan = planInitialContactRecovery(primary, DIMENSIONS);
  const retry = samples(3);
  retry[9] = { timestamp: retry[9].timestamp, contactUsable: false };
  const merged = mergeInitialContactRecovery(primary, retry, plan, DIMENSIONS);
  assert.deepEqual(merged.recoveredIndices, [10, 11, 12, 13, 14, 15, 16]);
  assert.equal(merged.frames[8], primary[8]);
});

test('requires a visible directional foot lead in several frames for retry-only contacts', () => {
  const primary = samples(17);
  const plan = planInitialContactRecovery(primary, DIMENSIONS);
  const stable = mergeInitialContactRecovery(primary, samples(3), plan, DIMENSIONS);
  const uncertain = mergeInitialContactRecovery(primary, samples(3, 30, { rightDepth: -0.02 }), plan, DIMENSIONS);
  const event = { type: 'right_heel_strike', timestamp: primary[9].timestamp };
  assert.equal(supportsRecoveredInitialContact(event, stable, DIMENSIONS), true);
  assert.equal(supportsRecoveredInitialContact(event, uncertain, DIMENSIONS), false);
  assert.equal(supportsRecoveredInitialContact({ ...event, type: 'left_heel_strike' }, stable, DIMENSIONS), false);
  assert.equal(supportsRecoveredInitialContact({ ...event, timestamp: event.timestamp + 1 }, stable, DIMENSIONS), false);
  assert.equal(supportsRecoveredInitialContact({ ...event, timestamp: primary[17].timestamp }, stable, DIMENSIONS), false);
});
