import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnalysisDataPoint, buildFrameMetrics, calculateCadenceFromEvents,
  calculateCalibratedSpeed, recomputeGaitMetrics
} from '../src/analysis/session.js';
import { createInitialEmaValues } from '../src/analysis/constants.js';

const contact = (side, timestamp) => ({ type: side + '_heel_strike', timestamp });
const left = t => contact('left', t);
const right = t => contact('right', t);
const cadence = (gaitEvents, mpTimestamp, rest = {}) => calculateCadenceFromEvents({ gaitEvents, mpTimestamp, ...rest });

test('cadence supports a pair of alternating contacts and ignores future contacts', () => {
  assert.equal(cadence([left(0), right(500)], 800), 120);
  assert.equal(cadence([left(0), right(500), left(1000), right(2200)], 1200), 120);
});

test('cadence supports slow gait but expires when subsequent contacts are absent', () => {
  assert.equal(cadence([left(0), right(3000)], 3500), 20);
  assert.equal(cadence([left(0), right(6000)], 6500), 10);
  assert.equal(cadence([left(0), right(500)], 3000), null);
  assert.equal(cadence([left(0), right(3000)], 10000), null);
});

test('cadence requires valid alternating contacts within the configured range', () => {
  assert.equal(cadence([], 1000), null);
  assert.equal(cadence([left(0), left(500)], 800), null);
  assert.equal(cadence([left(0), right(500), right(600)], 800), null);
  assert.equal(cadence([left(0), right(240)], 400), null);
  assert.equal(cadence([left(0), right(500)], 800, { minCadence: 121 }), null);
});

test('calibrated speed uses selected distance and elapsed time', () => {
  assert.equal(calculateCalibratedSpeed({ distanceMeters: 4, startSec: 1, endSec: 6 }), .8);
  for (const inputs of [
    { distanceMeters: -1, startSec: 0, endSec: 2 },
    { distanceMeters: 1, startSec: 2, endSec: 2 },
    { distanceMeters: Infinity, startSec: 1, endSec: 2 },
    { distanceMeters: 1, startSec: -1, endSec: 3 }
  ]) assert.equal(calculateCalibratedSpeed(inputs), null);
});

test('live measurements clear when there are no recent gait events and angles are missing', () => {
  const gaitEvents = [left(0), right(500), left(1000)];
  const first = buildFrameMetrics({ plane: 'frontal', timestamp: 1000, gaitEvents });
  assert.equal(first.emaValues.speed, null);
  assert.equal(first.emaValues.cadence, 120);
  assert.equal(first.symmetry, 100);
  const next = buildFrameMetrics({ plane: 'frontal', timestamp: 3600, gaitEvents, previous: first.emaValues });
  assert.equal(next.emaValues.cadence, null);
  assert.equal(next.emaValues.leftKnee, null);
  assert.equal(next.symmetry, null);
  const sagittal = buildFrameMetrics({ plane: 'sagittal', timestamp: 1000, gaitEvents });
  assert.equal(sagittal.emaValues.pelvis, null);
  assert.equal(sagittal.symmetry, null);
});

test('data points preserve true zeros and represent unsupported data as null', () => {
  const dataPoint = buildAnalysisDataPoint({
    elapsedMs: 100, analysisStartEpochMs: 2000, mpTimestamp: 100,
    emaValues: { ...createInitialEmaValues(), leftKnee: 0, speed: 1.3, rightHip: NaN, leftAnkle: 199 },
    kneeSymmetry: null
  });
  assert.equal(dataPoint.elapsedMs, 100);
  assert.equal(dataPoint.recordedAt, 2100);
  assert.equal(dataPoint.leftKnee, 0);
  assert.equal(dataPoint.speed, null);
  assert.equal(dataPoint.leftAnkle, null);
  assert.equal(dataPoint.rightHip, null);
  assert.equal(dataPoint.symmetry, null);
});

test('manual corrections are applied in chronological order without mutating frame geometry', () => {
  const frames = [0, 300, 700, 1000, 1300, 4000].map(ms => ({
    mpTimestamp: 10000 + ms, elapsedMs: ms, cadence: 200, symmetry: 99, trunk: 0
  }));
  const events = [left(11000), right(10300), left(10000)];
  const result = recomputeGaitMetrics(frames, events, 'frontal');
  assert.equal(result.analysisData[0].cadence, null);
  assert.equal(result.analysisData[1].cadence, 200);
  assert.equal(result.analysisData[2].symmetry, null);
  assert.ok(result.analysisData[3].symmetry < 50);
  assert.equal(result.analysisData[5].cadence, null);
  assert.equal(result.analysisData[0].trunk, 0);
  assert.equal(frames[0].cadence, 200);
  assert.equal(result.kneePeaks, null);
});
