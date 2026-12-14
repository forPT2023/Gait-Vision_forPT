// These are signal-admission rules for this app, not clinical cutoffs.
export const MAX_OBSERVATION_GAP_MS = 250;
const MIN_STEP_INTERVAL_MS = 300;
const MIN_COVERAGE_RATIO = 0.5;
const MIN_CADENCE_INTERVALS = 2;
const MIN_SYMMETRY_INTERVALS_PER_DIRECTION = 2;
const MIN_CONTACT_AGREEMENT = 0.5;
const INTERRUPTION_RATIO = 3;

const STEP_SIDE = { left_heel_strike: 'left', right_heel_strike: 'right' };

function isObserved(sample) {
  return sample.usable === true;
}

function isContactObservable(sample) {
  return (sample.contactUsable ?? sample.usable) === true;
}

function normalizeSamples(samples, startMs, endMs) {
  const selected = samples
    .filter(sample => Number.isFinite(sample?.timestamp) &&
      (!Number.isFinite(startMs) || sample.timestamp >= startMs) &&
      (!Number.isFinite(endMs) || sample.timestamp <= endMs))
    .sort((a, b) => a.timestamp - b.timestamp);
  const unique = [];
  for (const sample of selected) {
    // A repeated processing attempt at the same media time is not another frame.
    if (unique.at(-1)?.timestamp === sample.timestamp) unique[unique.length - 1] = sample;
    else unique.push(sample);
  }
  return unique;
}

function buildSegments(samples, isUsable) {
  const segments = [];
  let open = null;
  for (const sample of samples) {
    if (!isUsable(sample)) {
      open = null;
      continue;
    }
    const time = sample.timestamp;
    if (!open || time - open.endMs > MAX_OBSERVATION_GAP_MS) {
      open = { id: segments.length, startMs: time, endMs: time };
      segments.push(open);
    } else {
      open.endMs = time;
    }
  }
  return segments;
}

export function segmentIncludesTimestamp(segments, time) {
  if (!Number.isFinite(time)) return false;
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const { startMs, endMs } = segments[mid];
    if (time < startMs) hi = mid - 1;
    else if (time > endMs) lo = mid + 1;
    else return true;
  }
  return false;
}

function findGaps(segments, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const gaps = [];
  let previousEnd = startMs;
  for (const segment of segments) {
    if (segment.startMs > previousEnd) gaps.push({ startMs: previousEnd, endMs: segment.startMs });
    previousEnd = segment.endMs;
  }
  if (endMs > previousEnd) gaps.push({ startMs: previousEnd, endMs });
  return gaps;
}

function measureCoverage(samples, observationSegments, startMs, endMs, nominalFps, isUsable = isObserved) {
  const expectedMs = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
    ? endMs - startMs : null;
  const observedMs = observationSegments.reduce((total, segment) => total + segment.endMs - segment.startMs, 0);
  const coverageRatio = expectedMs === null ? null : observedMs / expectedMs;
  const processedFrames = samples.length;
  let maxGapMs = null;
  let previous = Number.isFinite(startMs) ? startMs : samples[0]?.timestamp;
  for (const { timestamp } of samples) {
    if (Number.isFinite(previous)) maxGapMs = Math.max(maxGapMs ?? 0, timestamp - previous);
    previous = timestamp;
  }
  if (Number.isFinite(previous) && Number.isFinite(endMs)) {
    maxGapMs = Math.max(maxGapMs ?? 0, endMs - previous);
  }
  const longestUncoveredMs = expectedMs === null ? null
    : findGaps(observationSegments, startMs, endMs)
      .reduce((longest, gap) => Math.max(longest, gap.endMs - gap.startMs), 0);
  let reason = null;
  if (expectedMs === null) reason = 'unknown-duration';
  else if (!processedFrames) reason = 'no-frames';
  else if (coverageRatio < MIN_COVERAGE_RATIO) reason = 'insufficient-coverage';

  return {
    expectedMs, observedMs, coverageRatio, processedFrames,
    usableFrames: samples.filter(isUsable).length,
    expectedFrames: expectedMs !== null && Number.isFinite(nominalFps) && nominalFps > 0
      ? Math.round(expectedMs * nominalFps / 1000) : null,
    effectiveFps: expectedMs === null ? null : processedFrames * 1000 / expectedMs,
    maxGapMs, longestUncoveredMs, reason
  };
}

