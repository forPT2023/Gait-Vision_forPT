import { LM } from './constants.js';

const MIN_LANDMARK_VISIBILITY = 0.5;
const TRUNK_POINTS = [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP];
const HIP_POINTS = [LM.LEFT_HIP, LM.RIGHT_HIP];

function hasFinitePosition(point) {
  return point != null && [point.x, point.y, point.z].every(Number.isFinite);
}

function visible(point) {
  return hasFinitePosition(point) &&
    (point.visibility == null || point.visibility >= MIN_LANDMARK_VISIBILITY) &&
    (point.presence == null || point.presence >= MIN_LANDMARK_VISIBILITY);
}

function usableLandmarks(worldLandmarks, imageLandmarks, indices) {
  return indices.every(index => visible(worldLandmarks?.[index]) &&
    (!imageLandmarks || visible(imageLandmarks[index])));
}

export function calcAngle3D(a, b, c) {
  if (![a, b, c].every(hasFinitePosition)) return null;

  const ab = [a.x - b.x, a.y - b.y, a.z - b.z];
  const cb = [c.x - b.x, c.y - b.y, c.z - b.z];
  const magnitude = Math.hypot(...ab) * Math.hypot(...cb);
  if (!Number.isFinite(magnitude) || magnitude < 1e-12) return null;

  const dot = ab[0] * cb[0] + ab[1] * cb[1] + ab[2] * cb[2];
  const cosAngle = Math.max(-1, Math.min(1, dot / magnitude));
  return Math.acos(cosAngle) * (180 / Math.PI);
}

export function calcJointAngles(worldLandmarks, imageLandmarks) {
  if (!worldLandmarks || worldLandmarks.length < 33) return null;

  function angle(a, b, c) {
    return usableLandmarks(worldLandmarks, imageLandmarks, [a, b, c])
      ? calcAngle3D(worldLandmarks[a], worldLandmarks[b], worldLandmarks[c])
      : null;
  }

  function flexion(hip, knee, ankle) {
    const internal = angle(hip, knee, ankle);
    return internal === null ? null : 180 - internal;
  }

  return {
    leftHip: angle(LM.LEFT_SHOULDER, LM.LEFT_HIP, LM.LEFT_KNEE),
    rightHip: angle(LM.RIGHT_SHOULDER, LM.RIGHT_HIP, LM.RIGHT_KNEE),
    leftKnee: flexion(LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE),
    rightKnee: flexion(LM.RIGHT_HIP, LM.RIGHT_KNEE, LM.RIGHT_ANKLE),
    leftAnkle: angle(LM.LEFT_KNEE, LM.LEFT_ANKLE, LM.LEFT_FOOT_INDEX),
    rightAnkle: angle(LM.RIGHT_KNEE, LM.RIGHT_ANKLE, LM.RIGHT_FOOT_INDEX)
  };
}

export function calcImagePlaneAngles(landmarks, { width, height, plane, reliability, ankleOverrides, ankleAngleUnavailable }) {
  const point = index => {
    const value = landmarks?.[index];
    if (!visible(value) || value.x < 0 || value.x > 1 || value.y < 0 || value.y > 1) return null;
    return { x: value.x * width, y: value.y * height, z: 0 };
  };

  if (plane === 'sagittal') {
    const inCanvas = value => value && value.x >= 0 && value.x < width && value.y >= 0 && value.y < height
      ? { x: value.x, y: value.y, z: 0 } : null;
    const side = (name, indices) => {
      if (reliability?.[name] === false) return { hip: null, knee: null, ankle: null };
      const [shoulder, hip, knee, ankle, toe] = indices.map(point);
      const kneeInner = calcAngle3D(hip, knee, ankle);
      const override = ankleOverrides?.[name];
      const refinedAngle = ankle && toe && override
        ? calcAngle3D(knee, inCanvas(override), override.toe ? inCanvas(override.toe) : toe) : null;
      return {
        hip: calcAngle3D(shoulder, hip, knee),
        knee: kneeInner === null ? null : 180 - kneeInner,
        ankle: ankleAngleUnavailable?.[name] ? null : refinedAngle ?? calcAngle3D(knee, ankle, toe)
      };
    };
    const left = side('left', [LM.LEFT_SHOULDER, LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE, LM.LEFT_FOOT_INDEX]);
    const right = side('right', [LM.RIGHT_SHOULDER, LM.RIGHT_HIP, LM.RIGHT_KNEE, LM.RIGHT_ANKLE, LM.RIGHT_FOOT_INDEX]);
    return {
      angles: {
        leftHip: left.hip, leftKnee: left.knee, leftAnkle: left.ankle,
        rightHip: right.hip, rightKnee: right.knee, rightAnkle: right.ankle
      },
      trunk: null, pelvis: null
    };
  }

  const [ls, rs, lh, rh] = TRUNK_POINTS.map(point);
  const hipsVisible = lh && rh;
  const pelvis = hipsVisible && Math.abs(lh.x - rh.x) >= 1
    ? Math.abs(degreesFromAxes(lh.y - rh.y, lh.x - rh.x)) : null;
  if (!hipsVisible || !ls || !rs) return { angles: null, trunk: null, pelvis };
  const dx = (ls.x + rs.x - lh.x - rh.x) / 2;
  const dy = (ls.y + rs.y - lh.y - rh.y) / 2;
  const trunk = Math.abs(dy) >= 1 ? degreesFromAxes(dx, dy) : null;
  return { angles: null, trunk, pelvis };
}

