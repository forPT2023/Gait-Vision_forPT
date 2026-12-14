export function normalizeVideoRange(range = {}, duration) {
  if (!range || !Number.isFinite(duration) || duration <= 0) return null;
  const { startSec = 0, endSec } = range;
  const start = Number.isFinite(startSec) ? Math.max(0, startSec) : 0;
  const end = Number.isFinite(endSec) ? Math.min(duration, endSec) : duration;
  return end > start ? { startSec: start, endSec: end } : null;
}

export function createSourceFrameRateSampler() {
  let previous;
  const rates = [];
  const medianRate = () => {
    const sorted = [...rates].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  return {
    add(metadata) {
      if (!Number.isFinite(metadata?.mediaTime) || !Number.isFinite(metadata.presentedFrames)) return;
      if (previous) {
        const seconds = metadata.mediaTime - previous.mediaTime;
        const frames = metadata.presentedFrames - previous.presentedFrames;
        const rate = frames / seconds;
        if (seconds > 0 && seconds < 1 && rate >= 1 && rate <= 240) {
          rates.push(rate);
          if (rates.length > 60) rates.shift();
        }
      }
      previous = metadata;
    },
    getRate() {
      return Math.min(30, Math.round(medianRate() ?? 30));
    },
    getObservedRate() {
      return rates.length >= 8 ? medianRate() : null;
    }
  };
}

export function buildExportFrames({ range, fps, analysisVideoStartMs, analysisData }) {
  const intervalSec = 1 / fps;
  const count = Math.max(1, Math.ceil((range.endSec - range.startSec) * fps - 1e-8));
  const firstElapsed = analysisData[0]?.elapsedMs;
  const lastElapsed = analysisData.at(-1)?.elapsedMs;
  const maxOffsetMs = Math.min(100, 2000 / fps);
  let index = 0;
  return Array.from({ length: count }, (_, frameIndex) => {
    const targetSec = range.startSec + frameIndex * intervalSec;
    const ptsMicros = Math.round(frameIndex * intervalSec * 1e6);
    const endMicros = Math.round(Math.min(range.endSec - range.startSec, (frameIndex + 1) * intervalSec) * 1e6);
    const elapsed = targetSec * 1000 - analysisVideoStartMs;
    while (index + 1 < analysisData.length &&
      Math.abs(analysisData[index + 1].elapsedMs - elapsed) < Math.abs(analysisData[index].elapsedMs - elapsed)) {
      index++;
    }
    const point = analysisData[index];
    const hasOverlay = elapsed >= firstElapsed && elapsed <= lastElapsed + 1000 / fps &&
      Math.abs(point?.elapsedMs - elapsed) <= maxOffsetMs;
    return { targetSec, ptsMicros, durationMicros: Math.max(1, endMicros - ptsMicros), dataPoint: hasOverlay ? point : null };
  });
}

export function seekDecodedVideoFrame({ video, targetSec, fps, signal, timeoutMs = 5000 }) {
  // Never reuse the previous decoded frame for the next export tick.
  const toleranceSec = Math.min(0.004, 1 / (fps * 8));
  const isReady = () => !video.seeking && video.readyState >= 2 &&
    Math.abs(video.currentTime - targetSec) <= toleranceSec;
  signal?.throwIfAborted();
  if (isReady()) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let timer;
    let polling;
    const finish = (error) => {
      clearTimeout(timer);
      clearInterval(polling);
      video.removeEventListener('seeked', onProgress);
      video.removeEventListener('timeupdate', onProgress);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onProgress = () => { if (isReady()) finish(); };
    const onError = () => finish(new Error('動画フレームの読み込みに失敗しました。'));
    const onAbort = () => finish(signal.reason);
    video.addEventListener('seeked', onProgress);
    video.addEventListener('timeupdate', onProgress);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    polling = setInterval(onProgress, 50);
    timer = setTimeout(() => finish(new Error(`動画の ${targetSec.toFixed(2)} 秒を読み込めませんでした。`)), timeoutMs);
    try {
      video.currentTime = targetSec;
      onProgress();
    } catch (error) {
      finish(error);
    }
  });
}

export function withVideoDeadline(promise, { signal, timeoutMs, message }) {
  return new Promise((resolve, reject) => {
    const finish = (callback, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };
    const onAbort = () => finish(reject, signal.reason);
    const timer = setTimeout(() => finish(reject, new Error(message)), timeoutMs);
    Promise.resolve(promise).then(
      value => finish(resolve, value),
      error => finish(reject, error)
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export function drawVideoInRealTime({ video, range, signal, onFrame }) {
  return new Promise((resolve, reject) => {
    let callback;
    let timer;
    const useVideoCallback = typeof video.requestVideoFrameCallback === 'function';
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (useVideoCallback && callback != null) video.cancelVideoFrameCallback(callback);
      else if (callback != null) cancelAnimationFrame(callback);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => finish(signal.reason);
    const onEnded = () => finish();
    const onError = () => finish(new Error('動画の再生中に問題が発生しました。'));
    const schedule = () => {
      callback = useVideoCallback ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    };
    const tick = (_, metadata) => {
      const time = metadata?.mediaTime ?? video.currentTime;
      if (time >= range.endSec) {
        finish();
        return;
      }
      try {
        if (video.readyState >= 2 && !video.seeking && time >= range.startSec) onFrame(time);
        schedule();
      } catch (error) {
        finish(error);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onError);
    timer = setTimeout(() => finish(new Error('動画の生成に時間がかかりすぎました。')),
      (range.endSec - range.startSec) * 1500 + 10000);
    if (signal?.aborted) onAbort();
    else {
      schedule();
      video.play().catch(error => finish(error));
    }
  });
}
