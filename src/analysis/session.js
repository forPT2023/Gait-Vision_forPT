import { createInitialEmaValues } from './constants.js';
import { calcImagePlaneAngles, calcJointAngles, calcPelvicTilt, calcStepSymmetry, calcTrunkAngle, ema, getAlternatingStepIntervals, KneePeakTracker } from './metrics.js';

function getRecentGaitEvents(gaitEvents, timestamp, timeWindowMs = 20000) {
  const recent = [];
  for (let i = gaitEvents.length - 1; i >= 0; i--) {
    const event = gaitEvents[i];
    if (!Number.isFinite(event.timestamp) || event.timestamp > timestamp) continue;
    if (event.timestamp < timestamp - timeWindowMs) break;
    recent.push(event);
  }
  return recent.reverse();
}

export function calculateCadenceFromEvents({
  gaitEvents,
  mpTimestamp,
  timeWindowMs = 20000,
  minCadence = 10,
  maxCadence = 200
}) {
  const recent = getRecentGaitEvents(gaitEvents, mpTimestamp, timeWindowMs);
  const intervals = getAlternatingStepIntervals(recent);
  if (!intervals.length) return null;

  // Require the most recent detected event to close a usable step. Once the
  // current step takes substantially longer, stop extending the previous value.
  const last = recent.at(-1);
  const previous = recent.at(-2);
  const lastInterval = intervals.at(-1);
  if (last.type !== lastInterval.type ||
      last.timestamp - previous.timestamp !== lastInterval.duration ||
      lastInterval.timestamp !== last.timestamp ||
      mpTimestamp - last.timestamp > Math.max(2000, lastInterval.duration * 2)) {
    return null;
  }

  const totalMs = intervals.reduce((sum, { duration }) => sum + duration, 0);
  const cadence = (60000 * intervals.length) / totalMs;
  return cadence >= minCadence && cadence <= maxCadence ? cadence : null;
}

export function calculateCalibratedSpeed({ distanceMeters, startSec, endSec }) {
  if (![distanceMeters, startSec, endSec].every(Number.isFinite) ||
      distanceMeters <= 0 || startSec < 0 || endSec <= startSec) return null;
  const speed = distanceMeters / (endSec - startSec);
  return Number.isFinite(speed) ? speed : null;
}

function smoothValue(previous, value, alpha) {
  if (!Number.isFinite(value)) return null;
  return Number.isFinite(previous) ? ema(previous, value, alpha) : value;
}

function stepMetrics({ gaitEvents, timestamp, plane }) {
  const cadence = calculateCadenceFromEvents({ gaitEvents, mpTimestamp: timestamp });
  const symmetry = plane === 'frontal' && cadence !== null
    ? calcStepSymmetry(getRecentGaitEvents(gaitEvents, timestamp))
    : null;
  return { cadence, symmetry };
}

export function buildFrameMetrics({ plane, worldLandmarks, landmarks, imageSize, reliability, gaitEvents = [], timestamp, previous, alpha = 0.2, temporal }) {
  const geometry = imageSize?.width > 0 && imageSize?.height > 0
    ? calcImagePlaneAngles(landmarks, { ...imageSize, plane, reliability })
    : {
      angles: plane === 'sagittal' ? calcJointAngles(worldLandmarks, landmarks) : null,
      trunk: plane === 'frontal' ? calcTrunkAngle(worldLandmarks, plane, landmarks) : null,
      pelvis: calcPelvicTilt(worldLandmarks, plane, landmarks)
    };
  const { angles, trunk: rawTrunk, pelvis: rawPelvis } = geometry;
  const { cadence, symmetry } = temporal === undefined ? stepMetrics({ gaitEvents, timestamp, plane })
    : { cadence: temporal?.cadence ?? null, symmetry: temporal?.symmetry ?? null };
  const frame = {
    ...createInitialEmaValues(),
    ...angles,
    cadence,
    trunk: rawTrunk,
    pelvis: rawPelvis
  };
  const emaValues = Object.fromEntries(Object.entries(frame).map(([key, value]) =>
    [key, smoothValue(previous?.[key], value, alpha)]));
  return { angles, rawTrunk, rawPelvis, emaValues, symmetry };
}

