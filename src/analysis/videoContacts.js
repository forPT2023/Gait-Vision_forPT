import { LM } from './constants.js';
import { deriveGaitQuality, MAX_OBSERVATION_GAP_MS } from './gaitQuality.js';

const SIDES = ['left', 'right'];
const FOOT_POINTS = {
  left: { ankle: LM.LEFT_ANKLE, heel: LM.LEFT_HEEL },
  right: { ankle: LM.RIGHT_ANKLE, heel: LM.RIGHT_HEEL }
};
const TOE_POINTS = { left: LM.LEFT_FOOT_INDEX, right: LM.RIGHT_FOOT_INDEX };
const TORSO_POINTS = [LM.LEFT_HIP, LM.RIGHT_HIP, LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER];
const CONTACT_POINTS = [...TORSO_POINTS, ...SIDES.flatMap(side => Object.values(FOOT_POINTS[side]))];
const SEARCH_MS = 260;
const GROUND_SAMPLE_MS = 145;
const GROUND_LANE_MARGIN = 0.30;
const REPEATED_CONTACT_MS = 480;
const AMBIGUOUS_CONTACT_MS = 200;
const COINCIDENT_CONTACT_MS = 45;
// Resolve the approach and settling around a candidate on multiple source
// observations. At sparser sampling missed contacts can look like slow steps.
const MAX_TYPICAL_SAMPLE_MS = 60;
const MAX_CANDIDATE_SAMPLE_MS = 120;

function timestampOf(frame) {
  return frame?.mpTimestamp ?? frame?.timestamp;
}

function visible(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
    (point.visibility ?? 1) >= 0.5 && (point.presence ?? 1) >= 0.5;
}

