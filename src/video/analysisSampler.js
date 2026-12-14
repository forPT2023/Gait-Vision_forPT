import { seekDecodedVideoFrame } from './export.js';

export const VIDEO_ANALYSIS_SAMPLE_RATE = 30;
const PRESENTATION_TOLERANCE_SEC = 0.004;
const PRESENTATION_TIMEOUT_MS = 90;
const FIRST_PRESENTATION_TIMEOUT_MS = 180;

function waitForPausedVideoPresentation({ video, sourceSec, seekSec, previousSec, first, signal }) {
  signal?.throwIfAborted();
  if (video.paused !== true || typeof globalThis.requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }

  const canObserveFrame = typeof video.requestVideoFrameCallback === 'function';
  const seekDirection = Math.sign(seekSec - previousSec);
  const waitForFirstFrame = first && canObserveFrame &&
    Math.abs(seekSec - previousSec) > PRESENTATION_TOLERANCE_SEC;
  return new Promise((resolve, reject) => {
    let animationFrame;
    let videoFrame;
    let settled = false;

    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (animationFrame !== undefined) globalThis.cancelAnimationFrame(animationFrame);
      if (videoFrame !== undefined) video.cancelVideoFrameCallback?.(videoFrame);
      signal?.removeEventListener('abort', finish);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    }

    function waitForPaint(framesRemaining) {
      animationFrame = globalThis.requestAnimationFrame(() => {
        if (framesRemaining === 1) finish();
        else waitForPaint(framesRemaining - 1);
      });
    }

    function onVideoFrame(_, { mediaTime }) {
      if (settled) return;
      const nearRequestedTime = mediaTime >= sourceSec - PRESENTATION_TOLERANCE_SEC;
      const advancedAfterFirstSeek = waitForFirstFrame &&
        seekDirection * (mediaTime - previousSec) > PRESENTATION_TOLERANCE_SEC;
      if (mediaTime <= seekSec + PRESENTATION_TOLERANCE_SEC / 2 && (nearRequestedTime || advancedAfterFirstSeek)) {
        if (animationFrame !== undefined) globalThis.cancelAnimationFrame(animationFrame);
        waitForPaint(1);
      } else {
        videoFrame = video.requestVideoFrameCallback(onVideoFrame);
      }
    }

    // WebKit can report seeked while drawImage still reads the preceding frame.
    // A source frame can also span several sample times, so the compositor
    // fallback must work when there is no new presentation callback.
    const timeout = setTimeout(finish, waitForFirstFrame ? FIRST_PRESENTATION_TIMEOUT_MS : PRESENTATION_TIMEOUT_MS);
    signal?.addEventListener('abort', finish, { once: true });
    if (!waitForFirstFrame) waitForPaint(3);
    if (canObserveFrame) videoFrame = video.requestVideoFrameCallback(onVideoFrame);
  });
}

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
      const previousSec = video.currentTime;
      await seek({ video, targetSec: seekSec, fps, signal });
      await waitForPausedVideoPresentation({
        video, sourceSec, seekSec, previousSec, first: index === 0, signal
      });
      signal?.throwIfAborted();
      index++;
      return sourceSec;
    }
  };
}