const ANGLE_FIELDS = ['leftKnee', 'rightKnee', 'leftHip', 'rightHip', 'leftAnkle', 'rightAnkle', 'trunk', 'pelvis'];

function rawAngle(frame, key) {
  if (key === 'trunk') return frame.rawTrunk;
  if (key === 'pelvis') return frame.rawPelvis;
  return frame.angles?.[key];
}

export function smoothVideoAngles(frames) {
  return frames.map((frame, index) => {
    const before = frames[index - 1];
    const after = frames[index + 1];
    const connected = before && after && frame.mpTimestamp - before.mpTimestamp <= 40 &&
      after.mpTimestamp - frame.mpTimestamp <= 40;
    const smoothed = {};
    for (const key of ANGLE_FIELDS) {
      const current = rawAngle(frame, key);
      const previous = connected ? rawAngle(before, key) : null;
      const next = connected ? rawAngle(after, key) : null;
      smoothed[key] = [previous, current, next].every(Number.isFinite)
        ? (previous + 2 * current + next) / 4 : (current ?? null);
    }
    return { ...frame, ...smoothed };
  });
}

export function recomputeGaitMetrics(analysisData, gaitEvents, plane) {
  const events = [...gaitEvents].sort((a, b) => a.timestamp - b.timestamp);
  const pastEvents = [];
  const tracker = plane === 'sagittal' ? new KneePeakTracker() : null;
  let index = 0;
  let previousCadence = null;
  let previousTimestamp = null;
  const updated = analysisData.map(frame => {
    const recent = [];
    while (index < events.length && events[index].timestamp <= frame.mpTimestamp) {
      recent.push(events[index]);
      pastEvents.push(events[index++]);
    }
    if (tracker) {
      for (const event of recent) tracker.update(null, null, event);
      tracker.update(frame.angles?.leftKnee ?? frame.leftKnee, frame.angles?.rightKnee ?? frame.rightKnee, null);
    }
    const { cadence, symmetry } = stepMetrics({ gaitEvents: pastEvents, timestamp: frame.mpTimestamp, plane });
    const interval = frame.mpTimestamp - previousTimestamp;
    const alpha = previousTimestamp !== null && interval > 0 && interval < 2000
      ? Math.min(0.95, 1 - Math.pow(0.8, interval / 33)) : 0.2;
    previousCadence = smoothValue(previousCadence, cadence, alpha);
    previousTimestamp = frame.mpTimestamp;
    return { ...frame, cadence: previousCadence, symmetry };
  });
  return { analysisData: updated, kneePeaks: tracker?.getSummary() ?? null };
}

function metric(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}

export function buildAnalysisDataPoint({
  elapsedMs,
  analysisStartEpochMs,
  mpTimestamp,
  landmarks,
  worldLandmarks,
  angles,
  rawTrunk = null,
  rawPelvis = null,
  ankleAngleUnavailable,
  emaValues,
  kneeSymmetry
}) {
  return {
    timestamp: elapsedMs,
    recordedAt: analysisStartEpochMs + elapsedMs,
    elapsedMs,
    mpTimestamp,
    landmarks,
    worldLandmarks,
    angles,
    rawTrunk,
    rawPelvis,
    ...(ankleAngleUnavailable?.left || ankleAngleUnavailable?.right ? { ankleAngleUnavailable } : {}),
    speed: null,
    cadence: metric(emaValues.cadence, 0, 200),
    symmetry: metric(kneeSymmetry, 0, 100),
    trunk: metric(emaValues.trunk, 0, 90),
    pelvis: metric(emaValues.pelvis, 0, 90),
    leftKnee: metric(emaValues.leftKnee, 0, 180),
    rightKnee: metric(emaValues.rightKnee, 0, 180),
    leftHip: metric(emaValues.leftHip, 0, 180),
    rightHip: metric(emaValues.rightHip, 0, 180),
    leftAnkle: metric(emaValues.leftAnkle, 0, 180),
    rightAnkle: metric(emaValues.rightAnkle, 0, 180)
  };
}
