import { assessSessionComparison, readCalibration, readVideoRange, sessionMetricRows } from '../app/workflow.js';
import { MEASUREMENT_SCHEMA_VERSION } from '../report/summary.js';
import { MAX_OBSERVATION_GAP_MS, segmentIncludesTimestamp } from '../analysis/gaitQuality.js';
import { buildAnalysisCsv, buildCsvExportFilename, shareOrDownloadBlob } from '../storage/export.js';
import { findClosestAnalysisPoint, findInterpolatedAnalysisPoint } from '../video/runtime.js';
import { cameraSideLabel, formatCalibration, formatContactCoverage, formatCoverage, formatStepDirection, formatSymmetryBasis, temporalUnavailableText } from '../report/quality.js';

const QUALITY_LABELS = {
  cadence: 'ケイデンス', symmetry: 'ステップ時間の対称性', trunk: '体幹側方傾斜',
  pelvis: '骨盤側方傾斜', leftKnee: '左膝の屈曲', rightKnee: '右膝の屈曲',
  leftHip: '左 体幹–大腿角', rightHip: '右 体幹–大腿角', leftAnkle: '左 下腿–足部角', rightAnkle: '右 下腿–足部角'
};

const ANKLE_SIDES = { leftAnkle: 'left', rightAnkle: 'right' };

const textTime = (sec) => Number.isFinite(sec) ? sec.toFixed(2) + ' 秒' : '—';
const planeLabel = plane => plane === 'sagittal' ? '矢状面' : '前額面';

export function createCaptureSetup({ document, onChange }) {
  const el = id => document.getElementById(id);
  const dialog = el('capture-setup');
  const preview = el('capture-range-preview');
  const formIds = ['capture-start', 'capture-end', 'capture-distance', 'capture-distance-start', 'capture-distance-end'];
  let sourceUrl = '';
  let duration = 0;
  function getRange() {
    if (el('capture-start').validity.badInput || el('capture-end').validity.badInput) return null;
    return readVideoRange({ start: el('capture-start').value, end: el('capture-end').value, duration });
  }
  function getCalibration() {
    if (formIds.slice(2).some(id => el(id).validity.badInput)) return { value: null, valid: false };
    return readCalibration({
      distance: el('capture-distance').value, start: el('capture-distance-start').value,
      end: el('capture-distance-end').value
    }, getRange());
  }
  function refresh() {
    const range = getRange();
    const validCalibration = getCalibration().valid;
    el('capture-range-status').textContent = !range ? '動画の長さの範囲内で、開始を終了より前に指定してください。'
      : !validCalibration ? '距離と通過開始・終了を入力し、通過時刻は解析区間内に設定してください。'
      : '解析区間 ' + textTime(range.startSec) + ' ～ ' + textTime(range.endSec);
    onChange();
  }
  const seekButtons = {
    'capture-mark-start': 'capture-start', 'capture-mark-end': 'capture-end',
    'capture-mark-distance-start': 'capture-distance-start', 'capture-mark-distance-end': 'capture-distance-end'
  };
  for (const [button, field] of Object.entries(seekButtons)) {
    el(button).addEventListener('click', () => {
      if (preview.readyState < 1) return;
      preview.pause();
      el(field).value = preview.currentTime.toFixed(3);
      refresh();
    });
  }
  for (const id of formIds) el(id).addEventListener('input', refresh);
  el('capture-full-range').addEventListener('click', () => {
    el('capture-start').value = el('capture-end').value = '';
    refresh();
  });
  dialog.addEventListener('close', () => {
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
  });
  return {
    update(url, newDuration) {
      sourceUrl = url || '';
      duration = newDuration;
      el('capture-range-section').hidden = !sourceUrl;
      for (const id of formIds) el(id).value = '';
      refresh();
    },
    resetConditions() {
      for (const id of ['capture-footwear', 'capture-assistance', 'capture-camera']) el(id).value = '';
      el('capture-persist').checked = true;
    },
    open() {
      if (sourceUrl && !preview.hasAttribute('src')) preview.src = sourceUrl;
      if (!getCalibration().valid) el('capture-speed-options').open = true;
      if (!dialog.open) {
        dialog.showModal();
        el('capture-setup-title').focus({ preventScroll: true });
        dialog.scrollTop = 0;
      }
    },
    getRange,
    getCalibration,
    getConditions: () => ({
      footwear: el('capture-footwear').value, assistance: el('capture-assistance').value, camera: el('capture-camera').value
    }),
    shouldPersist: () => el('capture-persist').checked
  };
}

