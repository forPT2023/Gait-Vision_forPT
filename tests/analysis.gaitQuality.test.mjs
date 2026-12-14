import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTemporalMetrics, deriveGaitQuality, segmentIncludesTimestamp } from '../src/analysis/gaitQuality.js';
import { measureGait } from '../src/analysis/result.js';

const L = timestamp => ({ timestamp, type: 'left_heel_strike' });
const R = timestamp => ({ timestamp, type: 'right_heel_strike' });
const sampled = (start, end, dt = 50) => Array.from({ length: Math.floor((end - start) / dt) + 1 },
  (_, index) => ({ timestamp: start + dt * index, usable: true }));
const endpoints = quality => quality.intervals.map(({ fromMs, toMs }) => [fromMs, toMs]);

test('coverage is based on media time instead of the share of attempted frames that returned poses', () => {
  const quality = deriveGaitQuality({
    samples: [1000, 2500, 4000, 6000].map(timestamp => ({ timestamp, usable: true })),
    startMs: 1000, endMs: 6000, nominalFps: 30
  });
  assert.deepEqual(quality.coverage, {
    expectedMs: 5000, observedMs: 0, coverageRatio: 0, processedFrames: 4, usableFrames: 4,
    expectedFrames: 150, effectiveFps: 0.8, maxGapMs: 2000, longestUncoveredMs: 2000,
    reason: 'insufficient-coverage'
  });
  assert.equal(quality.temporal.cadenceSpm, null);
});

test('coverage clips outside frames, counts unique attempts, and detects excluded start/end spans', () => {
  const quality = deriveGaitQuality({
    samples: [...sampled(400, 600), { timestamp: 450, usable: true },
      ...sampled(750, 950), { timestamp: 30, usable: true }, { timestamp: 1300, usable: true }],
    startMs: 300, endMs: 1250
  });
  assert.equal(quality.coverage.processedFrames, 10);
  // All adjacent admitted gaps within the middle are observed; start/end remain uncovered.
  assert.equal(quality.coverage.observedMs, 550);
  assert.equal(quality.coverage.effectiveFps, 10 / .95);
  assert.equal(quality.coverage.longestUncoveredMs, 300);
  assert.equal(quality.coverage.reason, null);
});

test('coverage preserves zero known values and null when duration is unknown', () => {
  const known = deriveGaitQuality({ startMs: 100, endMs: 1100 });
  assert.equal(known.coverage.processedFrames, 0);
  assert.equal(known.coverage.observedMs, 0);
  assert.equal(known.coverage.coverageRatio, 0);
  assert.equal(known.coverage.effectiveFps, 0);
  assert.equal(known.coverage.reason, 'no-frames');
  const unknown = deriveGaitQuality({ samples: sampled(100, 1000) });
  assert.equal(unknown.coverage.expectedMs, null);
  assert.equal(unknown.coverage.coverageRatio, null);
  assert.equal(unknown.coverage.effectiveFps, null);
  assert.equal(unknown.coverage.reason, 'unknown-duration');
});

test('visible knee frames may continue while contact visibility breaks step pairing', () => {
  const samples = sampled(1000, 3500).map(sample => ({ ...sample, contactUsable: sample.timestamp !== 1900 }));
  const quality = deriveGaitQuality({
    samples, events: [L(1100), R(1500), L(2000), R(2300), L(2700)],
    startMs: 1000, endMs: 3500
  });
  assert.equal(quality.coverage.coverageRatio, 1);
  assert.equal(quality.contactCoverage.coverageRatio, .96);
  assert.equal(quality.contactCoverage.longestUncoveredMs, 100);
  assert.deepEqual(quality.contactGaps, [{ startMs: 1850, endMs: 1950 }]);
  assert.deepEqual(endpoints(quality), [[1100, 1500], [2000, 2300], [2300, 2700]]);
  assert.equal(segmentIncludesTimestamp(quality.segments, 1850), true);
  assert.equal(segmentIncludesTimestamp(quality.segments, 1900), false);
  assert.equal(segmentIncludesTimestamp(quality.segments, 1950), true);
});

test('explicit visual timing uses only marked contacts and respects a break in the visible walk', () => {
  const samples = sampled(0, 3000).map(sample => ({ ...sample, usable: false, contactUsable: false }));
  const events = [R(20), R(1000), ...[L(200), R(700), L(1200), R(1700), L(2250), R(2750)]
    .map(event => ({ ...event, manual: true }))];
  const options = { samples, startMs: 0, endMs: 3000 };
  const tracked = deriveGaitQuality({ ...options, events });
  assert.equal(tracked.temporal.cadenceSpm, null);
  const visual = deriveGaitQuality({ ...options, events, visualTiming: true });
  assert.equal(visual.temporal.basis, 'visual');
  assert.equal(visual.temporal.acceptedIntervals, 5);
  assert.equal(visual.temporal.cadenceSpm, 60000 * 5 / 2550);
  assert.equal(visual.contactCoverage.coverageRatio, 0);
  assert.deepEqual(visual.segments, []);

  const separated = deriveGaitQuality({ ...options, visualTiming: true,
    events: [...events, { type: 'visual_break', timestamp: 1200, manual: true }] });
  assert.deepEqual(endpoints(separated), [[200, 700], [1200, 1700], [1700, 2250], [2250, 2750]]);
  assert.equal(separated.temporal.symmetryPct, null);
});

