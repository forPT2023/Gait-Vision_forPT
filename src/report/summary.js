import { APP_VERSION_LABEL, buildSessionId } from '../config/app.js';
import { REPORT_THRESHOLDS } from '../config/report.js';

const METRICS = [
  'speed', 'cadence', 'symmetry', 'trunk', 'pelvis',
  'leftKnee', 'rightKnee', 'leftHip', 'rightHip', 'leftAnkle', 'rightAnkle'
];

function metricStats(data, key, { excludeZero = false } = {}) {
  let count = 0;
  let sum = 0;
  for (const row of data) {
    const value = row?.[key];
    if (!Number.isFinite(value) || (excludeZero && value === 0)) continue;
    count++;
    sum += value;
  }
  return { count, mean: count ? sum / count : null };
}

export function averageMetric(data, key, options) {
  return metricStats(data, key, options).mean;
}

// Kept for consumers that supply their own comparison ranges.
export function evaluateMetricStatus(value, { normalMin, normalMax }) {
  if (!Number.isFinite(value)) return { tone: 'neutral', label: '未計測' };
  return value >= normalMin && value <= normalMax
    ? { tone: 'neutral', label: '参考範囲内' }
    : { tone: 'neutral', label: '参考範囲外' };
}

export function evaluateDifferenceStatus(diff) {
  return Number.isFinite(diff)
    ? { tone: 'neutral', label: diff.toFixed(1) + '°' }
    : { tone: 'neutral', label: '未計測' };
}

function pairedDifference(data, left, right) {
  let pairs = 0;
  let sum = 0;
  for (const row of data) {
    if (!Number.isFinite(row?.[left]) || !Number.isFinite(row?.[right])) continue;
    sum += row[left] - row[right];
    pairs++;
  }
  return pairs ? Math.abs(sum / pairs) : null;
}

export function createReportSummary({
  analysisData, analysisPlane, currentPlane, patientId, stepCount, sessionTimestamp,
  captureMode = 'camera', totalProcessedFrames = analysisData.length,
  gaitEvents = [], appVersion = APP_VERSION_LABEL, sessionId, kneePeaks = null,
  calibratedSpeed = null
}) {
  const reportPlane = (analysisPlane || currentPlane) === 'sagittal' ? 'sagittal' : 'frontal';
  const gaitCounts = { left: 0, right: 0 };
  for (const event of gaitEvents) {
    if (event.type === 'left_heel_strike') gaitCounts.left++;
    if (event.type === 'right_heel_strike') gaitCounts.right++;
  }

  const stats = {};
  const total = Math.max(analysisData.length, totalProcessedFrames || 0);
  for (const key of METRICS) {
    // Speed is a session measurement only. Sagittal hip-to-hip geometry does not
    // support measuring pelvic pitch. Robustly guard legacy/uncomputed values.
    const supported = key !== 'speed' &&
      (reportPlane !== 'frontal' || !/^(left|right)/.test(key)) &&
      (reportPlane !== 'sagittal' || (key !== 'pelvis' && key !== 'symmetry')) &&
      (key !== 'symmetry' || (gaitCounts.left > 0 && gaitCounts.right > 0)) &&
      (key !== 'cadence' || (gaitCounts.left > 0 && gaitCounts.right > 0));
    stats[key] = supported ? metricStats(analysisData, key) : { count: 0, mean: null };
  }
  const avgSpeed = Number.isFinite(calibratedSpeed) && calibratedSpeed > 0 ? calibratedSpeed : null;
  const metricAvailability = Object.fromEntries(METRICS.map(key =>
    [key, key === 'speed' ? avgSpeed !== null : stats[key].count > 0]));
  const qualityMetrics = Object.fromEntries(METRICS.map(key => [key, {
    availableFrames: stats[key].count, totalFrames: total,
    availabilityRatio: total > 0 ? stats[key].count / total : 0
  }]));
  const durationMs = analysisData.reduce((max, row) => {
    const time = row.elapsedMs ?? row.timestamp;
    return Number.isFinite(time) ? Math.max(max, time) : max;
  }, 0);
  const validFrames = analysisData.length;
  const validFrameRatio = total > 0 ? validFrames / total : 0;
  const sessionDate = new Date(sessionTimestamp ?? Date.now());
  const captureModeLabel = captureMode === 'video' ? '動画ファイル' : 'カメラ';
  const adoptPercent = (validFrameRatio * 100).toFixed(1);
  const qualitySummary = `取得: ${captureModeLabel} | 有効フレーム: ${validFrames}/${total} (${adoptPercent}%) | 接地候補: 左 ${gaitCounts.left}回・右 ${gaitCounts.right}回`;
  const metricKeys = reportPlane === 'sagittal'
    ? ['cadence', 'leftKnee', 'rightKnee', 'leftHip', 'rightHip', 'leftAnkle', 'rightAnkle']
    : ['cadence', 'symmetry', 'trunk'];
  const hasMetrics = avgSpeed !== null || metricKeys.some(key => metricAvailability[key]);
  const comments = [];
  if (!hasMetrics) {
    comments.push('評価不可。計測に使えるデータが不足しています。');
  } else {
    comments.push('計測値は撮影条件と検出結果に左右されます。映像と合わせて確認してください。');
  }
  if (!metricAvailability.cadence) comments.push('ケイデンス未計測。接地候補と歩行区間を確認してください。');
  if (reportPlane === 'frontal' && !metricAvailability.symmetry) {
    comments.push('歩行時間の対称性は、左右両方向のステップ間隔が不足しているため未計測です。');
  }

  return {
    patientId, sessionId: sessionId || buildSessionId({ patientId, sessionTimestamp: sessionDate }),
    appVersion, reportPlane, captureMode, stepCount, gaitCounts, sessionTimestamp: sessionDate,
    sessionDateLabel: sessionDate.toLocaleDateString('ja-JP'), durationMs, dataPoints: analysisData.length,
    validFrames, totalProcessedFrames: total, validFrameRatio,
    missingLandmarkRatio: total > 0 ? (total - validFrames) / total : 0,
    gaitEventDetected: gaitCounts.left + gaitCounts.right > 0,
    speedPolicyLabel: avgSpeed === null ? 'unavailable' : 'measured-distance',
    metricAvailability, qualityMetrics, qualitySummary, comments, avgSpeed,
    avgCadence: stats.cadence.mean, avgSymmetry: stats.symmetry.mean,
    avgTrunk: stats.trunk.mean, avgPelvis: stats.pelvis.mean,
    avgLeftKnee: stats.leftKnee.mean, avgRightKnee: stats.rightKnee.mean,
    avgLeftHip: stats.leftHip.mean, avgRightHip: stats.rightHip.mean,
    avgLeftAnkle: stats.leftAnkle.mean, avgRightAnkle: stats.rightAnkle.mean,
    kneeDiff: reportPlane === 'sagittal' ? pairedDifference(analysisData, 'leftKnee', 'rightKnee') : null,
    hipDiff: reportPlane === 'sagittal' ? pairedDifference(analysisData, 'leftHip', 'rightHip') : null,
    ankleDiff: reportPlane === 'sagittal' ? pairedDifference(analysisData, 'leftAnkle', 'rightAnkle') : null,
    thresholds: REPORT_THRESHOLDS[reportPlane],
    kneePeaks, hipAngleNote: 'trunk-thigh-angle'
  };
}
