import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../src/analysis/constants.js';
import {
  calcAngle3D, calcImagePlaneAngles, calcJointAngles, calcLandmarkQuality, calcTrunkAngle, calcPelvicTilt,
  calcStepSymmetry, calcSymmetryIndex, detectGaitEvent, ema, KneePeakTracker
} from '../src/analysis/metrics.js';

const point = (x, y, z = 0, visibility = 1) => ({ x, y, z, visibility });
const pose = () => Array.from({ length: 33 }, () => point(0, 0));
const left = timestamp => ({ type: 'left_heel_strike', timestamp });
const right = timestamp => ({ type: 'right_heel_strike', timestamp });

test('calcAngle3D handles a right angle, rejects degenerate data', () => {
  assert.equal(calcAngle3D(point(1, 0), point(0, 0), point(0, 1)), 90);
  assert.equal(calcAngle3D(point(0, 0), point(0, 0), point(1, 1)), null);
  assert.equal(calcAngle3D(point(Infinity, 0), point(0, 0), point(0, 1)), null);
});

test('calcJointAngles reports straight as zero flexion, inverts inner angle for knees only', () => {
  assert.equal(calcJointAngles([]), null);
  const world = pose();
  world[LM.LEFT_SHOULDER] = point(-.2, -.5);
  world[LM.LEFT_HIP] = point(-.2, 0);
  world[LM.LEFT_KNEE] = point(-.2, .4);
  world[LM.LEFT_ANKLE] = point(-.2, .8);
  world[LM.LEFT_FOOT_INDEX] = point(.05, .8);
  world[LM.RIGHT_HIP] = point(.2, 0);
  world[LM.RIGHT_KNEE] = point(.2, .4);
  world[LM.RIGHT_ANKLE] = point(-.2, .4);
  const angles = calcJointAngles(world);
  assert.equal(angles.leftKnee, 0);
  assert.equal(angles.rightKnee, 90);
  assert.equal(angles.leftHip, 180);
  assert.equal(angles.leftAnkle, 90);
});

test('sagittal optical refinement affects only the visible shank–foot angle', () => {
  const image = pose();
  image[LM.LEFT_SHOULDER] = point(.3, .2);
  image[LM.LEFT_HIP] = point(.3, .4);
  image[LM.LEFT_KNEE] = point(.3, .6);
  image[LM.LEFT_ANKLE] = point(.3, .8);
  image[LM.LEFT_FOOT_INDEX] = point(.4, .8);
  const options = { width: 500, height: 1000, plane: 'sagittal' };
  const normal = calcImagePlaneAngles(image, options);
  const withRefinement = calcImagePlaneAngles(image, {
    ...options, ankleOverrides: { left: { x: 145, y: 780 } }
  });
  assert.equal(normal.angles.leftAnkle, 90);
  assert.notEqual(withRefinement.angles.leftAnkle, normal.angles.leftAnkle);
  assert.deepEqual(withRefinement, {
    ...normal, angles: { ...normal.angles, leftAnkle: withRefinement.angles.leftAnkle }
  });
  assert.deepEqual(calcImagePlaneAngles(image, {
    ...options, ankleOverrides: { left: { x: 550, y: 780 } }
  }), normal);
  const paired = { left: { x: 145, y: 780, toe: { x: 195, y: 805 } } };
  const withPair = calcImagePlaneAngles(image, { ...options, ankleOverrides: paired });
  assert.equal(withPair.angles.leftAnkle, calcAngle3D(point(150, 600), point(145, 780), point(195, 805)));
  assert.deepEqual(withPair, { ...normal, angles: { ...normal.angles, leftAnkle: withPair.angles.leftAnkle } });
  const unavailable = calcImagePlaneAngles(image, {
    ...options, ankleAngleUnavailable: { left: 'foot-motion-conflict' },
  });
  assert.deepEqual(unavailable, { ...normal, angles: { ...normal.angles, leftAnkle: null } });

  image[LM.LEFT_ANKLE].visibility = 0.2;
  assert.equal(calcImagePlaneAngles(image, {
    ...options, ankleOverrides: { left: { x: 145, y: 780 } }
  }).angles.leftAnkle, null);
});

test('occlusion suppresses the dependent metric without erasing an observed joint', () => {
  const world = pose();
  const image = pose();
  for (const [hip, knee, ankle, x] of [
    [LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE, -.2],
    [LM.RIGHT_HIP, LM.RIGHT_KNEE, LM.RIGHT_ANKLE, .2]
  ]) {
    world[hip] = point(x, 0);
    world[knee] = point(x, .4);
    world[ankle] = point(x, .8);
  }
  image[LM.LEFT_ANKLE].visibility = .01;
  assert.equal(calcJointAngles(world, image).leftKnee, null);
  assert.equal(calcJointAngles(world, image).rightKnee, 0);
  image[LM.RIGHT_KNEE].presence = .1;
  assert.equal(calcJointAngles(world, image).rightKnee, null);
  assert.ok(calcLandmarkQuality(image, 'sagittal') > .7);
  assert.equal(calcLandmarkQuality([], 'sagittal'), 0);
});

test('trunk angle uses the horizontal camera axis for either plane', () => {
  const world = pose();
  world[LM.LEFT_SHOULDER] = point(.3, -.5);
  world[LM.RIGHT_SHOULDER] = point(.7, -.5);
  world[LM.LEFT_HIP] = point(-.2, 0);
  world[LM.RIGHT_HIP] = point(.2, 0);
  assert.equal(calcTrunkAngle(world, 'frontal'), 45);
  assert.equal(calcTrunkAngle(world, 'sagittal'), 45);
  world[LM.LEFT_SHOULDER].visibility = .4;
  assert.equal(calcTrunkAngle(world, 'frontal'), null);
});