test('wide unsampled gap remains separate even if all attempted frames were valid', () => {
  const quality = deriveGaitQuality({
    samples: [...sampled(0, 620), ...sampled(1800, 2800)], events: [L(100), R(500), L(1900), R(2300), L(2700)],
    startMs: 0, endMs: 2800
  });
  assert.deepEqual(endpoints(quality), [[100, 500], [1900, 2300], [2300, 2700]]);
  assert.equal(quality.coverage.maxGapMs, 1200);
  assert.equal(quality.coverage.longestUncoveredMs, 1200);
  assert.equal(segmentIncludesTimestamp(quality.segments, 1400), false);
});

test('five-and-a-half-second outlier does not pair two otherwise equal walking bouts', () => {
  // Even if pose remains visible while stopped, neighboring timing supplies interruption evidence.
  const quality = deriveGaitQuality({
    samples: sampled(0, 6500), events: [L(0), R(500), L(6000), R(6500)],
    startMs: 0, endMs: 6500
  });
  assert.deepEqual(endpoints(quality), [[0, 500], [6000, 6500]]);
  assert.equal(quality.temporal.cadenceSpm, 120);
  assert.equal(quality.temporal.symmetryPct, null);
  assert.equal(quality.temporal.symmetryReason, 'insufficient-directions');
  assert.deepEqual(quality.temporal.leftToRight, { count: 2, meanMs: 500 });
  assert.deepEqual(quality.temporal.rightToLeft, { count: 0, meanMs: null });
});

test('slow but observed continuous gait is retained, even above the former absolute interval cap', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 32900), events: [L(100), R(8300), L(16500), R(24700), L(32900)],
    startMs: 0, endMs: 32900
  });
  assert.equal(quality.temporal.acceptedIntervals, 4);
  assert.equal(quality.temporal.cadenceSpm, 60000 / 8200);
  assert.equal(quality.temporal.symmetryPct, 100);
});

test('weighted cadence uses total accepted seconds; stable directional asymmetry is not trimmed', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 6000), events: [L(0), R(300), L(2600), R(2900), L(5200), R(5500)],
    startMs: 0, endMs: 6000
  });
  assert.equal(quality.temporal.acceptedIntervals, 5);
  assert.equal(quality.temporal.cadenceSpm, 60000 * 5 / 5500);
  assert.equal(quality.temporal.symmetryPct, 100 * 300 / 2300);
  assert.deepEqual(quality.temporal.leftToRight, { count: 3, meanMs: 300 });
  assert.deepEqual(quality.temporal.rightToLeft, { count: 2, meanMs: 2300 });
  assert.deepEqual(quality.temporal.symmetryLeftToRight, { count: 2, meanMs: 300 });
  assert.deepEqual(quality.temporal.symmetryRightToLeft, { count: 2, meanMs: 2300 });
});

test('same-side repeats and opposite-side ties break chain; exact same-side copies are harmless', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 3000),
    events: [L(0), L(0), R(500), R(550), L(1000), R(1500), L(1900), R(1900), L(2400), R(2900)],
    startMs: 0, endMs: 3000
  });
  assert.deepEqual(endpoints(quality), [[0, 500], [1000, 1500], [2400, 2900]]);
  assert.equal(quality.temporal.symmetryPct, null);
});

test('opposite directions from separate bouts do not provide symmetry evidence', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 3000).map(sample => ({ ...sample, contactUsable: sample.timestamp !== 1500 })),
    events: [L(0), R(500), R(2000), L(2500)], startMs: 0, endMs: 3000
  });
  assert.equal(quality.temporal.cadenceSpm, 120);
  assert.deepEqual(quality.temporal.leftToRight, { count: 1, meanMs: 500 });
  assert.deepEqual(quality.temporal.rightToLeft, { count: 1, meanMs: 500 });
  assert.equal(quality.temporal.symmetryPct, null);
  assert.equal(quality.temporal.symmetryReason, 'insufficient-directions');
});

test('directional means can be inspected when a timing estimate is unavailable', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 1100), events: [L(100), R(600)], startMs: 0, endMs: 1100
  });
  assert.equal(quality.temporal.acceptedIntervals, 1);
  assert.equal(quality.temporal.reason, 'insufficient-intervals');
  assert.deepEqual(quality.temporal.leftToRight, { count: 1, meanMs: 500 });
  assert.deepEqual(quality.temporal.rightToLeft, { count: 0, meanMs: null });
  assert.deepEqual(applyTemporalMetrics([{ mpTimestamp: 400 }], quality),
    [{ mpTimestamp: 400, cadence: null, symmetry: null }]);
});