function degreesFromAxes(offset, axisLength) {
  return Math.atan2(Math.abs(offset), Math.abs(axisLength)) * 180 / Math.PI;
}

export function calcTrunkAngle(worldLandmarks, plane = 'frontal', imageLandmarks) {
  if (!usableLandmarks(worldLandmarks, imageLandmarks, TRUNK_POINTS)) return null;

  // For both camera orientations the horizontal image axis is X. An unsigned
  // value does not distinguish forward/backward tilt in a sagittal recording.
  const [ls, rs, lh, rh] = TRUNK_POINTS.map(index => worldLandmarks[index]);
  const dx = (ls.x + rs.x - lh.x - rh.x) / 2;
  const dy = Math.abs((ls.y + rs.y - lh.y - rh.y) / 2);
  if (dy < 1e-3) return null;
  return Math.abs(Math.atan2(dx, dy) * (180 / Math.PI));
}

export function calcPelvicTilt(worldLandmarks, plane = 'frontal', imageLandmarks) {
  // Hip-to-hip points describe a left-right axis, not sagittal pelvic pitch.
  if (plane !== 'frontal' || !usableLandmarks(worldLandmarks, imageLandmarks, HIP_POINTS)) return null;
  const [left, right] = HIP_POINTS.map(index => worldLandmarks[index]);
  const dx = Math.abs(right.x - left.x);
  if (dx < 1e-3) return null;
  return Math.abs(Math.atan2(right.y - left.y, dx) * (180 / Math.PI));
}

export function calcSymmetryIndex(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right) || left <= 0 || right <= 0) return null;
  return 100 * Math.min(left, right) / Math.max(left, right);
}

export const STEP_INTERVAL_MAX_MS = 6000;
export const STEP_INTERVAL_MIN_MS = 200;

export function getAlternatingStepIntervals(events) {
  const intervals = [];
  for (let i = 1; i < events.length; i++) {
    const previous = events[i - 1];
    const current = events[i];
    const type = current.type;
    const otherType = type === 'left_heel_strike' ? 'right_heel_strike'
      : type === 'right_heel_strike' ? 'left_heel_strike' : null;
    const duration = current.timestamp - previous.timestamp;
    if (otherType && previous.type === otherType &&
        duration >= STEP_INTERVAL_MIN_MS && duration <= STEP_INTERVAL_MAX_MS) {
      intervals.push({ type, duration, timestamp: current.timestamp });
    }
  }
  return intervals;
}

export function calcStepSymmetry(gaitEvents) {
  const ends = getAlternatingStepIntervals((gaitEvents ?? []).slice(-9));
  const left = ends.filter(({ type }) => type === 'left_heel_strike');
  const right = ends.filter(({ type }) => type === 'right_heel_strike');
  if (left.length < 1 || right.length < 1) return null;
  const mean = group => group.reduce((sum, item) => sum + item.duration, 0) / group.length;
  return calcSymmetryIndex(mean(left), mean(right));
}

/**
 * Detect heel-contact candidates after an observed lift and downward motion.
 * Both world and image coordinates use downward-positive Y. A relative heel
 * excursion avoids a fixed absolute height that varies with body size.
 */
