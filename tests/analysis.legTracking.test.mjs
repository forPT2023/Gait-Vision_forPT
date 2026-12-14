import assert from 'node:assert/strict';
import test from 'node:test';
import { createLegTracker } from '../src/analysis/legTracking.js';
import { LM } from '../src/analysis/constants.js';

const DISTAL_LEFT = [LM.LEFT_KNEE, LM.LEFT_ANKLE, LM.LEFT_HEEL, LM.LEFT_FOOT_INDEX];
const DISTAL_RIGHT = [LM.RIGHT_KNEE, LM.RIGHT_ANKLE, LM.RIGHT_HEEL, LM.RIGHT_FOOT_INDEX];

function pose(leftAnkleX, rightAnkleX, options = {}) {
  const landmarks = Array(33).fill(null);
  const worldLandmarks = Array(33).fill(null);
  const add = (index, x, y, z, visibility = 0.94) => {
    landmarks[index] = { x, y, z, visibility, presence: 0.96 };
    worldLandmarks[index] = { x: x - 0.5, y: y - 0.5, z: z * 2, visibility, presence: 0.96 };
  };
  add(LM.LEFT_SHOULDER, 0.50, 0.30, -0.08);
  add(LM.RIGHT_SHOULDER, 0.51, 0.31, 0.08);
  add(LM.LEFT_HIP, 0.50, 0.50, -0.05);
  add(LM.RIGHT_HIP, 0.51, 0.50, 0.05);
  for (const [indices, ankleX, depth, visibility] of [
    [DISTAL_LEFT, leftAnkleX, -0.09, options.leftVisibility ?? 0.97],
    [DISTAL_RIGHT, rightAnkleX, 0.09, options.rightVisibility ?? 0.76]
  ]) {
    add(indices[0], (ankleX + 0.50) / 2, 0.65, depth, visibility);
    add(indices[1], ankleX, 0.80, depth, visibility);
    add(indices[2], ankleX + 0.008, 0.82, depth, visibility);
    add(indices[3], ankleX - 0.022, 0.84, depth, visibility);
  }
  return { landmarks, worldLandmarks };
}

function tracker(overrides = {}) {
  return createLegTracker({ plane: 'sagittal', cameraNearSide: 'left', canvasWidth: 800, canvasHeight: 500, ...overrides });
}

function seed(tracking) {
  tracking.update({ timestamp: 0, ...pose(0.44, 0.57) });
  return tracking.update({ timestamp: 33, ...pose(0.44, 0.56) });
}

test('frontal observations pass through without assigning sagittal laterality', () => {
  const sample = pose(0.44, 0.56);
  const result = tracker({ plane: 'frontal' }).update({ timestamp: 0, ...sample });
  assert.equal(result.landmarks, sample.landmarks);
  assert.equal(result.worldLandmarks, sample.worldLandmarks);
  assert.equal(result.reliability.orientation, 'not-applicable');
  assert.equal(result.reliability.left, true);
  assert.equal(result.reliability.right, true);
});

test('requires observed continuity and can follow raw sides with unknown camera position', () => {
  const tracking = tracker({ cameraNearSide: null });
  const first = tracking.update({ timestamp: 0, ...pose(0.44, 0.57) });
  const second = tracking.update({ timestamp: 33, ...pose(0.44, 0.56) });
  assert.equal(first.reliability.left, false);
  assert.equal(first.reliability.orientation, 'uncertain');
  assert.equal(second.reliability.cameraNearSide, null);
  assert.equal(second.reliability.orientation, 'original');
  assert.equal(second.reliability.left, true);
  assert.equal(second.reliability.right, true);
});

test('the same observed distal chain moves in both arrays without rewriting points', () => {
  const tracking = tracker();
  seed(tracking);
  // MediaPipe may put the opposite foot at the predicted left position while
  // reporting image/world depth in the same nominal left-before-right order.
  const sample = pose(0.55, 0.439, { leftVisibility: 0.88, rightVisibility: 0.64 });
  const result = tracking.update({ timestamp: 66, ...sample });
  assert.equal(result.reliability.orientation, 'swapped');
  assert.equal(result.reliability.proximalSwapped, false);
  assert.equal(result.reliability.distalSwapped, true);
  assert.equal(result.reliability.left, true);
  for (const [i, left] of DISTAL_LEFT.entries()) {
    const right = DISTAL_RIGHT[i];
    assert.equal(result.landmarks[left], sample.landmarks[right]);
    assert.equal(result.worldLandmarks[left], sample.worldLandmarks[right]);
  }
  assert.equal(result.landmarks[LM.LEFT_ANKLE].visibility, 0.64);
  assert.equal(sample.landmarks[LM.LEFT_ANKLE].x, 0.55);
  assert.equal(result.landmarks[LM.LEFT_HIP], sample.landmarks[LM.LEFT_HIP]);
  assert.equal(result.worldLandmarks[LM.LEFT_HIP], sample.worldLandmarks[LM.LEFT_HIP]);
  assert.equal(tracking.update({ timestamp: 99, ...pose(0.54, 0.438) }).reliability.distalSwapped, true);
  assert.equal(tracking.update({ timestamp: 132, ...pose(0.438, 0.53) }).reliability.distalSwapped, false);
});

