import test from 'node:test';
import assert from 'node:assert/strict';
import { averageMetric, createReportSummary } from '../src/report/summary.js';

const events = [
  { type: 'left_heel_strike', timestamp: 0 },
  { type: 'right_heel_strike', timestamp: 500 },
  { type: 'left_heel_strike', timestamp: 1000 }
];
const base = { patientId: 'TEST-A', sessionId: 'session-TEST-A', analysisPlane: 'frontal', gaitEvents: events };

test('averageMetric excludes missing values and preserves a measured zero', () => {
  const data = [{ x: null }, { x: 0 }, { x: 20 }, { x: NaN }];
  assert.equal(averageMetric(data, 'x'), 10);
  assert.equal(averageMetric(data, 'x', { excludeZero: true }), 20);
  assert.equal(averageMetric([{ x: null }, {}], 'x'), null);
});

test('report keeps session identity, frame coverage, and both gait-event counts', () => {
  const summary = createReportSummary({
    ...base,
    analysisData: [{ elapsedMs: 0, cadence: null, symmetry: null, trunk: 0 },
      { elapsedMs: 1000, cadence: 120, symmetry: 100, trunk: 5 }],
    captureMode: 'video', totalProcessedFrames: 4, calibratedSpeed: .9, sessionTimestamp: Date.UTC(2026, 0, 2),
    calibration: { distanceMeters: 1.8, startSec: 2, endSec: 4 },
    coverage: { expectedMs: 2000, observedMs: 1500, coverageRatio: .75, processedFrames: 4, usableFrames: 2, longestUncoveredMs: 500 },
    temporal: { cadenceSpm: 117, symmetryPct: 95, acceptedIntervals: 2 }
  });
  assert.equal(summary.sessionId, 'session-TEST-A');
  assert.equal(summary.patientId, 'TEST-A');
  assert.equal(summary.avgSpeed, .9);
  assert.equal(summary.speedPolicyLabel, 'measured-distance');
  assert.equal(summary.avgCadence, 117);
  assert.equal(summary.avgSymmetry, 95);
  assert.equal(summary.stepCount, 2);
  assert.equal(summary.measurementSchemaVersion, 3);
  assert.deepEqual(summary.speedCalibration, { distanceMeters: 1.8, startSec: 2, endSec: 4 });
  assert.equal(summary.coverage.longestUncoveredMs, 500);
  assert.equal(summary.avgTrunk, 2.5);
  assert.equal(summary.durationMs, 2000);
  assert.deepEqual(summary.gaitCounts, { left: 2, right: 1 });
  assert.deepEqual(summary.qualityMetrics.cadence, { availableFrames: 1, totalFrames: 4, availabilityRatio: .25 });
  assert.ok(summary.qualitySummary.includes('動画ファイル'));
  assert.doesNotMatch(summary.qualitySummary, /姿勢検出失敗/);
});

test('unsupported/missing sample fixtures do not produce an overall positive clinical judgement', () => {
  const summary = createReportSummary({
    ...base, gaitEvents: [], analysisData: [{ cadence: null, symmetry: null, speed: 1.1 }]
  });
  assert.equal(summary.avgSpeed, null);
  assert.equal(summary.avgSymmetry, null);
  assert.equal(summary.avgCadence, null);
  assert.equal(summary.metricAvailability.symmetry, false);
  assert.equal(summary.speedPolicyLabel, 'unavailable');
  assert.match(summary.comments.join(' '), /評価不可/);
  assert.doesNotMatch(summary.comments.join(' '), /全体的に良好|正常/);
});

test('sagittal reports leave same-frame differences, pelvic pitch and symmetry out', () => {
  const summary = createReportSummary({
    ...base, analysisPlane: '', currentPlane: 'sagittal',
    analysisData: [
      { leftKnee: 0, rightKnee: 10, leftHip: null, rightHip: 180, pelvis: 40, symmetry: 100 },
      { leftKnee: 30, rightKnee: null, leftHip: 90, rightHip: null, pelvis: 40, symmetry: 100 }
    ]
  });
  assert.equal(summary.reportPlane, 'sagittal');
  assert.equal(summary.avgLeftKnee, 15);
  assert.equal(summary.avgRightKnee, 10);
  assert.equal(Object.hasOwn(summary, 'kneeDiff'), false);
  assert.equal(Object.hasOwn(summary, 'hipDiff'), false);
  assert.equal(summary.avgSymmetry, null);
  assert.equal(summary.avgPelvis, null);
});

test('left and right knee extrema are summarized but no disease or stage is inferred', () => {
  const kneePeaks = { leftStrideCount: 2, rightStrideCount: 0, leftMaxFlexionMedian: 45 };
  const summary = createReportSummary({ ...base, analysisPlane: 'sagittal', analysisData: [{ leftKnee: 0 }], kneePeaks });
  assert.equal(summary.metricAvailability.leftKnee, true);
  assert.equal(summary.avgLeftKnee, 0);
  assert.equal(summary.kneePeaks, kneePeaks);
  assert.doesNotMatch(summary.comments.join(' '), /要注意|良好/);
});

test('missing timing quality never publishes per-frame cadence, symmetry or a step total', () => {
  const data = [{ elapsedMs: 0, cadence: 115, symmetry: 95 }];
  for (const temporal of [null, { cadenceSpm: null, symmetryPct: null, acceptedIntervals: 2, reason: 'insufficient-coverage' }]) {
    const summary = createReportSummary({ ...base, analysisData: data, temporal });
    assert.equal(summary.avgCadence, null);
    assert.equal(summary.avgSymmetry, null);
    assert.equal(summary.stepCount, null);
    assert.equal(summary.qualityMetrics.cadence.availableFrames, 0);
    assert.deepEqual(summary.gaitCounts, { left: 2, right: 1 });
  }
});

test('reports each ankle tracking exclusion without counting other missing values as tracking failures', () => {
  const summary = createReportSummary({
    ...base, analysisPlane: 'sagittal', captureMode: 'video',
    analysisData: [
      { leftAnkle: 110, rightAnkle: 108 },
      { leftAnkle: null, rightAnkle: 109, ankleAngleUnavailable: { left: 'foot-motion-conflict' } },
      { leftAnkle: null, rightAnkle: null }
    ]
  });
  assert.equal(summary.qualityMetrics.leftAnkle.availableFrames, 1);
  assert.equal(summary.qualityMetrics.leftAnkle.trackingExcludedFrames, 1);
  assert.equal(summary.qualityMetrics.rightAnkle.availableFrames, 2);
  assert.equal(summary.qualityMetrics.rightAnkle.trackingExcludedFrames, undefined);
  assert.equal(summary.avgLeftAnkle, 110);
});