export function detectGaitEvent({
  landmarks, prevLandmarks, worldLandmarks, timestamp, deltaT = 0,
  lastHeelStrikeTime = 0, lastLeftHeelStrikeTime = 0, lastRightHeelStrikeTime = 0,
  leftHeelState = 'stable', rightHeelState = 'stable',
  emaLeftHeelY = null, emaRightHeelY = null,
  leftSwingPeak = null, rightSwingPeak = null,
  leftEventCount = 0, rightEventCount = 0,
  leftHadDownPhase = false, rightHadDownPhase = false,
  minIntervalMs = 400
}) {
  const useWorld = worldLandmarks?.length >= 33;
  const alpha = deltaT > 0 && deltaT < 2000
    ? Math.min(0.95, 1 - Math.pow(0.6, deltaT / 33)) : 0.4;
  const noise = Math.max(0.002, 0.005 * alpha);
  const minimumExcursion = useWorld ? 0.018 : 0.012;

  function measureSide({ heel, hip, state, emaY, peak, hadLift, lastEvent, count }) {
    const noSample = { state: 'stable', emaY: null, peak: null, hadLift: false, detected: false };
    if (!visible(landmarks?.[heel])) return noSample;
    const heelY = useWorld
      ? (visible(worldLandmarks[heel]) ? worldLandmarks[heel].y : null)
      : (visible(landmarks[hip]) ? landmarks[heel].y - landmarks[hip].y : null);
    if (!Number.isFinite(heelY)) return noSample;
    if (deltaT > 1200 || (!useWorld && (emaLeftHeelY !== null || emaRightHeelY !== null))) {
      return { ...noSample, emaY: useWorld ? heelY : null };
    }

    const canCompareImage = !useWorld && visible(prevLandmarks?.[heel]) && visible(prevLandmarks?.[hip]);
    const previous = useWorld ? emaY : canCompareImage ? prevLandmarks[heel].y - prevLandmarks[hip].y : null;
    if (previous === null) return { ...noSample, emaY: useWorld ? heelY : null };

    const value = useWorld ? ema(previous, heelY, alpha) : heelY;
    const change = value - previous;
    const nextState = change < -noise ? 'down' : change > noise ? 'up' : 'stable';
    const nextHadLift = hadLift || nextState === 'down';
    const nextPeak = nextHadLift ? Math.min(peak ?? previous, value) : null;
    const detected = Number.isFinite(timestamp) && state === 'up' && nextState !== 'up' &&
      hadLift && nextPeak !== null && value - nextPeak >= minimumExcursion &&
      (!count || timestamp - lastEvent >= minIntervalMs);

    return { state: nextState, emaY: useWorld ? value : null,
      peak: detected ? null : nextPeak, hadLift: detected ? false : nextHadLift, detected };
  }

  const left = measureSide({ heel: LM.LEFT_HEEL, hip: LM.LEFT_HIP, state: leftHeelState,
    emaY: emaLeftHeelY, peak: leftSwingPeak, hadLift: leftHadDownPhase,
    lastEvent: lastLeftHeelStrikeTime, count: leftEventCount });
  const right = measureSide({ heel: LM.RIGHT_HEEL, hip: LM.RIGHT_HIP, state: rightHeelState,
    emaY: emaRightHeelY, peak: rightSwingPeak, hadLift: rightHadDownPhase,
    lastEvent: lastRightHeelStrikeTime, count: rightEventCount });

  // A coincident change on both sides does not identify a usable walking step.
  const leftEvent = left.detected && !right.detected;
  const rightEvent = right.detected && !left.detected;
  const event = leftEvent || rightEvent
    ? { type: leftEvent ? 'left_heel_strike' : 'right_heel_strike', timestamp } : null;

  return {
    event,
    nextLastHeelStrikeTime: event ? timestamp : lastHeelStrikeTime,
    nextLastLeftHeelStrikeTime: leftEvent ? timestamp : lastLeftHeelStrikeTime,
    nextLastRightHeelStrikeTime: rightEvent ? timestamp : lastRightHeelStrikeTime,
    nextLeftHeelState: left.state,
    nextRightHeelState: right.state,
    nextEmaLeftHeelY: left.emaY,
    nextEmaRightHeelY: right.emaY,
    nextLeftSwingPeak: left.peak,
    nextRightSwingPeak: right.peak,
    nextLeftEventCount: leftEventCount + Number(leftEvent),
    nextRightEventCount: rightEventCount + Number(rightEvent),
    nextLeftHadDownPhase: left.hadLift,
    nextRightHadDownPhase: right.hadLift,
    stepIncrement: event ? 1 : 0
  };
}

