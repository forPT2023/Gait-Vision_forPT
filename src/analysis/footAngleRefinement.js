import { LM } from './constants.js';

const SIDES = [
  { name: 'left', knee: LM.LEFT_KNEE, ankle: LM.LEFT_ANKLE, heel: LM.LEFT_HEEL, toe: LM.LEFT_FOOT_INDEX },
  { name: 'right', knee: LM.RIGHT_KNEE, ankle: LM.RIGHT_ANKLE, heel: LM.RIGHT_HEEL, toe: LM.RIGHT_FOOT_INDEX }
];

const MAX_FRAME_GAP_MS = 70;
const MAX_TRACK_AGE_MS = 170;
const MAX_TRACKS = 5;
const MAX_CAPTURE_PIXELS = 95_000;
const MAX_PATCH_ERROR = 18;
const MIN_PATCH_TEXTURE = 1.5;
const MAX_ITERATIONS = 15;
const MAX_ROUND_TRIP_ERROR_PX = 2;
const PYRAMID_KERNEL = [1, 4, 6, 4, 1];

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function readPoint(point, width, height) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      point.x < 0 || point.x >= 1 || point.y < 0 || point.y >= 1 ||
      (point.visibility != null && !(point.visibility >= 0.5)) ||
      (point.presence != null && !(point.presence >= 0.5))) return null;
  return { x: point.x * width, y: point.y * height };
}

function readFoot(landmarks, side, width, height) {
  const knee = readPoint(landmarks?.[side.knee], width, height);
  const ankle = readPoint(landmarks?.[side.ankle], width, height);
  const heel = readPoint(landmarks?.[side.heel], width, height);
  const toe = readPoint(landmarks?.[side.toe], width, height);
  if (!knee || !ankle || !heel || !toe) return null;
  const shankLength = distance(knee, ankle);
  const footLength = distance(heel, toe);
  if (shankLength < 20 || footLength < 10) return null;
  return {
    knee, ankle, toe, shankLength, footLength,
    patchRadius: Math.min(10, Math.max(5, Math.round(shankLength / 7))),
    searchRadius: Math.min(30, Math.ceil(shankLength * 0.42))
  };
}

function captureRegion(context, points, margin, width, height) {
  const x = Math.max(0, Math.floor(Math.min(...points.map(point => point.x)) - margin));
  const y = Math.max(0, Math.floor(Math.min(...points.map(point => point.y)) - margin));
  const right = Math.min(width, Math.ceil(Math.max(...points.map(point => point.x)) + margin + 1));
  const bottom = Math.min(height, Math.ceil(Math.max(...points.map(point => point.y)) + margin + 1));
  const cropWidth = right - x;
  const cropHeight = bottom - y;
  if (cropWidth <= 0 || cropHeight <= 0 || cropWidth * cropHeight > MAX_CAPTURE_PIXELS) return null;
  let rgba;
  try {
    rgba = context.getImageData(x, y, cropWidth, cropHeight).data;
  } catch {
    return null;
  }
  if (rgba?.length !== 4 * cropWidth * cropHeight) return null;
  const pixels = new Uint8Array(cropWidth * cropHeight);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = (77 * rgba[4 * i] + 150 * rgba[4 * i + 1] + 29 * rgba[4 * i + 2]) >> 8;
  }
  return pyramid({ x, y, width: cropWidth, height: cropHeight, pixels });
}

function pyramid(region) {
  const levels = [region];
  for (let level = 1; level <= 2; level++) {
    const previous = levels[level - 1];
    const width = Math.floor(previous.width / 2);
    const height = Math.floor(previous.height / 2);
    const blurredX = new Uint8Array(width * previous.height);
    for (let y = 0; y < previous.height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let k = 0; k < PYRAMID_KERNEL.length; k++) {
          const column = Math.max(0, Math.min(previous.width - 1, 2 * x + k - 2));
          sum += PYRAMID_KERNEL[k] * previous.pixels[y * previous.width + column];
        }
        blurredX[y * width + x] = (sum + 8) >> 4;
      }
    }
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let k = 0; k < PYRAMID_KERNEL.length; k++) {
          const row = Math.max(0, Math.min(previous.height - 1, 2 * y + k - 2));
          sum += PYRAMID_KERNEL[k] * blurredX[row * width + x];
        }
        pixels[y * width + x] = (sum + 8) >> 4;
      }
    }
    levels.push({ x: previous.x / 2, y: previous.y / 2, width, height, pixels });
  }
  return levels;
}