test('a known right-camera side can anchor a model whose initial proximal ordering is reversed', () => {
  const result = seed(tracker({ cameraNearSide: 'right' }));
  assert.equal(result.reliability.cameraNearSide, 'right');
  assert.equal(result.reliability.proximalSwapped, true);
  assert.equal(result.reliability.distalSwapped, true);
  assert.equal(result.landmarks[LM.RIGHT_SHOULDER].z, -0.08);
  assert.equal(result.worldLandmarks[LM.RIGHT_HIP].z, -0.10);
  assert.equal(result.landmarks[LM.RIGHT_ANKLE].x, 0.44);
});

test('a short far-side occlusion retains a matched visible limb without assigning the obscured side', () => {
  const tracking = tracker();
  seed(tracking);
  const sample = pose(0.44, 0.55, { rightVisibility: 0.2 });
  const result = tracking.update({ timestamp: 66, ...sample });
  assert.equal(result.reliability.left, true);
  assert.equal(result.reliability.right, false);
  assert.equal(result.landmarks[LM.RIGHT_ANKLE].visibility, 0.2);
});

test('sustained overlap with no stance anchor withholds assignments until a clean restart', () => {
  const tracking = tracker();
  seed(tracking);
  const merged = pose(0.49, 0.492);
  const firstMerge = tracking.update({ timestamp: 66, ...merged });
  const secondMerge = tracking.update({ timestamp: 99, ...merged });
  const overlappingHistory = tracking.update({ timestamp: 132, ...pose(0.44, 0.56) });
  const firstSeparated = tracking.update({ timestamp: 265, ...pose(0.44, 0.56) });
  const secondSeparated = tracking.update({ timestamp: 298, ...pose(0.44, 0.55) });
  for (const result of [firstMerge, secondMerge, overlappingHistory, firstSeparated]) {
    assert.equal(result.reliability.orientation, 'uncertain');
    assert.equal(result.reliability.left, false);
    assert.equal(result.reliability.right, false);
  }
  assert.equal(secondSeparated.reliability.left, true);
  assert.equal(secondSeparated.reliability.right, true);
});

test('a stationary ankle can recover through an overlap with opposite MediaPipe labels', () => {
  const tracking = tracker();
  seed(tracking);
  tracking.update({ timestamp: 66, ...pose(0.440, 0.54) });
  tracking.update({ timestamp: 99, ...pose(0.441, 0.52) });
  const firstMerge = tracking.update({ timestamp: 132, ...pose(0.46, 0.462) });
  const secondMerge = tracking.update({ timestamp: 165, ...pose(0.46, 0.462) });
  const resumed = tracking.update({ timestamp: 198, ...pose(0.495, 0.442) });
  assert.equal(firstMerge.reliability.left, false);
  assert.equal(secondMerge.reliability.left, false);
  assert.equal(resumed.reliability.left, true);
  assert.equal(resumed.reliability.distalSwapped, true);
  assert.equal(resumed.landmarks[LM.LEFT_ANKLE].x, 0.442);
});

test('timestamps and reset cannot bridge disconnected trajectories', () => {
  const tracking = tracker();
  seed(tracking);
  assert.equal(tracking.update({ timestamp: 350, ...pose(0.44, 0.56) }).reliability.left, false);
  assert.equal(tracking.update({ timestamp: 380, ...pose(0.44, 0.56) }).reliability.left, true);
  assert.equal(tracking.update({ timestamp: 379, ...pose(0.44, 0.56) }).reliability.left, false);
  assert.equal(tracking.update({ timestamp: 410, ...pose(0.44, 0.56) }).reliability.left, false);
  assert.equal(tracking.update({ timestamp: 443, ...pose(0.44, 0.56) }).reliability.left, true);
  tracking.reset();
  assert.equal(tracking.update({ timestamp: 470, ...pose(0.44, 0.56) }).reliability.left, false);
});

test('absent and clipped joints are not marked reliable and image-only tuples remain usable', () => {
  const tracking = tracker();
  tracking.update({ timestamp: 0, landmarks: pose(0.44, 0.57).landmarks, worldLandmarks: null });
  const usable = tracking.update({ timestamp: 33, landmarks: pose(0.44, 0.56).landmarks, worldLandmarks: null });
  assert.equal(usable.reliability.left, true);
  assert.equal(usable.worldLandmarks, null);
  const sample = pose(0.44, 0.55);
  sample.landmarks[LM.LEFT_ANKLE] = { ...sample.landmarks[LM.LEFT_ANKLE], y: 1.06 };
  sample.landmarks[LM.RIGHT_SHOULDER] = null;
  const clipped = tracking.update({ timestamp: 66, ...sample });
  assert.equal(clipped.reliability.left, false);
  assert.equal(clipped.reliability.right, false);
  assert.equal(clipped.landmarks[LM.LEFT_ANKLE].y, 1.06);
});