function median(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = ordered.length >> 1;
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function removeLikelyInterruptions(run) {
  return run.filter((interval, index) => {
    const neighbors = run.slice(Math.max(0, index - 4), index + 5).filter(peer => peer !== interval);
    const matchingDirection = neighbors.filter(peer => peer.toSide === interval.toSide);
    let baseline = median(matchingDirection.map(peer => peer.durationMs));

    // With only one observation in this direction, use the immediate flanks
    // only when they establish a pace on both sides of the interval.
    const before = run[index - 1]?.durationMs;
    const after = run[index + 1]?.durationMs;
    if (baseline === null && before && after && Math.max(before, after) <= 2 * Math.min(before, after)) {
      baseline = (before + after) / 2;
    }
    return baseline === null || interval.durationMs <= INTERRUPTION_RATIO * baseline;
  });
}

function candidateRuns(events, segments) {
  const ordered = events
    .filter(event => Number.isFinite(event?.timestamp) && Object.hasOwn(STEP_SIDE, event.type))
    .sort((a, b) => a.timestamp - b.timestamp);
  const runs = [];
  let run = [];
  let anchor = null;
  let segmentIndex = 0;
  let ignoreNextEdge = false;
  let candidateEdges = 0;
  function endRun() {
    if (run.length) runs.push(run);
    run = [];
  }

  for (let index = 0; index < ordered.length;) {
    const timestamp = ordered[index].timestamp;
    const sides = new Set();
    while (index < ordered.length && ordered[index].timestamp === timestamp) {
      sides.add(STEP_SIDE[ordered[index++].type]);
    }
    while (segmentIndex < segments.length && segments[segmentIndex].endMs < timestamp) segmentIndex++;
    const segment = segments[segmentIndex];
    if (sides.size !== 1 || !segment || timestamp < segment.startMs) {
      if (sides.size > 1 && segment && timestamp >= segment.startMs) candidateEdges++;
      endRun();
      anchor = null;
      ignoreNextEdge = false;
      continue;
    }

    const side = sides.values().next().value;
    if (anchor && anchor.segmentId === segment.id) {
      candidateEdges++;
      const durationMs = timestamp - anchor.time;
      if (side === anchor.side || durationMs < MIN_STEP_INTERVAL_MS) {
        endRun();
        ignoreNextEdge = true;
      } else if (ignoreNextEdge) {
        // The first event after an ambiguous repeat is a fresh anchor. Do
        // not silently delete the repeat and join observations across it.
        ignoreNextEdge = false;
      } else {
        run.push({ fromMs: anchor.time, toMs: timestamp, durationMs,
          fromSide: anchor.side, toSide: side, segmentId: segment.id });
      }
    } else {
      endRun();
      ignoreNextEdge = false;
    }
    anchor = { time: timestamp, side, segmentId: segment.id };
  }
  endRun();
  return { runs, candidateEdges };
}

function visualSegments(events, startMs, endMs) {
  const breaks = [...new Set(events.filter(event => event?.manual && event.type === 'visual_break' &&
    event.timestamp > startMs && event.timestamp < endMs).map(event => event.timestamp))]
    .sort((a, b) => a - b);
  const boundaries = [startMs, ...breaks];
  return boundaries.map((start, index) => ({ id: index, startMs: start,
    endMs: index < breaks.length ? breaks[index] - 1 : endMs }));
}

function areConsecutiveSteps(previous, next) {
  return previous?.segmentId === next.segmentId &&
    previous.toMs === next.fromMs && previous.toSide === next.fromSide;
}

function getSymmetryIntervals(intervals) {
  const balancedIntervals = [];
  for (let start = 0, end = 1; end <= intervals.length; end++) {
    if (end < intervals.length && areConsecutiveSteps(intervals[end - 1], intervals[end])) continue;
    const countPerDirection = Math.floor((end - start) / 2);
    if (countPerDirection >= MIN_SYMMETRY_INTERVALS_PER_DIRECTION) {
      // Every admitted bout contributes the same number of intervals in
      // each direction. An unmatched trailing interval still informs cadence.
      for (let index = start; index < start + 2 * countPerDirection; index++) {
        balancedIntervals.push(intervals[index]);
      }
    }
    start = end;
  }
  return balancedIntervals;
}

function describeDirections(intervals) {
  const leftToRight = { count: 0, meanMs: null };
  const rightToLeft = { count: 0, meanMs: null };
  let leftToRightMs = 0;
  let rightToLeftMs = 0;
  for (const interval of intervals) {
    if (interval.fromSide === 'left') {
      leftToRight.count++;
      leftToRightMs += interval.durationMs;
    } else {
      rightToLeft.count++;
      rightToLeftMs += interval.durationMs;
    }
  }
  if (leftToRight.count) leftToRight.meanMs = leftToRightMs / leftToRight.count;
  if (rightToLeft.count) rightToLeft.meanMs = rightToLeftMs / rightToLeft.count;
  return { leftToRight, rightToLeft, totalMs: leftToRightMs + rightToLeftMs };
}

function summarizeIntervals(intervals, symmetryIntervals, coverage, candidateEdges) {
  const { leftToRight, rightToLeft, totalMs } = describeDirections(intervals);
  const symmetryDirections = describeDirections(symmetryIntervals);

  // A few plausible intervals can survive inside a burst of contradictory contact candidates.
  // Suppress the estimate when most observable candidate transitions were rejected.
  const cadenceReason = coverage.reason ||
    (candidateEdges >= 4 && intervals.length < candidateEdges * MIN_CONTACT_AGREEMENT ? 'inconsistent-contacts' : null) ||
    (intervals.length < MIN_CADENCE_INTERVALS ? 'insufficient-intervals' : null);
  let symmetryReason = cadenceReason;
  if (!symmetryReason) {
    if (Math.min(leftToRight.count, rightToLeft.count) < MIN_SYMMETRY_INTERVALS_PER_DIRECTION) {
      symmetryReason = 'insufficient-directions';
    } else if (!symmetryIntervals.length) {
      symmetryReason = 'insufficient-continuous-directions';
    }
  }
  const cadenceSpm = cadenceReason ? null : 60000 * intervals.length / totalMs;
  const symmetryPct = symmetryReason ? null
    : 100 * Math.min(symmetryDirections.leftToRight.meanMs, symmetryDirections.rightToLeft.meanMs) /
      Math.max(symmetryDirections.leftToRight.meanMs, symmetryDirections.rightToLeft.meanMs);
  return {
    cadenceSpm, symmetryPct, leftToRight, rightToLeft,
    symmetryLeftToRight: symmetryDirections.leftToRight,
    symmetryRightToLeft: symmetryDirections.rightToLeft,
    acceptedIntervals: intervals.length, candidateEdges,
    reason: cadenceReason || symmetryReason, cadenceReason, symmetryReason
  };
}

/**
 * Use media timestamps, not elapsed wall time during playback, for samples,
 * contacts and the expected analyzed range. At most one attempted inference
 * per media timestamp is counted. Corrections use the tracked segments. A
 * separate visual measurement uses only explicitly entered video contacts.
 */
export function deriveGaitQuality({ samples = [], events = [], startMs, endMs, nominalFps, visualTiming = false } = {}) {
  const aligned = normalizeSamples(samples, startMs, endMs);
  const observationSegments = buildSegments(aligned, isObserved);
  const segments = buildSegments(aligned, isContactObservable);
  const coverage = measureCoverage(aligned, observationSegments, startMs, endMs, nominalFps);
  const contactCoverage = measureCoverage(aligned, segments, startMs, endMs, nominalFps, isContactObservable);
  const contactGaps = findGaps(segments, startMs, endMs);
  const reviewedRange = visualTiming && coverage.expectedMs !== null && aligned.length > 0;
  const timingSegments = visualTiming ? (reviewedRange ? visualSegments(events, startMs, endMs) : []) : segments;
  const timingEvents = visualTiming ? events.filter(event => event?.manual === true) : events;
  const { runs, candidateEdges } = candidateRuns(timingEvents, timingSegments);
  const intervals = runs.flatMap(removeLikelyInterruptions);
  const symmetryIntervals = getSymmetryIntervals(intervals);
  const temporal = summarizeIntervals(intervals, symmetryIntervals, reviewedRange ? {} : coverage, candidateEdges);
  if (visualTiming) temporal.basis = 'visual';
  return { coverage, contactCoverage, contactGaps, segments, intervals, symmetryIntervals, temporal };
}

/**
 * Frame outputs are limited to actual accepted intervals. The report uses
 * aggregate interval duration, not an average of these per-step plot values.
 * Local frontal symmetry is limited to adjacent steps in qualifying bouts.
 */
export function applyTemporalMetrics(frames, quality, { plane = 'frontal' } = {}) {
  const { temporal, intervals, symmetryIntervals } = quality;
  const admittedForSymmetry = new Set(plane === 'frontal' && temporal.symmetryPct !== null ? symmetryIntervals : []);
  let index = 0;
  return frames.map(frame => {
    const time = frame.mpTimestamp;
    while (index < intervals.length && intervals[index].toMs <= time) index++;
    const atOrOverlapping = intervals[index];
    const selectedIndex = atOrOverlapping && time >= atOrOverlapping.fromMs ? index : index - 1;
    const interval = intervals[selectedIndex];
    const inside = Number.isFinite(time) && interval && time >= interval.fromMs && time <= interval.toMs;
    let cadence = null;
    let symmetry = null;
    if (inside && temporal.cadenceSpm !== null) {
      cadence = 60000 / interval.durationMs;
      const neighbor = intervals[selectedIndex - 1];
      if (admittedForSymmetry.has(interval) && admittedForSymmetry.has(neighbor) &&
          areConsecutiveSteps(neighbor, interval)) {
        symmetry = 100 * Math.min(neighbor.durationMs, interval.durationMs) /
          Math.max(neighbor.durationMs, interval.durationMs);
      }
    }
    return { ...frame, cadence, symmetry };
  });
}