function renderResultMetrics(summary, list, document) {
  const timing = summary.temporal?.basis === 'visual' ? '目視' : '推定';
  const rows = [
    ['ケイデンス（' + timing + '）', summary.avgCadence, 1, ' 歩/分']
  ];
  if (summary.reportPlane === 'frontal') {
    rows.push(['ステップ時間の対称性（' + timing + '）', summary.avgSymmetry, 1, '%']);
    rows.push(['体幹側方傾斜の平均（参考）', summary.avgTrunk, 1, '°']);
  } else {
    rows.push(['左膝屈曲角の平均（参考）', summary.avgLeftKnee, 1, '°']);
    rows.push(['右膝屈曲角の平均（参考）', summary.avgRightKnee, 1, '°']);
  }
  if (Number.isFinite(summary.avgSpeed)) rows.push(['歩行速度（実測距離から算出）', summary.avgSpeed, 2, ' m/s']);
  list.replaceChildren(...rows.map(([name, value, digits, unit]) => {
    const group = document.createElement('div');
    const label = document.createElement('dt');
    const number = document.createElement('dd');
    label.textContent = name;
    number.textContent = Number.isFinite(value) ? value.toFixed(digits) + unit : '未計測';
    group.append(label, number);
    return group;
  }));
}

function resultQuality(summary, body, overview, document) {
  const { validFrames, totalProcessedFrames, gaitCounts, qualityMetrics, reportPlane, coverage, temporal } = summary;
  const coverageText = formatCoverage(coverage);
  overview.textContent = '採用 ' + validFrames + ' / 処理 ' + totalProcessedFrames + ' フレーム。接地候補は左 ' +
    (gaitCounts?.left ?? 0) + ' 回、右 ' + (gaitCounts?.right ?? 0) + ' 回。' + (coverageText ? ' ' + coverageText + '。' : '');
  body.replaceChildren();
  function add(label, value) {
    const row = body.insertRow();
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    row.append(heading);
    row.insertCell().textContent = value;
  }
  const calibration = formatCalibration(summary.speedCalibration);
  const timing = temporal?.basis === 'visual' ? '目視' : '推定';
  const contactCoverage = formatContactCoverage(summary.contactCoverage);
  if (contactCoverage) add('接地に使う足元の追跡', contactCoverage);
  if (temporal?.basis === 'visual') add('接地間隔の計測方法', '元動画で指定した接地から目視計測');
  add('歩行速度', Number.isFinite(summary.avgSpeed)
    ? summary.avgSpeed.toFixed(2) + ' m/s' + (calibration ? '（' + calibration + '）' : '')
    : '未計測。実測距離と通過時刻が必要です。');
  add(`ケイデンス（${timing}）`, Number.isFinite(summary.avgCadence)
    ? summary.avgCadence.toFixed(0) + ' 歩/分（採用間隔 ' + (temporal?.acceptedIntervals ?? 0) + ' 区間）'
    : '未計測。' + temporalUnavailableText(temporal?.cadenceReason ?? temporal?.reason ?? coverage?.reason));
  if (temporal) {
    add(`左接地 → 右接地（${timing}）`, formatStepDirection(temporal.leftToRight));
    add(`右接地 → 左接地（${timing}）`, formatStepDirection(temporal.rightToLeft));
  }
  if (reportPlane === 'frontal') {
    const symmetryBasis = formatSymmetryBasis(temporal);
    add(`ステップ時間の対称性（${timing}）`, Number.isFinite(summary.avgSymmetry)
      ? summary.avgSymmetry.toFixed(1) + ' %' + (symmetryBasis ? '。' + symmetryBasis : '')
      : '未計測。' + temporalUnavailableText(temporal?.symmetryReason ?? temporal?.reason ?? 'insufficient-directions'));
  }
  const keys = reportPlane === 'sagittal'
    ? ['leftKnee', 'rightKnee', 'leftHip', 'rightHip', 'leftAnkle', 'rightAnkle'] : ['trunk', 'pelvis'];
  for (const key of keys) {
    const quality = qualityMetrics?.[key];
    const count = quality?.availableFrames ?? 0;
    const trackingExcluded = quality?.trackingExcludedFrames ?? 0;
    const availability = count
      ? count + ' / ' + (quality.totalFrames ?? totalProcessedFrames) + ' フレームで取得'
      : '未計測';
    const detail = trackingExcluded
      ? '。足首・足先の追跡が不確かな ' + trackingExcluded + ' フレームを除外。'
      : count ? '' : '。撮影方向や、対象関節が隠れていないか確認してください。';
    add(QUALITY_LABELS[key] + '（参考）', availability + detail);
  }
  if (reportPlane === 'sagittal') {
    const peaks = summary.kneePeaks;
    const side = cameraSideLabel(peaks?.cameraNearSide);
    add('膝屈曲角の歩行周期', '採用 左 ' + (peaks?.leftStrideCount ?? 0) +
      '・右 ' + (peaks?.rightStrideCount ?? 0) + ' 周期。' +
      (side ? 'カメラに近い ' + side + ' を優先します。' : 'カメラに近い側が未指定のため両側とも参考値です。'));
  }

}

