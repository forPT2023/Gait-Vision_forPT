import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assessSessionComparison,
  fixFootContact,
  makeSessionContext,
  readCalibration,
  readVideoRange,
  sessionMetricRows
} from '../src/app/workflow.js';

test('selecting video boundaries supports an untrimmed default and rejects ranges outside the video', () => {
  assert.deepEqual(readVideoRange({ start: '', end: '', duration: 8.4158 }), {
    startSec: 0, endSec: 8.4158
  });
  assert.deepEqual(readVideoRange({ start: '2.15', end: '8.416', duration: 8.4158 }), {
    startSec: 2.15, endSec: 8.4158
  });
  assert.equal(readVideoRange({ start: '3', end: '9', duration: 8.4158 }), null);
  assert.equal(readVideoRange({ start: '4', end: '3', duration: 8.4158 }), null);
  assert.equal(readVideoRange({ start: '-1', end: '', duration: 8.4158 }), null);
});

test('measured-distance speed accepts three values within the reviewed range or three blanks', () => {
  const range = { startSec: 0.5, endSec: 8 };
  assert.deepEqual(readCalibration({ distance: '', start: '', end: '' }, range), {
    value: null, valid: true
  });
  assert.deepEqual(readCalibration({ distance: '4', start: '1.5', end: '5.5' }, range), {
    value: { distanceMeters: 4, startSec: 1.5, endSec: 5.5 }, valid: true
  });
  assert.equal(readCalibration({ distance: '4', start: '0.4', end: '5.5' }, range).valid, false);
  assert.equal(readCalibration({ distance: '4', start: '2', end: '8.1' }, range).valid, false);
  assert.equal(readCalibration({ distance: '4', start: '2', end: '' }, range).valid, false);
  assert.equal(readCalibration({ distance: '0', start: '2', end: '3' }, range).valid, false);
});

test('capture decisions for a session cannot drift when the setup is changed for the next one', () => {
  const conditions = { footwear: '靴', assistance: 'なし', camera: '固定' };
  const calibration = { distanceMeters: 4, startSec: 1, endSec: 6 };
  const session = makeSessionContext({
    sessionId: 'S-A', patientId: 'TEST-A', plane: 'frontal', captureMode: 'video',
    timestamp: 100, conditions, calibration, persist: true
  });
  conditions.footwear = '裸足';
  calibration.startSec = 5;
  assert.equal(session.conditions.footwear, '靴');
  assert.equal(session.calibration.startSec, 1);
  assert.throws(() => { session.patientId = 'TEST-B'; }, TypeError);
  assert.throws(() => { session.conditions.footwear = '裸足'; }, TypeError);
});

test('a correction uses the canonical heel event names, leaves the automatic events intact, and keeps chronological order', () => {
  const original = [
    { type: 'left_heel_strike', timestamp: 500 },
    { type: 'right_heel_strike', timestamp: 1200 }
  ];
  const opts = { minTime: 100, maxTime: 1800 };
  const replaced = fixFootContact(original, { ...opts, action: 'right', timestamp: 520 });
  assert.deepEqual(replaced, [
    { type: 'right_heel_strike', timestamp: 520, manual: true },
    { type: 'right_heel_strike', timestamp: 1200 }
  ]);
  const inserted = fixFootContact(original, { ...opts, action: 'left', timestamp: 820 });
  assert.deepEqual(inserted.map(event => event.timestamp), [500, 820, 1200]);
  assert.deepEqual(fixFootContact(inserted, { ...opts, action: 'remove', timestamp: 800 }), original);
  assert.equal(fixFootContact(original, { ...opts, action: 'remove', timestamp: 810 }), null);
  assert.equal(fixFootContact(original, { ...opts, action: 'right', timestamp: 2000 }), null);
  assert.equal(original[0].type, 'left_heel_strike');
});

function exampleRecord(overrides = {}) {
  return {
    patientId: 'TEST-A', plane: 'sagittal', captureMode: 'video', appVersion: '3.10.73',
    conditions: { footwear: '靴', assistance: 'なし', camera: '固定' },
    summary: { avgCadence: 95, avgLeftKnee: 0, avgRightKnee: null, avgTrunk: 6 },
    ...overrides
  };
}

test('history shows a real zero, omits wrong-plane metrics and labels unavailable samples', () => {
  const rows = sessionMetricRows(exampleRecord());
  assert.equal(rows.find(row => row.key === 'avgLeftKnee').value, 0);
  assert.equal(rows.find(row => row.key === 'avgRightKnee').value, null);
  assert.equal(rows.some(row => row.key === 'avgTrunk'), false);
  const unavailable = sessionMetricRows(exampleRecord({ summary: {
    avgCadence: 0, metricAvailability: { cadence: false }
  } }));
  assert.equal(unavailable.find(row => row.key === 'avgCadence').value, null);
});

