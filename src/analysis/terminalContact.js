import { LM } from './constants.js';
import { captureFootPatchRegion, followPatchCenter } from './footAngleRefinement.js';
import { isVideoContactObservation } from './videoContacts.js';

const FEET = {
  left_heel_strike: [LM.LEFT_ANKLE, LM.LEFT_HEEL, LM.LEFT_FOOT_INDEX],
  right_heel_strike: [LM.RIGHT_ANKLE, LM.RIGHT_HEEL, LM.RIGHT_FOOT_INDEX]
};
const SEARCH_FRAMES = 4;
const SUPPORT_FRAMES = 3;
const MAX_SAMPLE_GAP_MS = 60;
const MARGIN_PX = 44;
const PATCH_RADIUS_PX = 4;
const SEARCH_RADIUS_PX = 25;
const PRECEDING = [-3, -2, -1];
const FOLLOWING = [2, 3];

function imagePoint(landmark, width, height) {
  if (!Number.isFinite(landmark?.x) || !Number.isFinite(landmark.y) ||
      landmark.x < 0 || landmark.x > 1 || landmark.y < 0 || landmark.y > 1 ||
      (landmark.visibility ?? 1) < 0.5 || (landmark.presence ?? 1) < 0.5) return null;
  return { x: landmark.x * width, y: landmark.y * height };
}

function describe(frame, [ankle, heel, toe], width, height) {
  const points = [ankle, heel, toe].map(index => imagePoint(frame.landmarks[index], width, height));
  if (points.some(point => point === null)) return null;
  const [leftShoulder, rightShoulder, leftHip, rightHip] =
    [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP]
      .map(index => imagePoint(frame.landmarks[index], width, height));
  const scale = Math.hypot(
    leftShoulder.x + rightShoulder.x - leftHip.x - rightHip.x,
    leftShoulder.y + rightShoulder.y - leftHip.y - rightHip.y
  ) / 2;
  return { timestamp: frame.timestamp, points, scale };
}

/** Plan one brief source-pixel check for the last contact of a frontal approach. */
export function planTerminalContactReview(frames, event, { canvasWidth, canvasHeight } = {}) {
  const foot = Object.hasOwn(FEET, event?.type) ? FEET[event.type] : null;
  if (!foot || !Number.isFinite(event.timestamp) || !(canvasWidth > 0 && canvasHeight > 0)) return null;
  const terminalIndex = frames.findIndex(frame => frame.timestamp === event.timestamp);
  const startIndex = terminalIndex - SEARCH_FRAMES - SUPPORT_FRAMES;
  const endIndex = terminalIndex + SUPPORT_FRAMES;
  if (startIndex < 0 || endIndex >= frames.length) return null;
  const window = frames.slice(startIndex, endIndex + 1);
  if (!window.every((frame, index) => {
    if (frame.contactUsable !== true || !isVideoContactObservation(frame, 'frontal')) return false;
    if (index === 0) return true;
    const gap = frame.timestamp - window[index - 1].timestamp;
    return gap > 0 && gap <= MAX_SAMPLE_GAP_MS;
  })) return null;
  const samples = window.map(frame => describe(frame, foot, canvasWidth, canvasHeight));
  if (samples.some(sample => !sample || sample.scale < 1)) return null;

  const points = samples.flatMap(sample => sample.points);
  const x = Math.max(0, Math.floor(Math.min(...points.map(point => point.x)) - MARGIN_PX));
  const y = Math.max(0, Math.floor(Math.min(...points.map(point => point.y)) - MARGIN_PX));
  const right = Math.min(canvasWidth, Math.ceil(Math.max(...points.map(point => point.x)) + MARGIN_PX));
  const bottom = Math.min(canvasHeight, Math.ceil(Math.max(...points.map(point => point.y)) + MARGIN_PX));
  return {
    startIndex, endIndex, samples, timestamp: event.timestamp,
    crop: { x, y, width: right - x, height: bottom - y }
  };
}

/** Capture pre-overlay canvas luma for one of the planned source frames. */
export function captureTerminalContactRegion(context, plan) {
  return captureFootPatchRegion(context, plan.crop);
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function patchMotion(regions, samples, index, offset, center) {
  const oppositeIndex = index + offset;
  const samplePeriod = Math.abs(samples[oppositeIndex].timestamp - samples[index].timestamp) * 0.03;
  const vectors = [];
  for (const dx of [-3, 0, 3]) {
    for (const dy of [-3, 0, 3]) {
      const start = { x: center.x + dx, y: center.y + dy };
      const match = followPatchCenter(regions[index], regions[oppositeIndex], start, PATCH_RADIUS_PX, SEARCH_RADIUS_PX);
      if (match) vectors.push({
        speed: Math.hypot(match.x - start.x, match.y - start.y) / samplePeriod,
        forward: Math.sign(offset) * (match.y - start.y) / samplePeriod
      });
    }
  }
  if (vectors.length < 3) return null;
  return {
    speed: median(vectors.map(vector => vector.speed)),
    forward: median(vectors.map(vector => vector.forward))
  };
}

function visiblePlant(regions, samples, index) {
  const { points: [, heel, toe], scale } = samples[index];
  // Sample the heel and mid-shoe. The toe tip can be too close to the frame
  // edge even where both of these patches contain matched shoe texture.
  return [0.15, 0.4].every(ratio => {
    const center = { x: heel.x + ratio * (toe.x - heel.x), y: heel.y + ratio * (toe.y - heel.y) };
    const before = PRECEDING.map(offset => patchMotion(regions, samples, index, offset, center)).filter(Boolean);
    const after = FOLLOWING.map(offset => patchMotion(regions, samples, index, offset, center)).filter(Boolean);
    if (before.length < 2 || after.length !== FOLLOWING.length) return false;
    const approach = median(before.map(motion => motion.forward));
    const initial = median(before.map(motion => motion.speed));
    const settled = Math.max(...after.map(motion => motion.speed));
    return approach >= Math.max(0.55, 0.010 * scale) &&
      settled <= Math.min(0.6 * initial, Math.max(1, 0.034 * scale));
  });
}

/** Keep the original time unless both shoe patches support an earlier sample. */
export function estimateTerminalContactTime(plan, regions) {
  const { timestamp, samples } = plan;
  if (regions.length !== samples.length || regions.some(region => !region)) return timestamp;
  const current = samples.length - SUPPORT_FRAMES - 1;
  if (visiblePlant(regions, samples, current)) return timestamp;
  // A one-sample change at this cadence is smaller than the review tolerance.
  for (let i = current - SEARCH_FRAMES; i <= current - 2; i++) {
    if (visiblePlant(regions, samples, i)) return samples[i].timestamp;
  }
  return timestamp;
}