export function createGaitContactTracker({ maxGapMs }) {
  let state = {};
  let previousTimestamp = null;
  let previousLandmarks = null;
  let previousUsesWorld = null;

  function reset() {
    state = {};
    previousTimestamp = null;
    previousLandmarks = null;
    previousUsesWorld = null;
  }

  function update({ landmarks, worldLandmarks, timestamp }) {
    const usesWorld = worldLandmarks?.length >= 33;
    const heels = [LM.LEFT_HEEL, LM.RIGHT_HEEL];
    const contactUsable = Number.isFinite(timestamp) && heels.every(index => visible(landmarks?.[index])) &&
      (usesWorld
        ? heels.every(index => visible(worldLandmarks[index]))
        : HIP_POINTS.every(index => visible(landmarks?.[index])));
    if (!contactUsable) {
      reset();
      return { contactUsable, event: null };
    }

    if (previousTimestamp !== null &&
        (timestamp - previousTimestamp > maxGapMs || timestamp <= previousTimestamp || usesWorld !== previousUsesWorld)) {
      reset();
    }
    const detection = detectGaitEvent({
      ...state, landmarks, worldLandmarks, timestamp, prevLandmarks: previousLandmarks,
      deltaT: previousTimestamp === null ? 0 : timestamp - previousTimestamp
    });
    state = {
      lastHeelStrikeTime: detection.nextLastHeelStrikeTime,
      lastLeftHeelStrikeTime: detection.nextLastLeftHeelStrikeTime,
      lastRightHeelStrikeTime: detection.nextLastRightHeelStrikeTime,
      leftHeelState: detection.nextLeftHeelState,
      rightHeelState: detection.nextRightHeelState,
      emaLeftHeelY: detection.nextEmaLeftHeelY,
      emaRightHeelY: detection.nextEmaRightHeelY,
      leftSwingPeak: detection.nextLeftSwingPeak,
      rightSwingPeak: detection.nextRightSwingPeak,
      leftEventCount: detection.nextLeftEventCount,
      rightEventCount: detection.nextRightEventCount,
      leftHadDownPhase: detection.nextLeftHadDownPhase,
      rightHadDownPhase: detection.nextRightHadDownPhase
    };
    previousTimestamp = timestamp;
    previousLandmarks = landmarks;
    previousUsesWorld = usesWorld;
    return { contactUsable, event: detection.event };
  }

  return { reset, update };
}

export function ema(prev, cur, alpha = 0.2) {
  return alpha * cur + (1 - alpha) * prev;
}

// Frame score controls review/overlay admission; each reported angle also checks its own points.
export const QUALITY_THRESHOLD_HIGH = 0.70;
export const QUALITY_THRESHOLD_LOW = 0.50;

function score(point) {
  if (!hasFinitePosition(point)) return 0;
  return Math.max(0, Math.min(1, point.visibility ?? 0.5, point.presence ?? 1)) || 0;
}

export function calcLandmarkQuality(landmarks, plane = 'frontal') {
  const average = indices => indices.reduce((sum, index) => sum + score(landmarks?.[index]), 0) / indices.length;
  if (plane === 'sagittal') {
    // In a side view, the nearer leg can remain visible while the far leg is occluded.
    const left = average([LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE, LM.LEFT_HEEL]);
    const right = average([LM.RIGHT_HIP, LM.RIGHT_KNEE, LM.RIGHT_ANKLE, LM.RIGHT_HEEL]);
    return Math.max(left, right);
  }
  return average([...TRUNK_POINTS, LM.LEFT_KNEE, LM.RIGHT_KNEE, LM.LEFT_ANKLE,
    LM.RIGHT_ANKLE, LM.LEFT_HEEL, LM.RIGHT_HEEL]);
}

/**
 * Track knee flexion extrema between two contacts of the same foot.
 * Heel strike alone does not locate toe-off or distinguish stance from swing.
 */
export class KneePeakTracker {
  constructor() {
    this.left = { start: null, count: 0, min: Infinity, max: -Infinity, mins: [], maxes: [] };
    this.right = { start: null, count: 0, min: Infinity, max: -Infinity, mins: [], maxes: [] };
  }

  update(leftKnee, rightKnee, gaitEvent) {
    this._updateSide(this.left, leftKnee, gaitEvent, 'left_heel_strike');
    this._updateSide(this.right, rightKnee, gaitEvent, 'right_heel_strike');
  }

  _updateSide(side, flexion, event, type) {
    const isContact = event?.type === type && Number.isFinite(event.timestamp);
    if (isContact) {
      const duration = event.timestamp - side.start;
      if (side.start !== null && duration >= 400 && duration <= 12000 && side.count >= 3) {
        side.mins.push(side.min);
        side.maxes.push(side.max);
      }
      side.start = event.timestamp;
      side.count = 0;
      side.min = Infinity;
      side.max = -Infinity;
    }
    if (side.start !== null && Number.isFinite(flexion) && flexion >= 0 && flexion <= 180) {
      side.count++;
      side.min = Math.min(side.min, flexion);
      side.max = Math.max(side.max, flexion);
    }
  }

  _median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  }

  getSummary() {
    return {
      leftMaxFlexionMedian: this._median(this.left.maxes),
      leftMinFlexionMedian: this._median(this.left.mins),
      rightMaxFlexionMedian: this._median(this.right.maxes),
      rightMinFlexionMedian: this._median(this.right.mins),
      leftStrideCount: this.left.maxes.length,
      rightStrideCount: this.right.maxes.length
    };
  }
}