function visibleInImage(point) {
  return visible(point) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

export function isVideoContactObservation(frame, plane) {
  const usable = Number.isFinite(timestampOf(frame)) && frame.contactUsable !== false &&
    frame.observation?.contactUsable !== false &&
    CONTACT_POINTS.every(index => visibleInImage(frame.landmarks?.[index]));
  if (!usable || plane !== 'frontal') return usable;

  // A temporarily inverted estimate cannot supply frontal walking contacts.
  const [lh, rh, ls, rs] = TORSO_POINTS.map(index => frame.landmarks[index]);
  return lh.y + rh.y > ls.y + rs.y;
}

function describeFoot(image, world, { ankle, heel }, toeIndex) {
  const h = image[heel];
  const a = image[ankle];
  const toe = image[toeIndex];
  return {
    heelY: h.y,
    toe: visibleInImage(toe) ? { x: toe.x, y: toe.y } : null,
    x: (2 * h.x + a.x) / 3,
    y: (4 * h.y + a.y) / 5,
    depth: visible(world?.[heel]) && Number.isFinite(world[heel].z) ? world[heel].z : null
  };
}

function collectSegments(frames, aspect, plane) {
  const segments = [];
  let samples = [];
  const toePoints = plane === 'frontal' ? TOE_POINTS : {};
  for (const frame of frames) {
    const time = timestampOf(frame);
    const previous = samples.at(-1)?.time;
    const observed = isVideoContactObservation(frame, plane);
    if (observed && time === previous) continue;
    if (!observed || time < previous || time - previous > MAX_OBSERVATION_GAP_MS) {
      if (samples.length) segments.push(samples);
      samples = [];
    }
    if (!observed) continue;

    const image = frame.landmarks;
    const [lh, rh, ls, rs] = TORSO_POINTS.map(index => image[index]);
    const hipX = (lh.x + rh.x) * aspect / 2;
    const torsoX = hipX - (ls.x + rs.x) * aspect / 2;
    const torsoY = (lh.y + rh.y - ls.y - rs.y) / 2;
    const torsoSize = Math.hypot(torsoX, torsoY);
    if (torsoSize < 0.01) {
      if (samples.length) segments.push(samples);
      samples = [];
      continue;
    }
    samples.push({
      time, hipX, torsoSize, torsoX, torsoY, reliability: frame.reliability,
      left: describeFoot(image, frame.worldLandmarks, FOOT_POINTS.left, toePoints.left),
      right: describeFoot(image, frame.worldLandmarks, FOOT_POINTS.right, toePoints.right)
    });
  }
  if (samples.length) segments.push(samples);
  return segments;
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2;
}

function netMotion(samples, property) {
  const count = Math.min(5, Math.floor(samples.length / 3));
  return median(samples.slice(-count).map(sample => sample[property])) -
    median(samples.slice(0, count).map(sample => sample[property]));
}

function suppressNearbyCandidates(candidates) {
  const strongestFirst = candidates.slice().sort((a, b) => b.strength - a.strength);
  const kept = [];
  for (const candidate of strongestFirst) {
    const ambiguous = candidates.some(other => candidate.type !== other.type &&
      Math.abs(candidate.timestamp - other.timestamp) < COINCIDENT_CONTACT_MS &&
      other.strength >= 0.9 * candidate.strength);
    if (ambiguous) continue;
    if (kept.some(other => Math.abs(candidate.timestamp - other.timestamp) <
      (candidate.type === other.type ? REPEATED_CONTACT_MS : AMBIGUOUS_CONTACT_MS))) continue;
    kept.push(candidate);
  }
  return kept.sort((a, b) => a.timestamp - b.timestamp).map(({ type, timestamp }) => ({ type, timestamp }));
}

function closestFoot(sample, foot, aspect) {
  const distance = peer => Math.abs(peer.x - foot.x) * aspect + Math.abs(peer.y - foot.y);
  return distance(sample.left) <= distance(sample.right) ? sample.left : sample.right;
}

function learnProjectedGround(samples, aspect, bodySize, nearSide) {
  if (!SIDES.includes(nearSide)) return null;
  const stationary = [];
  for (let i = 1; i < samples.length - 1; i++) {
    const sample = samples[i];
    const before = samples[i - 1];
    const after = samples[i + 1];
    for (const side of SIDES) {
      const foot = sample[side];
      const stationaryIn = other => {
        const matched = closestFoot(other, foot, aspect);
        const allowance = Math.abs(other.time - sample.time) * bodySize / 33;
        return Math.abs(matched.x - foot.x) * aspect <= 0.09 * allowance &&
          Math.abs(matched.y - foot.y) <= 0.065 * bodySize;
      };
      if (stationaryIn(before) && stationaryIn(after)) {
        const reliability = sample.reliability;
        const original = !reliability ||
          (reliability.orientation === 'original' && reliability[side] === true);
        stationary.push({ ...foot, side, original });
      }
    }
  }
  if (stationary.length < 12) return null;
  const ordered = stationary.sort((a, b) => a.x - b.x);
  const count = Math.floor(ordered.length / 3);
  const first = ordered.slice(0, count);
  const last = ordered.slice(-count);
  const dx = median(last.map(foot => foot.x)) - median(first.map(foot => foot.x));
  if (dx * aspect < 0.30 * bodySize) return null;
  const slope = (median(last.map(foot => foot.y)) - median(first.map(foot => foot.y))) / dx;
  const residual = foot => foot.y - slope * foot.x;
  const levels = stationary.map(residual).sort((a, b) => a - b);
  let upper = levels.slice(0, Math.floor(levels.length / 2));
  let lower = levels.slice(upper.length);
  let cut;
  for (let i = 0; i < 4; i++) {
    if (upper.length < 4 || lower.length < 4) return null;
    cut = (median(upper) + median(lower)) / 2;
    upper = levels.filter(value => value < cut);
    lower = levels.filter(value => value >= cut);
  }
  if (upper.length < 4 || lower.length < 4) return null;
  const separation = median(lower) - median(upper);
  if (separation < 0.045 * bodySize) return null;

  // Calibrate the lane identities from unremapped limbs. Counting the same
  // assignments that the lanes are meant to check can hide a tracking swap.
  // Both lanes need evidence from separate planting locations. A footprint
  // between the lanes cannot identify a side during calibration either.
  const matchesLane = (side, isLower) => {
    const clearFeet = stationary.filter(foot => foot.side === side && foot.original &&
      Math.abs(residual(foot) - cut) >= GROUND_LANE_MARGIN * separation);
    const agrees = clearFeet.filter(foot => (residual(foot) >= cut) === isLower);
    if (agrees.length < 4 || agrees.length / clearFeet.length < 0.60) return false;
    return (agrees.at(-1).x - agrees[0].x) * aspect >= 0.30 * bodySize;
  };
  const farSide = nearSide === 'left' ? 'right' : 'left';
  if (matchesLane(nearSide, true) && matchesLane(farSide, false)) {
    return { residual, cut, separation, nearSide };
  }
  return matchesLane(nearSide, false) && matchesLane(farSide, true) ? { cameraConflict: true } : null;
}

function supportSide(samples, i, aspect, bodySize, labeledSide, ground) {
  const sample = samples[i];
  const foot = sample[labeledSide];
  const levels = [];
  const follow = [];
  const settled = [];
  let originalObservations = 0;
  let lastSettledTime = sample.time;
  let lastSettledFoot = foot;
  const hasTrackedSide = sample.reliability?.[labeledSide] === true;
  for (let j = i; j < samples.length && samples[j].time - sample.time <= 2 * GROUND_SAMPLE_MS; j++) {
    const current = samples[j];
    const elapsed = current.time - sample.time;
    const match = closestFoot(current, foot, aspect);
    const displacement = Math.abs(match.x - foot.x) * aspect / bodySize;
    const level = ground.residual(match);
    if (elapsed <= GROUND_SAMPLE_MS) {
      if (displacement <= 0.13) levels.push(level);
      if (displacement <= 0.24) {
        follow.push(level);
        if (match === current[labeledSide] && current.reliability?.[labeledSide] === true &&
            current.reliability.orientation === 'original') originalObservations++;
      }
    }

    // Confirm the same nearly stationary shoe while the sole settles. Stop
    // using this continuation if too much movement or missing data breaks it.
    const gap = current.time - lastSettledTime;
    if (gap > GROUND_SAMPLE_MS / 2) {
      if (elapsed > GROUND_SAMPLE_MS) break;
      continue;
    }
    const continuation = closestFoot(current, lastSettledFoot, aspect);
    if (Math.abs(continuation.x - foot.x) * aspect <= 0.24 * bodySize &&
        Math.abs(continuation.x - lastSettledFoot.x) * aspect <= 0.09 * bodySize * (gap / 33) &&
        Math.abs(continuation.y - lastSettledFoot.y) <= 0.14 * bodySize) {
      if (elapsed > GROUND_SAMPLE_MS) settled.push(ground.residual(continuation));
      lastSettledTime = current.time;
      lastSettledFoot = continuation;
    }
  }
  if (levels.length < 2 && (!hasTrackedSide || follow.length < 2)) return null;
  const level = median(levels.length >= 2 ? levels : follow);
  let lane = (level - ground.cut) / ground.separation;
  // A rolling shoe can briefly project between the two rails. Seek corroboration
  // from unremapped anatomy or the later, still-continuous support position.
  if (Math.abs(lane) < GROUND_LANE_MARGIN) {
    if (hasTrackedSide && originalObservations >= 2) return labeledSide;
    if (settled.length < 2) return null;
    lane = (median(settled) - ground.cut) / ground.separation;
    if (Math.abs(lane) < GROUND_LANE_MARGIN) return null;
  }
  if (lane >= 0) return ground.nearSide;
  return ground.nearSide === 'left' ? 'right' : 'left';
}

const SAGITTAL_POST_PEAK_MS = 55;

function peakCandidates(samples, signal) {
  const candidates = [];
  for (let i = 1; i < samples.length - 2; i++) {
    const current = signal[i];
    const time = samples[i].time;
    if (current < 0.16 || current <= signal[i - 1] || current < signal[i + 1] ||
        time - samples[i - 1].time > MAX_CANDIDATE_SAMPLE_MS ||
        samples[i + 1].time - time > MAX_CANDIDATE_SAMPLE_MS) continue;

    // Observe the initial retreat of the foot relative to the pelvis. A sole
    // later frame near the end of a clip can make a swing peak look planted.
    let afterIndex = i + 2;
    while (afterIndex < samples.length && samples[afterIndex].time - time < SAGITTAL_POST_PEAK_MS) {
      afterIndex++;
    }
    if (afterIndex === samples.length || samples[afterIndex].time - time > MAX_CANDIDATE_SAMPLE_MS) continue;
    let rise = 0;
    let fall = 0;
    for (let j = i - 1; j >= 0 && time - samples[j].time <= SEARCH_MS; j--) {
      rise = Math.max(rise, current - signal[j]);
    }
    for (let j = i + 1; j < samples.length && samples[j].time - time <= SEARCH_MS; j++) {
      fall = Math.max(fall, current - signal[j]);
    }
    if (Math.min(rise, fall) >= 0.16) candidates.push({ i, strength: current + Math.min(rise, fall) });
  }
  return candidates;
}

function sagittalCandidates(samples, aspect, bodySize, cameraNearSide) {
  // A stationary camera needs visible, consistent lateral progression to tell
  // front from back. Keep uncertain in-place or panning clips editable by hand.
  const displacement = netMotion(samples, 'hipX');
  if (Math.abs(displacement) < 0.30 * bodySize) return [];
  const direction = Math.sign(displacement);
  const lead = samples.map(sample => Object.fromEntries(SIDES.map(side => [
    side, direction * (sample[side].x * aspect - sample.hipX) / sample.torsoSize
  ])));
  // Heel progression relative to the pelvis adapts the established kinematic
  // extremum method (Zeni et al., DOI: 10.1016/j.gaitpost.2007.07.007).
  const ground = learnProjectedGround(samples, aspect, bodySize, cameraNearSide);
  if (ground?.cameraConflict) return [];
  if (ground) {
    const leaders = lead.map(pair => pair.left >= pair.right ? 'left' : 'right');
    const signal = lead.map((pair, i) => pair[leaders[i]]);
    return peakCandidates(samples, signal).flatMap(({ i, strength }) => {
      const sample = samples[i];
      if (Math.abs(sample.left.y - sample.right.y) > 0.40 * sample.torsoSize) return [];
      const side = supportSide(samples, i, aspect, bodySize, leaders[i], ground);
      return side ? [{ type: `${side}_heel_strike`, timestamp: sample.time, strength }] : [];
    });
  }

  return SIDES.flatMap(side => {
    const opposite = side === 'left' ? 'right' : 'left';
    const signal = lead.map(pair => pair[side]);
    return peakCandidates(samples, signal).flatMap(({ i, strength }) => {
      const sample = samples[i];
      if (sample.reliability?.[side] === false || signal[i] - lead[i][opposite] < 0.08 ||
          Math.abs(sample[side].y - sample[opposite].y) > 0.40 * sample.torsoSize) return [];
      return [{ type: `${side}_heel_strike`, timestamp: sample.time, strength }];
    });
  });
}

// A slowing foot near its projected support position provides an optical
// contact cue. Use observations on both sides of that transition.
const FRONTAL_MOTION_WINDOW_MS = 55;
const FRONTAL_SUPPORT_MARGIN = 0.08;
const FRONTAL_MIN_DECELERATION = 0.25;
const FRONTAL_MAX_RETAINED_SPEED = 0.6;

function projectedFootVelocity(from, to, side, aspect, torsoSize) {
  const scale = 1000 / ((to.time - from.time) * torsoSize);
  return {
    x: (to[side].x - from[side].x) * aspect * scale,
    y: (to[side].y - from[side].y) * scale
  };
}

function slowsAtSupport(before, after) {
  return before - after >= FRONTAL_MIN_DECELERATION && after <= FRONTAL_MAX_RETAINED_SPEED * before;
}

function oppositeProjectionSpike(samples, index, direction, side) {
  // A single projected jump that reverses direction can create an artificial
  // separation peak when the other foot otherwise appears to have settled.
  const sample = samples[index];
  const before = samples[index - 1];
  const after = samples[index + 1];
  if (!before || !after || Math.max(sample.time - before.time, after.time - sample.time) > MAX_TYPICAL_SAMPLE_MS) return false;
  const opposite = side === 'left' ? 'right' : 'left';
  const beforeY = direction * (before[opposite].y - sample[opposite].y);
  const afterY = direction * (after[opposite].y - sample[opposite].y);
  if (Math.min(beforeY, afterY) <= 0) return false;
  const elapsed = (sample.time - before.time) / (after.time - before.time);
  const residual = (1 - elapsed) * beforeY + elapsed * afterY;
  return residual > 2 * FRONTAL_SUPPORT_MARGIN * sample.torsoSize;
}

function motionWindow(samples, index, end) {
  const time = samples[index].time;
  let before = index - 2;
  while (before >= 0 && time - samples[before].time < FRONTAL_MOTION_WINDOW_MS) before--;
  let after = index + 2;
  while (after <= end && samples[after].time - time < FRONTAL_MOTION_WINDOW_MS) after++;
  if (before < 0 || after > end || time - samples[before].time > MAX_CANDIDATE_SAMPLE_MS ||
      samples[after].time - time > MAX_CANDIDATE_SAMPLE_MS) return null;
  return [before, after];
}

function plantedFootIndex(samples, signal, start, peakIndex, end, direction, side, aspect) {
  // Relative separation identifies a possible support phase. Estimate its
  // projected ground position from the leading foot itself, using the upper
  // quartile rather than an extreme or the opposite foot's swing crest.
  const leadingFootPositions = [];
  for (let i = start; i <= end; i++) {
    if (signal[i] >= 0.25 * signal[peakIndex]) leadingFootPositions.push(direction * samples[i][side].y);
  }
  leadingFootPositions.sort((a, b) => a - b);
  const supportLevel = leadingFootPositions[Math.floor(0.75 * (leadingFootPositions.length - 1))];
  const referenceAtPeak = median(samples.slice(peakIndex, Math.min(peakIndex + 3, end + 1))
    .map(sample => sample[side].y));
  let localFootContact = null;
  let initialContact = null;
  let sustainedCrestContact = null;
  for (let i = start + 1; i < end; i++) {
    if (signal[i] < Math.max(0.03, 0.17 * signal[peakIndex])) continue;
    const candidate = samples[i];
    const window = motionWindow(samples, i, end);
    if (!window) continue;
    const [beforeIndex, afterIndex] = window;
    const before = samples[beforeIndex];
    const after = samples[afterIndex];

    const preceding = projectedFootVelocity(before, candidate, side, aspect, candidate.torsoSize);
    const approachRate = direction * preceding.y;
    if (approachRate < FRONTAL_MIN_DECELERATION) continue;
    const agreesAtPeak = i <= peakIndex &&
      Math.abs(candidate[side].y - referenceAtPeak) <= FRONTAL_SUPPORT_MARGIN * candidate.torsoSize &&
      direction * (samples[peakIndex][side].y - samples[start][side].y) >= 0.025 * candidate.torsoSize;
    const firstFollowing = projectedFootVelocity(candidate, after, side, aspect, candidate.torsoSize);
    if (initialContact === null && agreesAtPeak && slowsAtSupport(approachRate, Math.abs(firstFollowing.y))) {
      if (!oppositeProjectionSpike(samples, i, direction, side)) return i;
      initialContact = i;
    }
    if (Math.abs(supportLevel - direction * candidate[side].y) > FRONTAL_SUPPORT_MARGIN * candidate.torsoSize) continue;

    const beforeSpeed = Math.hypot(preceding.x, preceding.y);
    let afterSpeed = 0;
    let afterVerticalSpeed = 0;
    for (let j = afterIndex; j <= end && samples[j].time - candidate.time <= MAX_CANDIDATE_SAMPLE_MS; j++) {
      const following = projectedFootVelocity(candidate, samples[j], side, aspect, candidate.torsoSize);
      afterSpeed = Math.max(afterSpeed, Math.hypot(following.x, following.y));
      afterVerticalSpeed = Math.max(afterVerticalSpeed, Math.abs(following.y));
    }
    if (slowsAtSupport(beforeSpeed, afterSpeed)) localFootContact ??= i;
    if (agreesAtPeak && slowsAtSupport(approachRate, afterVerticalSpeed)) sustainedCrestContact ??= i;
  }
  // With no conventional crest cue, sustained local settling can still
  // support a contact. Move an earlier estimate only to independent support
  // after an unstable opposite-foot projection.
  const sustainedContact = sustainedCrestContact ?? localFootContact;
  if (initialContact === null) return sustainedContact;
  if (sustainedContact !== null && sustainedContact > initialContact &&
      !oppositeProjectionSpike(samples, sustainedContact, direction, side)) return sustainedContact;
  return initialContact;
}

function supportCandidate(samples, signal, start, end, direction, side, aspect) {
  if (end - start < 2) return null;
  let peakIndex = start;
  for (let i = start + 1; i <= end; i++) {
    if (signal[i] > signal[peakIndex]) peakIndex = i;
  }
  const peak = signal[peakIndex];
  if (peak < 0.12 || signal[start] > 0.6 * peak) return null;

  const candidateIndex = plantedFootIndex(samples, signal, start, peakIndex, end, direction, side, aspect);
  if (candidateIndex === null) return null;

  const opposite = side === 'left' ? 'right' : 'left';
  const candidate = samples[candidateIndex];
  const after = samples[peakIndex];
  const depth = Number.isFinite(after[opposite].depth) && Number.isFinite(after[side].depth)
    ? direction * (after[opposite].depth - after[side].depth) : null;
  if (Number.isFinite(depth) && depth < -0.04) return null;

  return { type: `${side}_heel_strike`, timestamp: candidate.time, strength: peak };
}

// Receding footprints have weaker inter-foot separation and the model's depth
// may favor one limb consistently. Use projected position for laterality and
// corroborate it with heel and forefoot settling in the image.
const RECEDING_MIN_LEAD = 0.025;
const RECEDING_MIN_PHASE_PEAK = 0.04;
const RECEDING_MAX_SUPPORT_SPEED = 0.85;
const RECEDING_MIN_SUPPORT_MS = 2 * FRONTAL_MOTION_WINDOW_MS;
const RECEDING_MAX_TOE_DROP = 0.03;

function quantile(sorted, fraction) {
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (index - lower) * (sorted[Math.ceil(index)] - sorted[lower]);
}

function recedingLead(separation) {
  // Center the lead between its robust extrema to account for a persistent
  // image offset between the foot lanes. Median-of-three removes isolated jumps.
  const sorted = separation.slice().sort((a, b) => a - b);
  const midpoint = (quantile(sorted, 0.1) + quantile(sorted, 0.9)) / 2;
  return separation.map((value, i) => i === 0 || i === separation.length - 1
    ? value - midpoint : median(separation.slice(i - 1, i + 2)) - midpoint);
}

function recedingFootTravel(from, to, side, aspect, torsoSize) {
  const foot = from[side];
  const nextFoot = to[side];
  const heelDistance = Math.hypot((nextFoot.x - foot.x) * aspect, nextFoot.y - foot.y);
  const toeDistance = Math.hypot((nextFoot.toe.x - foot.toe.x) * aspect, nextFoot.toe.y - foot.toe.y);
  return (heelDistance + toeDistance) / (2 * torsoSize);
}

function recedingSupportCandidate(samples, signal, start, end, side, aspect) {
  if (end - start < 3) return null;
  let peak = signal[start];
  for (let i = start + 1; i <= end; i++) peak = Math.max(peak, signal[i]);
  if (peak < RECEDING_MIN_PHASE_PEAK) return null;

  let best = null;
  for (let i = start; i <= end; i++) {
    const sample = samples[i];
    if (signal[i] < RECEDING_MIN_LEAD || samples[end].time - sample.time < RECEDING_MIN_SUPPORT_MS) continue;
    const window = motionWindow(samples, i, end);
    if (!window) continue;
    const [before, after] = window;
    let settledThrough = after;
    while (samples[settledThrough].time - sample.time < RECEDING_MIN_SUPPORT_MS) settledThrough++;
    const observed = samples.slice(before, settledThrough + 1).every((frame, index, observations) =>
      frame[side].toe && (index === 0 || frame.time - observations[index - 1].time <= MAX_TYPICAL_SAMPLE_MS));
    if (!observed) continue;
    // In a receding view, a persistently lowered forefoot while the heel
    // slows is consistent with toe-down swing rather than settled support.
    const toeDrop = median(samples.slice(i, after + 1).map(frame =>
      (frame[side].toe.y - frame[side].heelY) / frame.torsoSize));
    if (toeDrop > RECEDING_MAX_TOE_DROP) continue;
    const remainsNearSupport = samples.slice(after, settledThrough + 1).every(frame =>
      recedingFootTravel(sample, frame, side, aspect, sample.torsoSize) <= FRONTAL_SUPPORT_MARGIN);
    if (!remainsNearSupport) continue;

    const incoming = 1000 * recedingFootTravel(samples[before], sample, side, aspect, sample.torsoSize) /
      (sample.time - samples[before].time);
    const outgoing = 1000 * recedingFootTravel(sample, samples[after], side, aspect, sample.torsoSize) /
      (samples[after].time - sample.time);
    if (outgoing > RECEDING_MAX_SUPPORT_SPEED || !slowsAtSupport(incoming, outgoing)) continue;
    const strength = (incoming - outgoing) / (outgoing + FRONTAL_MIN_DECELERATION) * Math.sqrt(signal[i] / peak);
    if (strength > (best?.strength ?? 0)) best = { type: `${side}_heel_strike`, timestamp: sample.time, strength };
  }
  return best;
}

function wellSupportedRecedingContacts(samples, candidates) {
  const events = suppressNearbyCandidates(candidates);
  const { intervals } = deriveGaitQuality({
    samples: samples.map(sample => ({ timestamp: sample.time, usable: true })),
    events, startMs: samples[0].time, endMs: samples.at(-1).time
  });

  // Require four alternating contacts in one bout before showing automatic
  // rear markers. Isolated pauses can resemble foot plants in this view.
  const supportedTimes = new Set();
  let start = 0;
  for (let end = 1; end <= intervals.length; end++) {
    if (end < intervals.length && intervals[end - 1].toMs === intervals[end].fromMs) continue;
    if (end - start >= 3) {
      supportedTimes.add(intervals[start].fromMs);
      for (let i = start; i < end; i++) supportedTimes.add(intervals[i].toMs);
    }
    start = end;
  }
  const confirmedSides = new Map(events.map(event => [event.timestamp, event.type]));
  return candidates.filter(candidate => supportedTimes.has(candidate.timestamp) &&
    confirmedSides.get(candidate.timestamp) === candidate.type);
}

function recedingCandidates(samples, separation, aspect) {
  // Express the inter-foot vector along the torso axis and normalize its
  // length by the torso. Rigid camera zoom, roll and pan cannot change it.
  const bodyRelativeLead = samples.map(({ left, right, torsoX, torsoY, torsoSize }) =>
    ((right.x - left.x) * aspect * torsoX + (right.y - left.y) * torsoY) / torsoSize ** 2)
    .sort((a, b) => a - b);
  if (quantile(bodyRelativeLead, 0.9) - quantile(bodyRelativeLead, 0.1) < RECEDING_MIN_PHASE_PEAK) return [];

  const lead = recedingLead(separation);
  const rawCandidates = SIDES.flatMap((side, index) => {
    const signal = index === 0 ? lead : lead.map(value => -value);
    const candidates = [];
    let start = 0;
    for (let i = 0; i <= samples.length; i++) {
      if (i < samples.length && signal[i] >= -0.02) continue;
      const candidate = recedingSupportCandidate(samples, signal, start, i - 1, side, aspect);
      if (candidate) candidates.push(candidate);
      start = i + 1;
    }
    return candidates;
  });
  return wellSupportedRecedingContacts(samples, rawCandidates);
}

function frontalCandidates(samples, bodySize, aspect) {
  // Apparent torso scale supplies the direction of travel along the optical
  // axis. Without measurable approach/recession, projected heel Y cannot
  // reliably separate the leading foot from the foot lifted in swing.
  const scaleChange = netMotion(samples, 'torsoSize');
  if (Math.abs(scaleChange) < 0.075 * bodySize) return [];
  const direction = Math.sign(scaleChange);
  const separation = samples.map(sample => direction * (sample.left.y - sample.right.y) / sample.torsoSize);
  if (direction < 0) return recedingCandidates(samples, separation, aspect);
  const candidates = [];
  for (const side of SIDES) {
    const sign = side === 'left' ? 1 : -1;
    const signal = separation.map(value => value * sign);
    let start = 0;
    for (let i = 1; i <= samples.length; i++) {
      if (i < samples.length && signal[i] >= -0.02) continue;
      const candidate = supportCandidate(samples, signal, start, i - 1, direction, side, aspect);
      if (candidate) candidates.push(candidate);
      start = i + 1;
    }
  }
  return candidates;
}

function omitUnconfirmedApproachEnd(events, samples) {
  if (events.length < 5 || netMotion(samples, 'torsoSize') <= 0) return events;
  const last = events.at(-1);
  const before = events.at(-2);
  const lastSample = samples.at(-1);
  const side = last.type === 'left_heel_strike' ? 'left' : 'right';
  if (lastSample.time - last.timestamp >= 2 * FRONTAL_MOTION_WINDOW_MS ||
      !(lastSample[side].toe?.y >= .975)) return events;

  // The selected range ends at the image edge, before the terminal shoe can
  // be followed through settling. Only reject a short outlier against this
  // foot's earlier intervals so sustained directional asymmetry is retained.
  const durations = [];
  for (let i = 1; i < events.length - 1; i++) {
    if (events[i].type === events[i - 1].type) return events;
    if (events[i].type === last.type) durations.push(events[i].timestamp - events[i - 1].timestamp);
  }
  if (last.type === before.type || !durations.length) return events;
  return (last.timestamp - before.timestamp) * 1.5 < median(durations) ? events.slice(0, -1) : events;
}

/**
 * Estimate initial-contact candidates from a completed video. All output times
 * are existing sample times in milliseconds. Missing observations, occlusion
 * and interruptions end each run; no phase or timestamp is filled in.
 */
export function detectVideoContacts(frames = [], {
  plane, canvasWidth, canvasHeight, cameraNearSide, sourceFps
} = {}) {
  if (plane !== 'frontal' && plane !== 'sagittal') return [];
  if (Number.isFinite(sourceFps) && sourceFps > 0 && 1000 / sourceFps > MAX_TYPICAL_SAMPLE_MS) return [];
  const hasCanvasSize = [canvasWidth, canvasHeight].every(value => Number.isFinite(value) && value > 0);
  const aspect = hasCanvasSize ? canvasWidth / canvasHeight : 1;
  return collectSegments(frames, aspect, plane).flatMap(samples => {
    if (samples.length < 5) return [];
    const sampleIntervals = samples.slice(1).map((sample, i) => sample.time - samples[i].time);
    if (median(sampleIntervals) > MAX_TYPICAL_SAMPLE_MS) return [];
    const bodySize = median(samples.map(sample => sample.torsoSize));
    const candidates = plane === 'sagittal'
      ? sagittalCandidates(samples, aspect, bodySize, cameraNearSide) : frontalCandidates(samples, bodySize, aspect);
    const events = suppressNearbyCandidates(candidates);
    return plane === 'frontal' ? omitUnconfirmedApproachEnd(events, samples) : events;
  });
}