test('manual and automatic contacts use the same temporal derivation and frame gaps stay missing', () => {
  const samples = sampled(0, 2500);
  const events = [L(100), { ...R(600), manual: true }, L(1300)];
  const options = { samples, startMs: 0, endMs: 2500 };
  const quality = deriveGaitQuality({ ...options, events });
  const automatic = deriveGaitQuality({ ...options, events: [L(100), R(600), L(1300)] });
  assert.deepEqual(quality, automatic);
  const frame = { landmarks: [{ x: 0 }], cadence: 66, angles: { leftKnee: 0 } };
  const frames = [75, 100, 300, 600, 1000, 1300, 1550].map(mpTimestamp => ({ ...frame, mpTimestamp }));
  const updated = applyTemporalMetrics(frames, quality);
  assert.deepEqual(updated.map(({ cadence }) => cadence), [null, 120, 120, 60000 / 700, 60000 / 700, 60000 / 700, null]);
  assert.equal(quality.temporal.symmetryReason, 'insufficient-directions');
  assert.ok(updated.every(({ symmetry }) => symmetry === null));
  assert.equal(updated[0].angles, frame.angles);
  assert.equal(updated[0].landmarks, frame.landmarks);
  assert.equal(frames[0].cadence, 66);
});

test('two short bouts may supply direction means without a sufficiently long continuous sequence', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 3400).map(sample => ({ ...sample, contactUsable: sample.timestamp !== 1500 })),
    events: [L(0), R(500), L(1000), R(2000), L(2550), R(3000)], startMs: 0, endMs: 3400
  });
  assert.deepEqual(quality.temporal.leftToRight, { count: 2, meanMs: 475 });
  assert.deepEqual(quality.temporal.rightToLeft, { count: 2, meanMs: 525 });
  assert.equal(quality.temporal.cadenceSpm, 120);
  assert.equal(quality.temporal.symmetryPct, null);
  assert.equal(quality.temporal.symmetryReason, 'insufficient-continuous-directions');
});

test('frontal symmetry only uses balanced intervals in qualifying bouts, including in the frame series', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 5300).map(sample => ({ ...sample, contactUsable: sample.timestamp !== 3000 })),
    events: [L(0), R(500), L(1100), R(1600), L(2200), R(2900), L(3300), R(4150), L(4750)],
    startMs: 0, endMs: 5300
  });
  assert.deepEqual(quality.temporal.leftToRight, { count: 4, meanMs: 637.5 });
  assert.deepEqual(quality.temporal.rightToLeft, { count: 3, meanMs: 600 });
  assert.deepEqual(quality.temporal.symmetryLeftToRight, { count: 2, meanMs: 500 });
  assert.deepEqual(quality.temporal.symmetryRightToLeft, { count: 2, meanMs: 600 });
  assert.equal(quality.temporal.symmetryPct, 100 * 500 / 600);
  const frames = [600, 1900, 2500, 4450].map(mpTimestamp => ({ mpTimestamp }));
  assert.deepEqual(applyTemporalMetrics(frames, quality).map(({ symmetry }) => symmetry),
    [100 * 500 / 600, 100 * 500 / 600, null, null]);
  assert.ok(applyTemporalMetrics(frames, quality, { plane: 'sagittal' }).every(({ symmetry }) => symmetry === null));
});

test('a manually entered contact outside an observed segment cannot connect real events', () => {
  const quality = deriveGaitQuality({
    samples: sampled(0, 2200).map(sample => ({ ...sample, contactUsable: sample.timestamp !== 950 })),
    events: [L(0), R(500), { ...L(950), manual: true }, R(1550), L(2050)],
    startMs: 0, endMs: 2200
  });
  assert.deepEqual(endpoints(quality), [[0, 500], [1550, 2050]]);
});

test('rapid or contradictory contact clusters do not yield cadence or knee extrema', () => {
  const samples = sampled(0, 5300);
  const frames = samples.map(({ timestamp }, index) => ({
    mpTimestamp: timestamp, angles: { leftKnee: index % 25, rightKnee: index % 28 }
  }));
  const params = { samples, frames, startMs: 0, endMs: 5300, plane: 'sagittal', camera: '左側' };
  const result = measureGait({
    ...params,
    events: [L(600), R(733), L(1033), R(1266), L(1533), R(1700), L(2000),
      R(2266), L(2500), L(2966), R(3100), R(3566), L(3633), R(4100), L(4233), L(4900), R(5033)]
  });
  assert.equal(result.temporal.cadenceReason, 'inconsistent-contacts');
  assert.equal(result.frames.some(frame => Number.isFinite(frame.cadence)), false);
  assert.equal(result.kneePeaks.leftRomMedian, null);

  const reviewed = measureGait({
    ...params,
    events: Array.from({ length: 11 }, (_, index) => ({
      ...(index % 2 === 0 ? L : R)(250 + index * 480), manual: true
    }))
  });
  assert.equal(reviewed.temporal.cadenceSpm, 125);
  assert.deepEqual(reviewed.temporal.leftToRight, { count: 5, meanMs: 480 });
  assert.deepEqual(reviewed.temporal.rightToLeft, { count: 5, meanMs: 480 });
  assert.equal(reviewed.kneePeaks.cameraNearSide, 'left');
  assert.ok(reviewed.kneePeaks.leftStrideCount >= 2);
  assert.ok(Number.isFinite(reviewed.kneePeaks.leftRomMedian));
});
