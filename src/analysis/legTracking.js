import { LM } from './constants.js';
import { MAX_OBSERVATION_GAP_MS } from './gaitQuality.js';

const LEFT_LEG = [LM.LEFT_KNEE, LM.LEFT_ANKLE, LM.LEFT_HEEL, LM.LEFT_FOOT_INDEX];
const RIGHT_LEG = [LM.RIGHT_KNEE, LM.RIGHT_ANKLE, LM.RIGHT_HEEL, LM.RIGHT_FOOT_INDEX];
const DISTAL_PAIRS = LEFT_LEG.map((left, index) => [left, RIGHT_LEG[index]]);
const PROXIMAL_PAIRS = [
  [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER],
  [LM.LEFT_ELBOW, LM.RIGHT_ELBOW],
  [LM.LEFT_WRIST, LM.RIGHT_WRIST],
  [LM.LEFT_PINKY, LM.RIGHT_PINKY],
  [LM.LEFT_INDEX, LM.RIGHT_INDEX],
  [LM.LEFT_THUMB, LM.RIGHT_THUMB],
  [LM.LEFT_HIP, LM.RIGHT_HIP]
];
const LEFT = 0;
const RIGHT = 1;

// At short occlusions, hold the last independently supported track. Longer
// gaps need a new anchor rather than an extrapolated side label.
const TRACK_MEMORY_MS = 145;
const MAX_PREDICTION_MS = 73;
const MAX_VELOCITY_PER_MS = 0.009;
const MIN_SEPARATION = 0.15;
const OCCLUSION_REACQUIRE_MS = 32;
const MAX_STANCE_BRIDGE_MS = 175;
const MIN_ASSIGNMENT_MARGIN = 0.065;
const MAX_TRACK_RESIDUAL = 0.37;
const MAX_RECOVERY_RESIDUAL = 0.58;
const MIN_VISIBILITY = 0.5;
const POINT_WEIGHTS = [0.21, 0.4, 0.12, 0.27];

function confident(point) {
  return point != null &&
    (point.visibility == null || point.visibility >= MIN_VISIBILITY) &&
    (point.presence == null || point.presence >= MIN_VISIBILITY);
}

