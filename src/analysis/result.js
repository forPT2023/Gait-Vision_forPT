import { applyTemporalMetrics, deriveGaitQuality } from './gaitQuality.js';
import { summarizeKneeCycles } from './kneeCycles.js';

export function measureGait({ frames, events, samples, startMs, endMs, plane, camera, nominalFps, visualTiming }) {
  const quality = deriveGaitQuality({ samples, events, startMs, endMs, nominalFps, visualTiming: plane === 'frontal' && visualTiming });
  const cameraNearSide = camera === '左側' ? 'left' : camera === '右側' ? 'right' : null;
  const kneeIntervals = quality.temporal.cadenceReason ? [] : quality.intervals;
  return {
    ...quality,
    frames: applyTemporalMetrics(frames, quality, { plane }),
    kneePeaks: plane === 'sagittal'
      ? summarizeKneeCycles(frames, kneeIntervals, { cameraNearSide, segments: quality.segments })
      : null
  };
}