export function createResultReview({ document, drawOverlay, onCorrect, notify }) {
  const el = id => document.getElementById(id);
  const dialog = el('result-review');
  const video = el('review-video');
  const overlay = el('review-overlay');
  const plot = el('review-plot');
  const slider = el('review-position');
  const metric = el('review-metric');
  const gapPicker = el('review-contact-gap');
  let result;
  let mediaFrame = null;
  let animationFrame = null;
  let waveform = null;
  let reviewUrl = null;
  function elapsed() { return (video.currentTime - result.videoStartSec) * 1000; }
  function stopDrawing() {
    if (mediaFrame !== null) video.cancelVideoFrameCallback?.(mediaFrame);
    if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
    mediaFrame = animationFrame = null;
  }
  function clearSource() {
    stopDrawing();
    video.pause();
    if (video.hasAttribute('src')) {
      video.removeAttribute('src');
      video.load();
    }
    if (reviewUrl) URL.revokeObjectURL(reviewUrl);
    reviewUrl = null;
    el('review-play').textContent = '再生';
    result = null;
  }
  function setTime(sec) {
    if (!result?.url || video.readyState < 1) return;
    video.currentTime = Math.max(result.range.startSec, Math.min(result.range.endSec, sec));
    slider.value = video.currentTime;
    draw();
  }
  function reviewGaps() {
    return (result.measurement?.contactGaps ?? []).filter(gap => gap.endMs - gap.startMs >= MAX_OBSERVATION_GAP_MS);
  }
  function sourceSeconds(timestamp) { return result.videoStartSec + (timestamp - result.mpStart) / 1000; }
  function buildWaveform() {
    waveform = document.createElement('canvas');
    waveform.width = plot.width;
    waveform.height = plot.height;
    const ctx = waveform.getContext('2d');
    const series = result.frames;
    const duration = (result.range.endSec - result.range.startSec) * 1000;
    const plotX = time => ((result.videoStartSec - result.range.startSec) * 1000 + time) / duration * plot.width;
    ctx.fillStyle = '#334155';
    for (const gap of reviewGaps()) {
      ctx.fillRect(plotX(gap.startMs - result.mpStart), 0, (gap.endMs - gap.startMs) / duration * plot.width, plot.height);
    }
    const metricAvailable = result.summary.metricAvailability?.[metric.value] !== false;
    const valueAt = frame => metricAvailable ? frame[metric.value] : null;
    const valid = series.map(valueAt).filter(Number.isFinite);
    let low = Infinity, high = -Infinity;
    for (const value of valid) { low = Math.min(low, value); high = Math.max(high, value); }
    ctx.strokeStyle = '#7dd3fc';
    ctx.beginPath();
    let lastTime = -Infinity;
    for (const point of series) {
      const value = valueAt(point);
      if (!Number.isFinite(value)) { lastTime = -Infinity; continue; }
      const x = plotX(point.elapsedMs);
      const y = plot.height - 12 - (high === low ? .5 : (value - low) / (high - low)) * (plot.height - 24);
      if (point.elapsedMs - lastTime > result.maxGapMs) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      lastTime = point.elapsedMs;
    }
    ctx.stroke();
    const usedContacts = new Set();
    for (const interval of result.measurement?.intervals ?? []) {
      usedContacts.add(`${interval.fromSide}:${interval.fromMs}`);
      usedContacts.add(`${interval.toSide}:${interval.toMs}`);
    }
    for (const event of result.events) {
      const x = plotX(event.timestamp - result.mpStart);
      if (event.type === 'visual_break') {
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#e2e8f0';
        ctx.globalAlpha = .8;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, plot.height);
        ctx.stroke();
        continue;
      }
      const isLeft = event.type === 'left_heel_strike';
      const used = usedContacts.has(`${isLeft ? 'left' : 'right'}:${event.timestamp}`);
      ctx.globalAlpha = used ? 1 : .55;
      ctx.setLineDash(used ? [] : [2, 2]);
      ctx.strokeStyle = isLeft ? '#fbbf24' : '#c084fc';
      ctx.beginPath();
      ctx.moveTo(x, isLeft ? 0 : plot.height - 14);
      ctx.lineTo(x, isLeft ? 14 : plot.height);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  function draw() {
    if (!result?.url || !dialog.open) return;
    if (!video.paused && video.currentTime >= result.range.endSec) {
      video.pause();
      video.currentTime = result.range.endSec;
    }
    const time = elapsed();
    const ctx = overlay.getContext('2d');
    const width = Math.min(video.videoWidth, 960);
    const height = Math.round(width * video.videoHeight / video.videoWidth);
    if (width > 0 && height > 0 && (overlay.width !== width || overlay.height !== height)) {
      overlay.width = width;
      overlay.height = height;
    }
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const point = findClosestAnalysisPoint(result.frames, time);
    const sampleAvailable = point && time >= result.frames[0].elapsedMs && time <= result.frames.at(-1).elapsedMs &&
      Math.abs(point.elapsedMs - time) <= result.maxGapMs / 2;
    if (el('review-show-overlay').checked && sampleAvailable && !video.seeking && width > 0) {
      // Avoid drawing when the requested time is far from a measured pose.
      const interpolated = findInterpolatedAnalysisPoint(result.frames, time);
      drawOverlay(ctx, overlay.width, overlay.height, interpolated || point, result);
    }
    slider.value = video.currentTime;
    const value = result.summary.metricAvailability?.[metric.value] === false ? null : point?.[metric.value];
    const side = ANKLE_SIDES[metric.value];
    const footTrackingUncertain = sampleAvailable && side && point.ankleAngleUnavailable?.[side];
    const unit = metric.value === 'cadence' ? ' 歩/分' : metric.value === 'symmetry' ? '%' : '°';
    const status = sampleAvailable && Number.isFinite(value) ? value.toFixed(1) + unit : '未計測';
    const trackingGap = Number.isFinite(result.mpStart) && result.measurement?.segments &&
      !segmentIncludesTimestamp(result.measurement.segments, result.mpStart + time);
    el('review-position-status').textContent = textTime(video.currentTime) + ' ／ ' + status +
      (footTrackingUncertain ? '（足首・足先の追跡が不確か）' : '') +
      (trackingGap ? ' ／ 両足の追跡なし' : '');
    const plotCtx = plot.getContext('2d');
    plotCtx.clearRect(0, 0, plot.width, plot.height);
    if (waveform) plotCtx.drawImage(waveform, 0, 0);
    const x = (video.currentTime - result.range.startSec) / (result.range.endSec - result.range.startSec) * plot.width;
    plotCtx.strokeStyle = '#f8fafc';
    plotCtx.beginPath();
    plotCtx.moveTo(x, 0);
    plotCtx.lineTo(x, plot.height);
    plotCtx.stroke();
  }
  function followPlayback() {
    stopDrawing();
    const follow = () => {
      draw();
      if (!video.paused && dialog.open) followPlayback();
    };
    if (video.requestVideoFrameCallback) mediaFrame = video.requestVideoFrameCallback(follow);
    else animationFrame = window.requestAnimationFrame(follow);
  }
  video.addEventListener('loadedmetadata', () => { if (result?.url) setTime(result.range.startSec); });
  video.addEventListener('seeked', draw);
  video.addEventListener('play', () => { el('review-play').textContent = '一時停止'; followPlayback(); });
  video.addEventListener('pause', () => { el('review-play').textContent = '再生'; stopDrawing(); draw(); });
  el('review-show-overlay').addEventListener('change', draw);
  slider.addEventListener('input', () => { video.pause(); setTime(Number(slider.value)); });
  gapPicker.addEventListener('change', () => {
    if (!result?.url || gapPicker.value === '') return;
    video.pause();
    setTime(Number(gapPicker.value));
  });
  metric.addEventListener('change', () => { buildWaveform(); draw(); });
  plot.addEventListener('click', event => {
    video.pause();
    if (!result?.url) return;
    const bounds = plot.getBoundingClientRect();
    setTime(result.range.startSec + (event.clientX - bounds.left) / bounds.width * (result.range.endSec - result.range.startSec));
  });
  el('review-rate').addEventListener('change', event => { video.playbackRate = Number(event.target.value); });
  el('review-play').addEventListener('click', () => {
    if (!video.paused) { video.pause(); return; }
    if (video.currentTime >= result.range.endSec - .005) setTime(result.range.startSec);
    video.play().catch(() => notify('動画を再生できませんでした。', 'warning'));
  });
  function step(direction) {
    if (!result?.url) return;
    video.pause();
    const time = result.mpStart + elapsed();
    const points = result.samples;
    let timestamp;
    if (direction > 0) timestamp = points.find(item => item.timestamp > time + 2)?.timestamp;
    else {
      for (let i = points.length - 1; i >= 0; i--) {
        if (points[i].timestamp < time - 2) { timestamp = points[i].timestamp; break; }
      }
    }
    if (Number.isFinite(timestamp)) setTime(sourceSeconds(timestamp));
    else setTime(direction > 0 ? result.range.endSec : result.range.startSec);
  }
  el('review-prev').addEventListener('click', () => step(-1));
  el('review-next').addEventListener('click', () => step(1));
  for (const button of dialog.querySelectorAll('[data-foot-contact]')) {
    button.addEventListener('click', async () => {
      if (video.readyState < 1 || video.seeking) return;
      video.pause();
      try { el('review-contact-status').textContent = await onCorrect(button.dataset.footContact, video.currentTime); }
      catch { el('review-contact-status').textContent = '接地イベントを修正できませんでした。'; }
    });
  }
  function syncMetricOptions() {
    const previous = metric.value;
    const nearSide = result.summary.kneePeaks?.cameraNearSide;
    const sagittal = result.summary.reportPlane === 'sagittal';
    const sides = nearSide === 'right' ? ['right', 'left'] : ['left', 'right'];
    const keys = sagittal
      ? [...['Knee', 'Hip', 'Ankle'].flatMap(joint => sides.map(side => side + joint)), 'cadence']
      : ['cadence', 'symmetry', 'trunk', 'pelvis'];
    const available = keys.filter(key => result.summary.metricAvailability?.[key] !== false);
    const choices = available.length ? available : keys;
    metric.replaceChildren(...choices.map(key => {
      const timelabel = result.summary.temporal?.basis === 'visual' ? '（目視）' : '（推定）';
      const annotation = key === 'cadence' || key === 'symmetry' ? timelabel
        : nearSide && key.startsWith(nearSide) ? '（カメラ側）' : '（参考）';
      return new Option(QUALITY_LABELS[key] + annotation, key);
    }));
    metric.value = choices.includes(previous) ? previous : choices[0];
  }

  dialog.addEventListener('close', clearSource);
  return {
    close() { if (dialog.open) dialog.close(); clearSource(); },
    update(next) {
      if (!next) return;
      result = next;
      renderResultMetrics(next.summary, el('result-metrics'), document);
      resultQuality(next.summary, el('result-quality-table'), el('result-quality-overview'), document);

      const gaps = next.url ? reviewGaps() : [];
      const notes = [];
      if (next.completion === 'partial') notes.push('動画の途中までの結果です。');
      if (gaps.length) notes.push('両足の追跡が途切れた箇所は、動画で確認できます。');
      if (!Number.isFinite(next.summary.avgCadence)) {
        notes.push('ケイデンスは未計測です。理由は「算出方法とデータの取得状況」で確認できます。');
      }
      const note = el('result-review-note');
      note.textContent = notes.join(' ');
      note.hidden = notes.length === 0;
      el('review-timeline-section').hidden = !next.url;
      if (next.url) {
        const visual = next.summary.temporal?.basis === 'visual';
        dialog.querySelector('[data-foot-contact="visual"]').hidden = visual || next.summary.reportPlane !== 'frontal';
        dialog.querySelector('[data-foot-contact="break"]').hidden = !visual;
        dialog.querySelector('[data-foot-contact="remove"]').textContent = visual ? '最寄りの接地・区切りを削除' : '最寄りの接地を削除';
        el('review-visual-contact-help').hidden = !visual;
        el('review-auto-contact-help').hidden = visual;
        el('review-visual-break-key').hidden = !visual;
        el('review-contact-gaps').hidden = gaps.length === 0;
        gapPicker.replaceChildren(new Option('区間を選んで確認', ''), ...gaps.map(gap => {
          const start = sourceSeconds(gap.startMs);
          const end = sourceSeconds(gap.endMs);
          // Jump inside the gap so its first or last tracked boundary is not shown as missing.
          return new Option(textTime(start) + ' ～ ' + textTime(end), (start + end) / 2);
        }));
        el('review-contact-gap-key').hidden = !gaps.length;
        syncMetricOptions(); buildWaveform(); draw();
      }
    },
    open(next) {
      clearSource();
      el('review-contact-status').textContent = '';
      el('result-quality-details').open = false;
      if (next.url) {
        metric.replaceChildren();
        slider.min = next.range.startSec;
        slider.max = next.range.endSec;
        slider.value = next.range.startSec;
        video.playbackRate = Number(el('review-rate').value);
      }
      this.update(next);
      if (!dialog.open) dialog.showModal();
      el('result-review-title').focus({ preventScroll: true });
      dialog.scrollTop = 0;
      if (next.url) {
        reviewUrl = next.videoBlob ? URL.createObjectURL(next.videoBlob) : null;
        video.src = reviewUrl || next.url;
      }
    }
  };
}

const COMPARISON_REASON_TEXT = {
  'different-patient': '対象者が一致しません。',
  'different-plane': '解析面が一致しません。',
  'unavailable-summary': '以前の記録に、比較に必要な計測値がありません。',
  'different-version': '当時と現在で指標の算出方法が異なる場合があります。',
  'different-contact-basis': '接地の計測方法が異なります。',
  'different-conditions': '撮影条件が異なります。',
  'unknown-conditions': '履物・補助具・カメラ位置に未記録の項目があります。',
  'no-common-metrics': '両方の記録で計測できた共通の指標がありません。'
};

export function createHistoryPanel({ document, storage, getPatientId, getCurrent, onDelete, onClear }) {
  const el = id => document.getElementById(id);
  const dialog = el('session-history');
  const list = el('session-history-list');
  const status = el('session-history-status');
  const comparisonSection = el('session-history-comparison');
  let generation = 0;
  const displayDate = timestamp => {
    const date = new Date(timestamp);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('ja-JP') : '日時不明';
  };
  const isCurrent = (token, id) => token === generation && dialog.open && id === getPatientId();
  function comparison(current, previous) {
    const { reason, rows } = assessSessionComparison(current, previous);
    const heading = displayDate(previous.timestamp) + ' → ' + displayDate(current.timestamp) + '。';
    el('session-comparison-status').textContent = heading + (reason
      ? '差を表示できません。' + COMPARISON_REASON_TEXT[reason]
      : '記録された撮影条件が一致しています。');
    const body = el('session-comparison-data');
    body.replaceChildren();
    body.closest('table').hidden = !!reason;
    for (const { label, unit, digits, previous, current, delta } of rows) {
      const row = body.insertRow();
      const formattedDelta = Math.abs(delta) < .5 * 10 ** -digits ? (0).toFixed(digits) : (delta > 0 ? '+' : '') + delta.toFixed(digits);
      for (const value of [label, previous.toFixed(digits) + unit, current.toFixed(digits) + unit,
        formattedDelta + unit]) row.insertCell().textContent = value;
    }
    comparisonSection.hidden = false;
    comparisonSection.tabIndex = -1;
    comparisonSection.focus();
  }

  function createSavedSummary(item) {
    const details = document.createElement('details');
    const heading = document.createElement('summary');
    heading.textContent = '測定結果を見る';
    details.append(heading);
    if (!item.summary) {
      const notice = document.createElement('p');
      notice.textContent = 'この記録には、撮影条件と日時が残っています。';
      details.append(notice);
      return details;
    }

    if (item.summary.measurementSchemaVersion !== MEASUREMENT_SCHEMA_VERSION) {
      const notice = document.createElement('p');
      notice.textContent = '以前の方法で算出した計測値です。';
      details.append(notice);
    }
    const metrics = document.createElement('dl');
    for (const { label, unit, digits, value, sampleCount } of sessionMetricRows(item)) {
      const name = document.createElement('dt');
      const result = document.createElement('dd');
      name.textContent = label;
      result.textContent = (value === null ? '未計測' : value.toFixed(digits) + ' ' + unit) +
        (Number.isInteger(sampleCount) ? '（採用 ' + sampleCount + ' 区間）' : '');
      metrics.append(name, result);
    }
    const quality = document.createElement('p');
    const coverage = formatCoverage(item.summary.coverage);
    quality.textContent = [item.summary.qualitySummary, coverage].filter(Boolean).join(' ／ ');
    details.append(quality, metrics);
    return details;
  }

  function createCsvButton(item, token, id) {
    if (!item.summary || !Array.isArray(item.data) || !item.data.length) return null;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'この記録のCSV';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const date = new Date(item.timestamp);
        const filename = buildCsvExportFilename({
          patientId: item.patientId,
          date: Number.isFinite(date.getTime()) ? date : new Date()
        });
        const csv = buildAnalysisCsv(item.data, {
          calibratedSpeed: item.summary.avgSpeed,
          videoStartSec: item.videoStartSec,
          summary: item.summary
        });
        const result = await shareOrDownloadBlob({
          blob: new Blob([csv], { type: 'text/csv;charset=utf-8;' }), filename, documentRef: document, revokeDelayMs: 1000
        });
        if (isCurrent(token, id)) status.textContent = result === 'shared' ? 'CSVを共有しました。' : 'CSVのダウンロードを開始しました。';
      } catch (error) {
        if (isCurrent(token, id) && error?.name !== 'AbortError') status.textContent = 'CSVを出力できませんでした。';
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  async function refresh() {
    const token = ++generation;
    const id = getPatientId();
    list.replaceChildren();
    comparisonSection.hidden = true;
    status.textContent = '履歴を読み込み中…';
    try {
      const items = await storage.listSessions({ patientId: id });
      if (!isCurrent(token, id)) return;
      status.textContent = id + ' ／ ' + items.length + ' 件';
      const current = getCurrent();
      const latestByPlane = new Map();
      for (const item of items) {
        if (!latestByPlane.has(item.plane)) latestByPlane.set(item.plane, item);
      }
      for (const item of items) {
        const comparable = current?.patientId === id && current.plane === item.plane ? current : latestByPlane.get(item.plane);
        const block = document.createElement('div');
        const heading = document.createElement('p');
        heading.textContent = displayDate(item.timestamp) + ' ／ ' + planeLabel(item.plane) +
          ' ／ ' + (item.captureMode === 'video' ? '動画' : 'カメラ') +
          (item.completion === 'partial' ? ' ／ 途中終了' : '') + ' ／ ' +
          (item.conditions?.footwear || '履物未記録') + '・' + (item.conditions?.assistance || '補助具未記録') +
          '・' + (item.conditions?.camera || '位置未記録');
        const actions = document.createElement('div');
        actions.className = 'workflow-actions';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'この記録を削除';
        remove.addEventListener('click', async () => {
          if (!window.confirm('この記録をこのブラウザから削除しますか？')) return;
          remove.disabled = true;
          try {
            await storage.deleteSession(item.storageId);
            onDelete(item);
            if (isCurrent(token, id)) await refresh();
          } catch {
            if (isCurrent(token, id)) status.textContent = '記録の削除に失敗しました。';
            remove.disabled = false;
          }
        });
        if (comparable && comparable.sessionId !== item.sessionId) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'この記録と比較';
          button.addEventListener('click', () => comparison(comparable, item));
          actions.append(button);
        }
        const csvButton = createCsvButton(item, token, id);
        if (csvButton) actions.append(csvButton);
        actions.append(remove);
        block.append(heading, createSavedSummary(item), actions);
        list.append(block);
      }
    } catch {
      if (isCurrent(token, id)) status.textContent = 'このブラウザの履歴を読み出せませんでした。';
    }
  }

  el('delete-all-sessions').addEventListener('click', async () => {
    if (await onClear() && dialog.open) dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    generation++;
    list.replaceChildren();
    el('session-comparison-data').replaceChildren();
    comparisonSection.hidden = true;
    status.textContent = '';
  });
  return {
    open() { if (!dialog.open) dialog.showModal(); return refresh(); },
    close() { if (dialog.open) dialog.close(); }
  };
}