function imagePointUsable(point) {
  return confident(point) && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

function torsoReference(landmarks, width, height) {
  const [ls, rs, lh, rh] = [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP]
    .map(index => landmarks?.[index]);
  if (![ls, rs, lh, rh].every(imagePointUsable)) return null;
  const x = (lh.x + rh.x) * width / 2;
  const y = (lh.y + rh.y) * height / 2;
  const scale = Math.hypot((ls.x + rs.x) * width / 2 - x, (ls.y + rs.y) * height / 2 - y);
  return scale >= 0.025 * Math.min(width, height) ? { x, y, scale } : null;
}

function getLeg(landmarks, indices, reference, width, height) {
  return indices.map(index => {
    const point = landmarks[index];
    return imagePointUsable(point)
      ? [(point.x * width - reference.x) / reference.scale,
        (point.y * height - reference.y) / reference.scale]
      : null;
  });
}

function measuredDistance(first, second) {
  let weight = 0;
  let distance = 0;
  let paired = 0;
  for (let index = 0; index < POINT_WEIGHTS.length; index++) {
    if (!first[index] || !second[index]) continue;
    weight += POINT_WEIGHTS[index];
    distance += POINT_WEIGHTS[index] * Math.hypot(
      first[index][0] - second[index][0], first[index][1] - second[index][1]
    );
    paired++;
  }
  return paired >= 2 ? distance / weight : null;
}

function predictLeg(track, timestamp) {
  if (!track || timestamp - track.timestamp > TRACK_MEMORY_MS) return null;
  const horizon = Math.min(MAX_PREDICTION_MS, timestamp - track.timestamp);
  return track.points.map((point, index) => {
    if (!point) return null;
    const velocity = track.velocity[index];
    return velocity ? [point[0] + velocity[0] * horizon, point[1] + velocity[1] * horizon] : point;
  });
}

function sourceAnkle(points, reference) {
  const ankle = points[1];
  return ankle ? [ankle[0] * reference.scale + reference.x, ankle[1] * reference.scale + reference.y] : null;
}

function updateTrack(previous, points, reference, timestamp) {
  const delta = previous ? timestamp - previous.timestamp : 0;
  const velocity = points.map((point, index) => {
    const old = previous?.points[index];
    if (!point || !old || delta <= 0 || delta > TRACK_MEMORY_MS) return null;
    return point.map((axis, i) => {
      const speed = Math.max(-MAX_VELOCITY_PER_MS, Math.min(MAX_VELOCITY_PER_MS, (axis - old[i]) / delta));
      return speed * 0.72 + (previous.velocity[index]?.[i] ?? speed) * 0.28;
    });
  });
  const footTrail = (previous?.footTrail ?? []).filter(sample => timestamp - sample.timestamp <= 160).slice(-4);
  const ankle = sourceAnkle(points, reference);
  if (ankle) footTrail.push({ timestamp, ankle });
  return { points, timestamp, velocity, footTrail };
}

function stationaryAnkle(track, scale) {
  const ankles = track?.footTrail.map(sample => sample.ankle) ?? [];
  if (ankles.length < 3) return null;
  const median = [0, 1].map(axis => ankles.map(ankle => ankle[axis]).sort((a, b) => a - b)[Math.floor(ankles.length / 2)]);
  const near = (ankle) => Math.abs(ankle[0] - median[0]) <= 0.105 * scale &&
    Math.abs(ankle[1] - median[1]) <= 0.15 * scale;
  return near(ankles.at(-1)) && ankles.filter(near).length >= 3 ? median : null;
}

function matchAfterOverlap(anchors, observed, reference) {
  const ankles = observed.map(points => sourceAnkle(points, reference));
  if (!ankles.every(Boolean)) return null;
  const choices = anchors.map((anchor, side) => {
    if (!anchor) return null;
    const costs = ankles.map(point => Math.hypot(point[0] - anchor[0], point[1] - anchor[1]) / reference.scale);
    if (Math.abs(costs[LEFT] - costs[RIGHT]) < 0.13 || Math.min(...costs) > 0.27) return null;
    const raw = costs[LEFT] < costs[RIGHT] ? LEFT : RIGHT;
    return raw === side ? LEFT : RIGHT;
  }).filter(choice => choice !== null);
  if (!choices.length || choices.some(choice => choice !== choices[0])) return null;
  const indices = choices[0] === LEFT ? [LEFT, RIGHT] : [RIGHT, LEFT];
  return { indices, residuals: null };
}

function cameraNearIndex(landmarks, worldLandmarks) {
  const depth = (left, right) => {
    const imageDifference = landmarks[left]?.z - landmarks[right]?.z;
    const imageSide = Math.abs(imageDifference) >= 0.026 ? Math.sign(imageDifference) : 0;
    const leftWorld = worldLandmarks?.[left];
    const rightWorld = worldLandmarks?.[right];
    const worldDifference = confident(leftWorld) && confident(rightWorld) ? leftWorld.z - rightWorld.z : NaN;
    const worldSide = Math.abs(worldDifference) >= 0.06 ? Math.sign(worldDifference) : 0;
    return worldSide && imageSide && worldSide !== imageSide ? 0 : worldSide || imageSide;
  };
  const shoulder = depth(LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER);
  const hip = depth(LM.LEFT_HIP, LM.RIGHT_HIP);
  return shoulder && shoulder === hip ? (hip < 0 ? LEFT : RIGHT) : null;
}

function remapLandmarks(points, proximalSwapped, distalSwapped) {
  if (!points || (!proximalSwapped && !distalSwapped)) return points;
  const corrected = points.slice();
  for (const [left, right] of proximalSwapped ? PROXIMAL_PAIRS : []) {
    [corrected[left], corrected[right]] = [points[right], points[left]];
  }
  for (const [left, right] of distalSwapped ? DISTAL_PAIRS : []) {
    [corrected[left], corrected[right]] = [points[right], points[left]];
  }
  return corrected;
}

function matchLegs(observed, predicted) {
  const options = [];
  for (const leg of observed) {
    const distances = predicted.map(track => track ? measuredDistance(leg, track) : null);
    // Compare the same evidence in each permutation. With one poor raw leg,
    // the clear leg can still match either of two previously established tracks.
    options.push(distances.every(Number.isFinite) ? distances : null);
  }
  const evidence = options.filter(Boolean).length;
  if (!evidence) return null;
  const original = ((options[LEFT]?.[LEFT] ?? 0) + (options[RIGHT]?.[RIGHT] ?? 0)) / evidence;
  const swapped = ((options[LEFT]?.[RIGHT] ?? 0) + (options[RIGHT]?.[LEFT] ?? 0)) / evidence;
  if (Math.abs(original - swapped) < MIN_ASSIGNMENT_MARGIN ||
      Math.min(original, swapped) > MAX_TRACK_RESIDUAL) return null;
  const indices = original < swapped ? [LEFT, RIGHT] : [RIGHT, LEFT];
  return {
    indices,
    residuals: indices.map((raw, side) => options[raw]?.[side] ?? Infinity)
  };
}

/**
 * Assign sagittal knee/foot chains by their observed image trajectories.
 * The frame payloads are preserved, including their original confidence and
 * coordinates. Unknown assignments are reported separately from the payload.
 */
export function createLegTracker({ plane, cameraNearSide, canvasWidth, canvasHeight } = {}) {
  const nearIndex = cameraNearSide === 'left' ? LEFT : cameraNearSide === 'right' ? RIGHT : null;
  const enabled = Number.isFinite(canvasWidth) && canvasWidth > 0 && Number.isFinite(canvasHeight) && canvasHeight > 0;
  let previousTimestamp = null;
  let proximalSeed = null;
  let proximalSwapped = false;
  let tracks = [null, null];
  let seed = null;
  let overlap = null;

  function reset() {
    previousTimestamp = null;
    proximalSeed = null;
    proximalSwapped = false;
    tracks = [null, null];
    seed = null;
    overlap = null;
  }

  function update({ timestamp, landmarks, worldLandmarks } = {}) {
    function output(orientation, left = false, right = false, proximalSwapped = false, distalSwapped = false) {
      return {
        landmarks: remapLandmarks(landmarks, proximalSwapped, distalSwapped),
        worldLandmarks: remapLandmarks(worldLandmarks, proximalSwapped, distalSwapped),
        reliability: { left, right, orientation, cameraNearSide: nearIndex === null ? null : cameraNearSide,
          proximalSwapped, distalSwapped }
      };
    }

    if (plane !== 'sagittal') return output('not-applicable', true, true);
    if (!enabled || !Number.isFinite(timestamp)) return output('uncertain');
    if (previousTimestamp !== null && timestamp <= previousTimestamp) {
      reset();
      return output('uncertain');
    }
    if (previousTimestamp !== null &&
        timestamp - previousTimestamp > MAX_OBSERVATION_GAP_MS) reset();
    previousTimestamp = timestamp;
    const reference = torsoReference(landmarks, canvasWidth, canvasHeight);
    if (!reference) {
      seed = null;
      return output('uncertain');
    }

    const observed = [LEFT_LEG, RIGHT_LEG]
      .map(indices => getLeg(landmarks, indices, reference, canvasWidth, canvasHeight));
    const separation = measuredDistance(...observed);
    const rawNear = cameraNearIndex(landmarks, worldLandmarks);
    // The depth sign is useful at the torso. MediaPipe often preserves its
    // nominal depth order at the ankles during an observed distal label swap.
    if (rawNear !== null) {
      proximalSeed ??= rawNear;
      proximalSwapped = rawNear !== (nearIndex ?? proximalSeed);
    }
    if (separation !== null && separation < MIN_SEPARATION) {
      overlap ??= { start: timestamp, anchors: tracks.map(track => stationaryAnkle(track, reference.scale)),
        sustained: false };
      overlap.sustained ||= timestamp - overlap.start >= OCCLUSION_REACQUIRE_MS;
      seed = null;
      return output('uncertain');
    }

    const predicted = tracks.map(track => predictLeg(track, timestamp));
    const recovering = overlap?.sustained &&
      timestamp - overlap.start <= MAX_STANCE_BRIDGE_MS;
    let match = recovering
      ? matchAfterOverlap(overlap.anchors, observed, reference)
      : matchLegs(observed, predicted);
    if (recovering) {
      if (!match) return output('uncertain');
      tracks = [null, null];
    } else if (overlap?.sustained && timestamp - overlap.start > MAX_STANCE_BRIDGE_MS) {
      // After a sustained unresolved overlap, establish a fresh two-frame
      // anchor before emitting labels. The old paths are no longer usable.
      tracks = [null, null];
      match = null;
    }
    overlap = null;

    if (!match && tracks.every(track => !track || timestamp - track.timestamp > TRACK_MEMORY_MS)) {
      if (separation !== null && separation >= MIN_SEPARATION) {
        const indices = proximalSwapped ? [RIGHT, LEFT] : [LEFT, RIGHT];
        const repeat = seed && seed.indices[LEFT] === indices[LEFT] && timestamp - seed.timestamp <= TRACK_MEMORY_MS;
        const candidate = repeat ? matchLegs(observed, seed.points) : null;
        if (candidate?.indices[LEFT] === indices[LEFT] &&
            candidate.residuals.every(residual => residual <= MAX_TRACK_RESIDUAL)) {
          tracks = seed.points.map(points => updateTrack(null, points, seed.reference, seed.timestamp));
          match = candidate;
          seed = null;
        } else {
          seed = { timestamp, reference, indices, points: indices.map(raw => observed[raw]) };
        }
      } else {
        seed = null;
      }
    }

    if (!match) return output('uncertain');
    const reliable = match.indices.map((raw, side) => {
      const points = observed[raw];
      const residual = match.residuals?.[side];
      if (residual == null || residual <= MAX_RECOVERY_RESIDUAL) {
        tracks[side] = updateTrack(tracks[side], points, reference, timestamp);
      }
      return (residual == null || residual <= MAX_TRACK_RESIDUAL) && points.slice(0, 2).every(Boolean);
    });
    const distalSwapped = match.indices[LEFT] === RIGHT;
    return output(proximalSwapped || distalSwapped ? 'swapped' : 'original',
      reliable[LEFT], reliable[RIGHT], proximalSwapped, distalSwapped);
  }

  return { update, reset };
}