function inside(region, x, y, padding) {
  return x - padding >= 0 && y - padding >= 0 &&
    x + padding < region.width - 1 && y + padding < region.height - 1;
}

function sample(region, x, y) {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const dx = x - left;
  const dy = y - top;
  const index = top * region.width + left;
  return (1 - dy) * ((1 - dx) * region.pixels[index] + dx * region.pixels[index + 1]) +
    dy * ((1 - dx) * region.pixels[index + region.width] + dx * region.pixels[index + region.width + 1]);
}

function followAtScale(previous, current, point, guess, radius, divisor) {
  const x = point.x / divisor - previous.x;
  const y = point.y / divisor - previous.y;
  let matchedX = guess.x / divisor - current.x;
  let matchedY = guess.y / divisor - current.y;
  if (!inside(previous, x, y, radius + 1)) return null;

  const samples = [];
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const value = sample(previous, x + dx, y + dy);
      const gx = (sample(previous, x + dx + 1, y + dy) - sample(previous, x + dx - 1, y + dy)) / 2;
      const gy = (sample(previous, x + dx, y + dy + 1) - sample(previous, x + dx, y + dy - 1)) / 2;
      samples.push({ dx, dy, value, gx, gy });
      xx += gx * gx;
      xy += gx * gy;
      yy += gy * gy;
    }
  }
  const weakestAxis = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / (2 * samples.length);
  if (weakestAxis < MIN_PATCH_TEXTURE) return null;
  const det = xx * yy - xy * xy;

  for (let n = 0; n < MAX_ITERATIONS; n++) {
    if (!inside(current, matchedX, matchedY, radius)) return null;
    let xError = 0;
    let yError = 0;
    let intensityError = 0;
    for (const { dx, dy, value, gx, gy } of samples) {
      const difference = value - sample(current, matchedX + dx, matchedY + dy);
      xError += difference * gx;
      yError += difference * gy;
      intensityError += Math.abs(difference);
    }
    const moveX = (yy * xError - xy * yError) / det;
    const moveY = (xx * yError - xy * xError) / det;
    matchedX += moveX;
    matchedY += moveY;
    if (Math.hypot(moveX, moveY) <= 0.025 || n === MAX_ITERATIONS - 1) {
      return intensityError / samples.length <= MAX_PATCH_ERROR
        ? { x: (matchedX + current.x) * divisor, y: (matchedY + current.y) * divisor }
        : null;
    }
  }
  return null;
}

function findPatch(previous, current, point, radius, searchRadius) {
  let match = point;
  for (let level = previous.length - 1; level >= 0; level--) {
    const refined = followAtScale(previous[level], current[level], point, match, radius, 2 ** level);
    if (refined && distance(point, refined) <= searchRadius) match = refined;
    else if (level === 0) return null;
  }
  return match;
}

function followPatchCenter(previous, current, point, radius, searchRadius) {
  const forward = findPatch(previous, current, point, radius, searchRadius);
  if (!forward) return null;
  const backward = findPatch(current, previous, forward, radius, searchRadius);
  return backward && distance(backward, point) <= MAX_ROUND_TRIP_ERROR_PX ? forward : null;
}

function followPatch(previous, current, point, radius, searchRadius, cache) {
  const offset = Math.max(2, Math.round(radius / 2));
  const shifts = [];
  for (const dx of [-offset, 0, offset]) {
    for (const dy of [-offset, 0, offset]) {
      const x = Math.round((point.x + dx) * 2) / 2;
      const y = Math.round((point.y + dy) * 2) / 2;
      const key = `${x},${y},${radius},${searchRadius}`;
      if (!cache.has(key)) cache.set(key, followPatchCenter(previous, current, { x, y }, radius, searchRadius));
      const match = cache.get(key);
      if (match) shifts.push({ x: match.x - x, y: match.y - y });
    }
  }
  if (!shifts.length) return null;
  const median = axis => shifts.map(shift => shift[axis]).sort((a, b) => a - b)[Math.floor(shifts.length / 2)];
  return { x: point.x + median('x'), y: point.y + median('y') };
}

