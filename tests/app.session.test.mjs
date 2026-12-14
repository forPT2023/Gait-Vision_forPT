import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSessionRecord } from '../src/app/session.js';

test('buildSessionRecord includes capture and quality metadata for persistence', () => {
  const record = buildSessionRecord({
    patientId: 'PT-0001',
    analysisPlane: 'frontal',
    captureMode: 'video',
    analysisData: [{ elapsedMs: 0 }, { elapsedMs: 1000 }],
    gaitEvents: [{ type: 'heel-strike', timestamp: 1000 }],
    stepCount: 6,
    analysisFrameCount: 5,
    sessionTimestamp: Date.UTC(2026, 0, 2),
    appVersion: 'test-version'
  });

  // v3.10.62: 衝突防止カウンター付きフォーマット 'session-{id}-{ts}-{n}'
  assert.match(record.sessionId, /^session-PT-0001-1767312000000-\d+$/);
  assert.equal(record.captureMode, 'video');
  assert.equal(record.appVersion, 'test-version');
  assert.equal(record.totalProcessedFrames, 5);
  assert.equal(record.validFrames, 2);
  assert.equal(record.validFrameRatio, 0.4);
  assert.equal(record.missingLandmarkRatio, 0.6);
  assert.equal(record.eventDetectionAvailable, true);
  assert.equal(record.stepCount, 6);
});

test('session snapshots retain comparable measurements and do not retain pose coordinates', () => {
  const conditions = { footwear: '靴' };
  const summary = { avgCadence: 115, metricAvailability: { cadence: true } };
  const data = [{
    elapsedMs: 40, cadence: 115, rawTrunk: 4, rawPelvis: 0, angles: { leftKnee: 5 }, landmarks: [{}], worldLandmarks: [{}]
  }];
  const record = buildSessionRecord({
    patientId: 'TEST', sessionId: 'session-TEST', analysisPlane: 'frontal',
    analysisData: data, gaitEvents: [], conditions, summary, completion: 'partial'
  });

  data[0].cadence = 200;
  data[0].rawTrunk = 10;
  data[0].angles.leftKnee = 20;
  conditions.footwear = '裸足';
  summary.metricAvailability.cadence = false;
  assert.deepEqual(record.data, [{
    elapsedMs: 40, cadence: 115, rawTrunk: 4, rawPelvis: 0, angles: { leftKnee: 5 }
  }]);
  assert.deepEqual(record.conditions, { footwear: '靴' });
  assert.equal(record.summary.metricAvailability.cadence, true);
  assert.equal(record.completion, 'partial');
});
