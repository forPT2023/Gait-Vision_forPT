import { LM } from './constants.js';
import { isVideoContactObservation } from './videoContacts.js';

const MIN_INITIAL_GAP_MS = 350;
const MAX_PREFIX_MS = 1200;
const MAX_SAMPLE_GAP_MS = 60;
const OVERLAP_FRAMES = 6;
const MIN_OVERLAP_MATCHES = 4;
const CENTER_CROP = Object.freeze({ x: 0.25, y: 0, w: 0.5, h: 1 });
const SHOULDERS = [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER];
const HIPS = [LM.LEFT_HIP, LM.RIGHT_HIP];
const FEET = [LM.LEFT_ANKLE, LM.RIGHT_ANKLE, LM.LEFT_HEEL, LM.RIGHT_HEEL];
const ANCHORS = [...SHOULDERS, ...HIPS, ...FEET];
const MIN_DEPTH_LEAD_METERS = 0.04;
const SUPPORT_WINDOW_MS = 140;

function canvasAspect({ canvasWidth, canvasHeight } = {}) {
  if (!(Number.isFinite(canvasWidth) && Number.isFinite(canvasHeight) &&
      canvasWidth > 0 && canvasHeight > 0)) return null;
  return canvasWidth / canvasHeight;
}

function contactUsable(frame) {
  return frame?.contactUsable === true && isVideoContactObservation(frame, 'frontal');
}

function point(landmarks, index, aspect) {
  return { x: landmarks[index].x * aspect, y: landmarks[index].y };
}

