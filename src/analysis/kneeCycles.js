const MIN_KNEE_SAMPLES = 8;
const MIN_CYCLES_PER_SIDE = 2;
const MAX_KNEE_GAP_MS = 200;
const PHASE_STEPS = 20;

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function firstAtOrAfter(points, timestamp) {
  let start = 0;
  let end = points.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (points[middle].timestamp < timestamp) start = middle + 1;
    else end = middle;
  }
  return start;
}

function angleAt(before, after, timestamp) {
  const fraction = (timestamp - before.timestamp) / (after.timestamp - before.timestamp);
  return before.angle + fraction * (after.angle - before.angle);
}

function boundarySample(points, index, timestamp, maxGapMs, segment) {
  const after = points[index];
  if (after?.timestamp === timestamp) return after;

  // Manual contacts can fall between samples. Only interpolate when both
  // samples are inside the same observed segment and close in video time.
  const before = points[index - 1];
  if (!segment || !before || !after || before.timestamp < segment.startMs ||
      after.timestamp > segment.endMs || after.timestamp - before.timestamp > maxGapMs) return null;
  return { timestamp, angle: angleAt(before, after, timestamp) };
}

function normalizeCycle(samples, startMs, durationMs) {
  let index = 0;
  return Array.from({ length: PHASE_STEPS }, (_, step) => {
    const timestamp = startMs + durationMs * step / PHASE_STEPS;
    while (samples[index + 1].timestamp < timestamp) index++;
    return angleAt(samples[index], samples[index + 1], timestamp);
  });
}

function buildCycle(points, first, second, segment) {
  const startMs = first.fromMs;
  const endMs = second.toMs;
  const durationMs = endMs - startMs;
  if (segment && (startMs < segment.startMs || endMs > segment.endMs)) return null;
  // A fixed ceiling limits long occlusions. The relative ceiling also stops a
  // short stride from looking valid when a substantial part of it is absent.
  const maxGapMs = Math.min(MAX_KNEE_GAP_MS, durationMs * 0.2);
  const startIndex = firstAtOrAfter(points, startMs);
  const endIndex = firstAtOrAfter(points, endMs);
  const count = endIndex - startIndex + Number(points[endIndex]?.timestamp === endMs);
  if (count < MIN_KNEE_SAMPLES) return null;

  const firstSample = boundarySample(points, startIndex, startMs, maxGapMs, segment);
  const lastSample = boundarySample(points, endIndex, endMs, maxGapMs, segment);
  if (!firstSample || !lastSample) return null;

  const samples = [firstSample];
  for (let index = startIndex; index < endIndex; index++) {
    const sample = points[index];
    if (sample.timestamp > startMs) samples.push(sample);
  }
  samples.push(lastSample);

  let min = firstSample.angle;
  let max = firstSample.angle;
  for (let index = 1; index < samples.length; index++) {
    const sample = samples[index];
    if (sample.timestamp - samples[index - 1].timestamp > maxGapMs) return null;
    min = Math.min(min, sample.angle);
    max = Math.max(max, sample.angle);
  }

  return { side: first.fromSide, segmentId: first.segmentId, viaMs: first.toMs, startMs,
    endMs, durationMs, min, max, rom: max - min, profile: normalizeCycle(samples, startMs, durationMs) };
}

function collectPoints(frames, side) {
  const key = `${side}Knee`;
  const points = [];
  for (const frame of frames) {
    // Raw angles already check image/world visibility for the corresponding
    // hip, knee and ankle. Never use the display EMA to fill absent landmarks.
    const angle = frame.angles?.[key];
    const timestamp = frame.mpTimestamp;
    if (Number.isFinite(angle) && angle >= 0 && angle <= 180 && Number.isFinite(timestamp) &&
        (!points.length || timestamp > points.at(-1).timestamp)) {
      points.push({ timestamp, angle });
    }
  }
  return points;
}

function measureSamePhaseDifference(cycles, cameraNearSide) {
  if (!cameraNearSide) return { pairedCycleCount: 0, samePhaseDifferenceDeg: null };

  const runs = [];
  let currentRun = [];
  for (let index = 1; index < cycles.length; index++) {
    const first = cycles[index - 1];
    const second = cycles[index];
    if (first.segmentId !== second.segmentId || first.viaMs !== second.startMs ||
        first.endMs !== second.viaMs || first.side === second.side ||
        Math.max(first.durationMs, second.durationMs) > 1.5 * Math.min(first.durationMs, second.durationMs)) continue;

    const previous = currentRun.at(-1);
    if (previous && (previous[0].segmentId !== first.segmentId || previous[0].endMs !== first.startMs ||
        previous[1].endMs !== second.startMs)) {
      runs.push(currentRun);
      currentRun = [];
    }
    currentRun.push([first, second]);
    index++;
  }

  if (currentRun.length) runs.push(currentRun);

  // Require repeated bilateral coverage without an interruption in contacts.
  // Unrelated pairs cannot qualify one another even in the same pose segment.
  const differences = [];
  for (const pairs of runs) {
    if (pairs.length < MIN_CYCLES_PER_SIDE) continue;
    for (const [first, second] of pairs) {
      const total = first.profile.reduce((sum, angle, step) => sum + Math.abs(angle - second.profile[step]), 0);
      differences.push(total / PHASE_STEPS);
    }
  }
  return { pairedCycleCount: differences.length, samePhaseDifferenceDeg: median(differences) };
}

/**
 * Summarize raw sagittal knee flexion within complete, visible same-side
 * cycles. Intervals/segments come from the same accepted gait quality pass as
 * the time metrics. Contacts alone provide neither toe-off nor stance/swing.
 * Both profiles align on their own initial contacts, and 100% is excluded from
 * the comparison because it is the next cycle's initial contact.
 */
export function summarizeKneeCycles(frames, intervals, { segments = [], cameraNearSide = null } = {}) {
  const nearSide = cameraNearSide === 'left' || cameraNearSide === 'right' ? cameraNearSide : null;
  const segmentById = new Map(segments.map(segment => [segment.id, segment]));
  const points = { left: collectPoints(frames, 'left'), right: collectPoints(frames, 'right') };
  const cycles = [];
  for (let index = 1; index < intervals.length; index++) {
    const first = intervals[index - 1];
    const second = intervals[index];
    if (!['left', 'right'].includes(first.fromSide) || !['left', 'right'].includes(first.toSide) ||
        first.segmentId == null || first.segmentId !== second.segmentId ||
        first.toMs !== second.fromMs || first.fromSide !== second.toSide ||
        first.toSide !== second.fromSide || first.fromSide === first.toSide ||
        !(first.fromMs < first.toMs && second.fromMs < second.toMs)) continue;

    const cycle = buildCycle(points[first.fromSide], first, second, segmentById.get(first.segmentId));
    if (cycle) cycles.push(cycle);
  }

  const left = cycles.filter(cycle => cycle.side === 'left');
  const right = cycles.filter(cycle => cycle.side === 'right');
  const summarize = (group, key) => group.length >= MIN_CYCLES_PER_SIDE ? median(group.map(item => item[key])) : null;
  return {
    leftStrideCount: left.length,
    rightStrideCount: right.length,
    leftMinFlexionMedian: summarize(left, 'min'),
    rightMinFlexionMedian: summarize(right, 'min'),
    leftMaxFlexionMedian: summarize(left, 'max'),
    rightMaxFlexionMedian: summarize(right, 'max'),
    leftRomMedian: summarize(left, 'rom'),
    rightRomMedian: summarize(right, 'rom'),
    cameraNearSide: nearSide,
    ...measureSamePhaseDifference(cycles, nearSide)
  };
}
