import { seekDecodedVideoFrame } from './export.js';

export const VIDEO_ANALYSIS_SAMPLE_RATE = 30;

export function createVideoAnalysisSampler({ video, range, signal, seek = seekDecodedVideoFrame }) {
  const fps = VIDEO_ANALYSIS_SAMPLE_RATE;
  const count = Math.ceil((range.endSec - range.startSec) * fps - 1e-8);
  let index = 0;

  return {
    async next() {
      signal?.throwIfAborted();
      if (index >= count) return null;
      const sourceSec = range.startSec + index / fps;
      // Seek just inside a frame to avoid selecting the preceding frame when
      // the decoder rounds a presentation timestamp to its own time scale.
      const seekSec = sourceSec + Math.min(0.002, (range.endSec - sourceSec) / 2);
      await seek({ video, targetSec: seekSec, fps, signal });
      signal?.throwIfAborted();
      index++;
      return sourceSec;
    }
  };
}