function refineAnkle(candidates, foot, oppositeToe) {
  const toeTolerance = Math.max(3, foot.footLength * 0.2);
  const supportTolerance = 1.5 * toeTolerance;
  if (oppositeToe && distance(foot.toe, oppositeToe) <= 2 * supportTolerance) return null;
  const agreeing = candidates.filter(candidate => distance(candidate.toe, foot.toe) <= supportTolerance &&
    distance(candidate.ankle, candidate.originAnkle) >= Math.max(3, 0.18 * foot.footLength));
  // A recent landmark becomes an ankle estimate only if independently
  // initialized tracks still follow this shoe and meet at the ankle.
  const consensusRadius = Math.max(2, 0.14 * foot.footLength);
  const clusters = agreeing.filter(candidate => distance(candidate.toe, foot.toe) <= toeTolerance).map(candidate => ({
    candidate, support: agreeing.filter(other => distance(candidate.ankle, other.ankle) <= consensusRadius).length
  })).sort((a, b) => b.support - a.support ||
    distance(a.candidate.toe, foot.toe) - distance(b.candidate.toe, foot.toe));
  if (!clusters.length || clusters[0].support < 2) return null;
  const { ankle } = clusters[0].candidate;
  const correction = distance(ankle, foot.ankle);
  const transverseOffset = Math.abs(
    (foot.ankle.x - foot.knee.x) * (ankle.y - foot.ankle.y) -
    (foot.ankle.y - foot.knee.y) * (ankle.x - foot.ankle.x)
  ) / foot.shankLength;
  // Matching a shoe edge can move the ankle away from the shank. Bound both
  // the transverse shift and the change in projected length by the patch size.
  const shankTolerance = foot.patchRadius + MAX_ROUND_TRIP_ERROR_PX;
  const lengthChange = Math.abs(distance(foot.knee, ankle) - foot.shankLength);
  if (transverseOffset > shankTolerance || lengthChange > shankTolerance) return null;
  return correction >= Math.max(2, consensusRadius) && correction <= foot.shankLength / 3 ? ankle : null;
}

/**
 * Follow ankle and toe texture within small image regions. The primary pose
 * continues to establish laterality. Returned points are optional independent
 * ankle positions for the 2D shank–foot angle only.
 */
export function createFootAngleRefiner({ width, height, cameraNearSide } = {}) {
  const sides = SIDES.filter(side => !cameraNearSide || side.name === cameraNearSide);
  let timestampOfPrevious = null;
  let previousRegion = null;
  let tracks = new Map();

  function reset() {
    timestampOfPrevious = null;
    previousRegion = null;
    tracks = new Map();
  }

  function update({ timestamp, context, landmarks, reliability }) {
    if (!Number.isFinite(timestamp) || !context || !(width > 0) || !(height > 0)) return null;
    if (timestampOfPrevious !== null &&
        (timestamp <= timestampOfPrevious || timestamp - timestampOfPrevious > MAX_FRAME_GAP_MS)) reset();

    const observations = sides.map(side => {
      const foot = readFoot(landmarks, side, width, height);
      const active = (tracks.get(side.name) ?? []).filter(track => timestamp - track.start <= MAX_TRACK_AGE_MS);
      return { side, foot, active };
    });
    const points = observations.flatMap(({ foot, active }) =>
      [...(foot ? [foot.ankle, foot.toe] : []), ...active.flatMap(track => [track.ankle, track.toe])]);
    if (!points.length) {
      reset();
      return null;
    }

    const margin = Math.max(...observations.flatMap(({ foot, active }) =>
      [...(foot ? [4 * foot.patchRadius + foot.searchRadius] : []),
        ...active.map(track => 4 * track.patchRadius + track.searchRadius)]));
    const current = captureRegion(context, points, margin + 3, width, height);
    if (!current) {
      reset();
      return null;
    }

    const overrides = {};
    const matches = new Map();
    for (const { side, foot, active } of observations) {
      const following = previousRegion ? active.flatMap(track => {
        const ankle = followPatch(previousRegion, current, track.ankle, track.patchRadius, track.searchRadius, matches);
        const toe = ankle && followPatch(previousRegion, current, track.toe, track.patchRadius, track.searchRadius, matches);
        return toe ? [{ ...track, ankle, toe }] : [];
      }) : [];
      if (foot && reliability?.[side.name] !== false) {
        const other = SIDES.find(item => item.name !== side.name);
        const oppositeToe = readPoint(landmarks?.[other.toe], width, height);
        const ankle = refineAnkle(following, foot, oppositeToe);
        if (ankle) overrides[side.name] = ankle;
        following.push({ ...foot, originAnkle: foot.ankle, start: timestamp });
      }
      tracks.set(side.name, following.slice(-MAX_TRACKS));
    }
    previousRegion = current;
    timestampOfPrevious = timestamp;
    return Object.keys(overrides).length ? overrides : null;
  }

  return { update, reset };
}