test('corrections cannot replace a candidate belonging to another observed segment', () => {
  const candidate = { type: 'right_heel_strike', timestamp: 500 };
  const options = { timestamp: 620, minTime: 100, maxTime: 1800, isEligible: () => false };
  assert.equal(fixFootContact([candidate], { ...options, action: 'remove' }), null);
  assert.deepEqual(fixFootContact([candidate], { ...options, action: 'left' }), [
    candidate, { type: 'left_heel_strike', timestamp: 620, manual: true }
  ]);
});

test('visual contact replacement stays within the marked walking bout', () => {
  const options = { minTime: 0, maxTime: 3000 };
  const event = (type, timestamp) => ({ type, timestamp, manual: true });
  const stop = event('visual_break', 1850);
  const left = event('left_heel_strike', 1930);
  const original = [event('right_heel_strike', 1600), stop, left];
  const edited = fixFootContact(original, { ...options, action: 'right', timestamp: 1770 });
  assert.deepEqual(edited, [event('right_heel_strike', 1770), stop, left]);
  assert.deepEqual(fixFootContact(edited, { ...options, action: 'remove', timestamp: 1850 }), [edited[0], left]);
  assert.equal(fixFootContact(edited, { ...options, action: 'break', timestamp: 1850 }), null);
});

test('updated histories compare directional times and near-side knee ROM, and require matching speed distance', () => {
  const summary = {
    measurementSchemaVersion: 2, avgSpeed: 1, avgLeftKnee: 10,
    speedCalibration: { distanceMeters: 6 },
    temporal: { leftToRight: { meanMs: 650 }, rightToLeft: { meanMs: 850 } },
    kneePeaks: { cameraNearSide: 'left', leftRomMedian: 45, rightRomMedian: 55 }
  };
  const current = exampleRecord({ summary });
  const previous = exampleRecord({ summary: { ...summary, speedCalibration: { distanceMeters: 4 } } });
  const rows = sessionMetricRows(current);
  assert.equal(rows.find(row => row.key === 'leftKneeRom').value, 45);
  assert.equal(rows.find(row => row.key === 'leftToRight').value, .65);
  assert.equal(rows.some(row => row.key === 'avgLeftKnee' || row.key === 'rightKneeRom'), false);
  assert.equal(assessSessionComparison(current, previous).rows.some(row => row.unit === 'm/s'), false);
});

test('history compares only common measurements from matching capture conditions and the same subject and analysis version', () => {
  const previous = exampleRecord();
  const current = exampleRecord({ summary: { avgCadence: 100, avgLeftKnee: 5, avgRightKnee: 6 } });
  const sameConditions = assessSessionComparison(current, previous);
  assert.equal(sameConditions.reason, null);
  assert.deepEqual(sameConditions.rows.map(row => row.delta), [5, 5]);
  assert.deepEqual(assessSessionComparison(current, exampleRecord({ patientId: 'TEST-B' })), {
    rows: [], reason: 'different-patient'
  });
  assert.equal(assessSessionComparison(current, exampleRecord({ appVersion: '3.10.72' })).reason, 'different-version');
  assert.equal(assessSessionComparison(current, exampleRecord({ summary: null })).reason, 'unavailable-summary');
  assert.equal(assessSessionComparison(current, exampleRecord({ conditions: {} })).reason, 'unknown-conditions');
  assert.equal(assessSessionComparison(current, exampleRecord({ captureMode: 'camera' })).reason, 'different-conditions');
  assert.equal(assessSessionComparison(current, exampleRecord({ summary: { avgCadence: null } })).reason, 'no-common-metrics');
});

test('history can compare v3.10.84 with matching v3.10.83 measurements', () => {
  const current = exampleRecord({ appVersion: 'Gait VISION forPT v3.10.84' });
  const previous = exampleRecord({ appVersion: 'Gait VISION forPT v3.10.83' });
  assert.equal(assessSessionComparison(current, previous).reason, null);
  assert.equal(assessSessionComparison(previous, current).reason, null);
  const latest = { ...current, appVersion: 'Gait VISION forPT v3.10.85' };
  assert.equal(assessSessionComparison(latest, previous).reason, null);
  assert.equal(assessSessionComparison(latest, current).reason, null);
  assert.equal(assessSessionComparison(latest, { ...previous, appVersion: 'Gait VISION forPT v3.10.82' }).reason,
    'different-version');
});

test('history reads v2 and v3 measurements but refuses comparison across schemas', () => {
  const summary = {
    measurementSchemaVersion: 2, avgCadence: 100,
    temporal: { leftToRight: { count: 3, meanMs: 630 }, rightToLeft: { count: 2, meanMs: 570 } }
  };
  const earlier = exampleRecord({ summary });
  const current = exampleRecord({ summary: { ...summary, measurementSchemaVersion: 3 } });
  for (const record of [earlier, current]) {
    const left = sessionMetricRows(record).find(row => row.key === 'leftToRight');
    assert.equal(left.value, .63);
    assert.equal(left.sampleCount, 3);
  }
  assert.equal(assessSessionComparison(current, earlier).reason, 'different-version');
  assert.equal(assessSessionComparison(current, current).reason, null);
});