test('frontal pelvic obliquity is independent of x ordering; sagittal pitch is unmeasured', () => {
  const world = pose();
  world[LM.LEFT_HIP] = point(.2, .1);
  world[LM.RIGHT_HIP] = point(-.2, 0, .2);
  const value = calcPelvicTilt(world, 'frontal');
  assert.ok(value > 14 && value < 15);
  assert.equal(calcPelvicTilt(world, 'sagittal'), null);
  world[LM.LEFT_HIP].y = 0;
  assert.equal(calcPelvicTilt(world, 'frontal'), 0);
});

test('step symmetry requires both directions and exposes alternating unequal steps', () => {
  assert.equal(calcStepSymmetry([left(0), right(300)]), null);
  assert.equal(calcStepSymmetry([left(0), left(500), left(1000), left(1500)]), null);
  assert.equal(calcStepSymmetry([{ timestamp: 0 }, { timestamp: 500 }, { timestamp: 1000 }]), null);
  assert.equal(calcStepSymmetry([left(0), right(500), left(1000), right(1500)]), 100);
  assert.ok(Math.abs(calcStepSymmetry([left(0), right(300), left(1000), right(1300)]) - 300 / 7) < 1e-8);
  assert.equal(calcStepSymmetry([left(0), right(250), right(500), left(550)]), null);
});

test('symmetry does not turn an unavailable or zero interval into a perfect score', () => {
  assert.equal(calcSymmetryIndex(1, 2), 50);
  assert.equal(calcSymmetryIndex(0, 3), null);
  assert.equal(calcSymmetryIndex(null, 4), null);
});

function detectSequence({ height = .65, capture = 'world', obscured = false, right = false } = {}) {
  const heel = right ? LM.RIGHT_HEEL : LM.LEFT_HEEL;
  let previous = null;
  let state = {};
  const events = [];
  const positions = [height, height - .15, height - .12, height - .03, height, height, height, height];
  for (const [index, y] of positions.entries()) {
    const landmarks = pose();
    const worldLandmarks = pose();
    const timestamp = index * 120;
    landmarks[heel] = point(0, y, 0, obscured ? .1 : 1);
    worldLandmarks[heel] = point(0, y);
    const result = detectGaitEvent({
      landmarks, prevLandmarks: previous, worldLandmarks: capture === 'world' ? worldLandmarks : null,
      timestamp, deltaT: 120, ...state
    });
    if (result.event) events.push(result.event);
    state = Object.fromEntries(Object.entries(result).filter(([key]) => key.startsWith('next'))
      .map(([key, value]) => [key[4].toLowerCase() + key.slice(5), value]));
    previous = landmarks;
  }
  return events;
}

test('world heel event detection is independent of absolute hip-relative heel height', () => {
  const short = detectSequence({ height: .62 });
  assert.equal(short.length, 1);
  assert.equal(short[0].type, 'left_heel_strike');
  assert.deepEqual(detectSequence({ height: .79 }), short);
  assert.equal(detectSequence({ right: true })[0].type, 'right_heel_strike');
});

test('heel confidence suppresses a candidate, including the 2D fallback', () => {
  assert.equal(detectSequence({ obscured: true }).length, 0);
  assert.equal(detectSequence({ capture: 'image' }).length, 1);
  assert.equal(detectSequence({ capture: 'image', obscured: true }).length, 0);
});

test('heel candidate cannot bridge tracking gap or violate same-side timing guard', () => {
  const landmarks = pose();
  const worldLandmarks = pose();
  worldLandmarks[LM.LEFT_HEEL] = point(0, .72);
  const options = { landmarks, worldLandmarks, timestamp: 1000, leftHeelState: 'up',
    emaLeftHeelY: .72, leftSwingPeak: .60, leftHadDownPhase: true, leftEventCount: 1 };
  assert.equal(detectGaitEvent({ ...options, lastLeftHeelStrikeTime: 900 }).event, null);
  assert.equal(detectGaitEvent({ ...options, lastLeftHeelStrikeTime: 300, deltaT: 1500 }).event, null);
  assert.equal(detectGaitEvent({ ...options, lastLeftHeelStrikeTime: 300 }).event.type, 'left_heel_strike');
});

test('no coincident left and right candidates are counted as a left walking step', () => {
  const worldLandmarks = pose();
  worldLandmarks[LM.LEFT_HEEL] = point(0, .72);
  worldLandmarks[LM.RIGHT_HEEL] = point(0, .72);
  const result = detectGaitEvent({
    landmarks: pose(), worldLandmarks, timestamp: 1000,
    leftHeelState: 'up', rightHeelState: 'up', emaLeftHeelY: .72, emaRightHeelY: .72,
    leftSwingPeak: .6, rightSwingPeak: .6, leftHadDownPhase: true, rightHadDownPhase: true
  });
  assert.equal(result.stepIncrement, 0);
});

test('knee peaks ignore initial partial strides, preserve 0° and require several samples', () => {
  const tracker = new KneePeakTracker();
  tracker.update(90, null, null);
  tracker.update(0, null, left(1000));
  assert.equal(tracker.getSummary().leftStrideCount, 0);
  tracker.update(55, null, null);
  tracker.update(35, null, null);
  tracker.update(2, null, left(2000));
  assert.equal(tracker.getSummary().leftStrideCount, 1);
  assert.equal(tracker.getSummary().leftMaxFlexionMedian, 55);
  assert.equal(tracker.getSummary().leftMinFlexionMedian, 0);
  tracker.update(0, null, left(3000));
  assert.equal(tracker.getSummary().leftStrideCount, 1);
  assert.equal(tracker.getSummary().rightMaxFlexionMedian, null);
});

test('ema returns a weighted moving average', () => assert.equal(ema(10, 20, .2), 12));