function midpoint(landmarks, [left, right], aspect) {
  return {
    x: (landmarks[left].x + landmarks[right].x) * aspect / 2,
    y: (landmarks[left].y + landmarks[right].y) / 2
  };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function body(frame, aspect) {
  const shoulders = midpoint(frame.landmarks, SHOULDERS, aspect);
  const hips = midpoint(frame.landmarks, HIPS, aspect);
  return { shoulders, hips, scale: distance(shoulders, hips) };
}

function matchBody(a, b, aspect) {
  const first = body(a, aspect);
  const second = body(b, aspect);
  const ratio = second.scale / first.scale;
  return first.scale >= 0.01 && ratio >= 2 / 3 && ratio <= 1.5 &&
    distance(first.shoulders, second.shoulders) <= 0.35 * first.scale &&
    distance(first.hips, second.hips) <= 0.35 * first.scale;
}

function matchesOverlap(a, b, aspect) {
  if (!contactUsable(a) || !contactUsable(b) || !matchBody(a, b, aspect)) return false;
  const scale = body(a, aspect).scale;
  return FEET.every(index => distance(point(a.landmarks, index, aspect),
    point(b.landmarks, index, aspect)) <= 0.45 * scale);
}

function nextSample(a, b) {
  return b.timestamp > a.timestamp && b.timestamp - a.timestamp <= MAX_SAMPLE_GAP_MS;
}

/**
 * A bounded second pass can recover an initially obscured track in a frontal
 * video. The caller limits this to an explicitly front-facing capture.
 */
export function planInitialContactRecovery(frames, {
  canvasWidth, canvasHeight, warmupFrames = 3
} = {}) {
  const aspect = canvasAspect({ canvasWidth, canvasHeight });
  if (!aspect || !Number.isInteger(warmupFrames) || warmupFrames < 0 ||
      !Number.isFinite(frames[warmupFrames]?.timestamp)) return null;
  const firstUsableIndex = frames.findIndex((frame, index) => index >= warmupFrames && contactUsable(frame));
  if (firstUsableIndex < 0) return null;
  const firstUsable = frames[firstUsableIndex];
  if (firstUsable.timestamp - frames[warmupFrames].timestamp < MIN_INITIAL_GAP_MS ||
      firstUsable.timestamp - frames[0].timestamp > MAX_PREFIX_MS) return null;
  const endIndex = firstUsableIndex + OVERLAP_FRAMES - 1;
  if (endIndex >= frames.length) return null;
  const overlap = frames.slice(firstUsableIndex, endIndex + 1);
  if (!overlap.every((frame, index) => contactUsable(frame) &&
      (index === 0 || nextSample(overlap[index - 1], frame)) &&
      ANCHORS.every(anchor => {
        const x = frame.landmarks[anchor].x;
        return x >= CENTER_CROP.x + 0.05 && x <= CENTER_CROP.x + CENTER_CROP.w - 0.05;
      }))) return null;
  return { firstUsableIndex, endIndex, warmupFrames, crop: CENTER_CROP };
}

/**
 * Match retry observations to original sample times. Recover only the
 * uninterrupted prefix that connects to the verified same-subject overlap.
 * The supplied crop landmarks already use original canvas coordinates.
 */
export function mergeInitialContactRecovery(frames, retriedFrames, plan, {
  canvasWidth, canvasHeight
} = {}) {
  const unchanged = { frames, recoveredIndices: [] };
  const aspect = canvasAspect({ canvasWidth, canvasHeight });
  if (!aspect || !plan) return unchanged;
  const { firstUsableIndex, endIndex, warmupFrames } = plan;
  const byTimestamp = new Map(retriedFrames.map(frame => [frame.timestamp, frame]));
  if (byTimestamp.size !== retriedFrames.length || !frames[endIndex]) return unchanged;
  const overlap = frames.slice(firstUsableIndex, endIndex + 1);
  const same = overlap.filter(frame => matchesOverlap(frame,
    byTimestamp.get(frame.timestamp), aspect));
  const firstOriginal = frames[firstUsableIndex];
  if (same.length < MIN_OVERLAP_MATCHES || same[0] !== firstOriginal) return unchanged;

  const recoveredIndices = [];
  for (let index = firstUsableIndex - 1; index >= warmupFrames; index--) {
    const retried = byTimestamp.get(frames[index].timestamp);
    const after = byTimestamp.get(frames[index + 1].timestamp);
    if (contactUsable(frames[index]) || !contactUsable(retried) ||
        !nextSample(retried, after) || !matchBody(retried, after, aspect)) break;
    recoveredIndices.push(index);
  }
  if (recoveredIndices.length === 0) return unchanged;
  recoveredIndices.reverse();
  const combined = frames.slice();
  for (const index of recoveredIndices) {
    const { landmarks, worldLandmarks, reliability } = byTimestamp.get(frames[index].timestamp);
    combined[index] = { ...frames[index], landmarks, worldLandmarks, reliability, contactUsable: true };
  }
  return { frames: combined, recoveredIndices };
}

function depth(point) {
  return Number.isFinite(point?.z) && (point.visibility ?? 1) >= 0.5 &&
    (point.presence ?? 1) >= 0.5 ? point.z : null;
}

/**
 * Retry-only projected contacts need corroborating foot order. A strong
 * first-pose transient or weak depth separation can otherwise look planted.
 */
export function supportsRecoveredInitialContact(event, { frames, recoveredIndices }, {
  canvasWidth, canvasHeight
} = {}) {
  const left = event?.type === 'left_heel_strike';
  if (!left && event?.type !== 'right_heel_strike') return false;
  const aspect = canvasAspect({ canvasWidth, canvasHeight });
  if (!aspect) return false;
  const index = recoveredIndices.find(i => frames[i].timestamp === event.timestamp);
  if (index == null) return false;
  const side = left ? LM.LEFT_HEEL : LM.RIGHT_HEEL;
  const other = left ? LM.RIGHT_HEEL : LM.LEFT_HEEL;
  const candidate = frames[index];
  const imageLead = candidate.landmarks[side].y - candidate.landmarks[other].y;
  if (imageLead < 0.03 * body(candidate, aspect).scale) return false;

  let supportive = 0;
  let observed = 0;
  for (let i = index; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.timestamp - event.timestamp > SUPPORT_WINDOW_MS || !contactUsable(frame) ||
        (i > index && !nextSample(frames[i - 1], frame))) break;
    const sideDepth = depth(frame.worldLandmarks?.[side]);
    const otherDepth = depth(frame.worldLandmarks?.[other]);
    if (sideDepth === null || otherDepth === null) continue;
    observed++;
    if (otherDepth - sideDepth >= MIN_DEPTH_LEAD_METERS) supportive++;
  }
  return observed >= 3 && supportive >= 3 && supportive > observed / 2;
}
