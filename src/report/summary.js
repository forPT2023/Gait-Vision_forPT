import { APP_VERSION_LABEL, buildSessionId } from '../config/app.js';
import { temporalUnavailableText } from './quality.js';

export const MEASUREMENT_SCHEMA_VERSION = 3;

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

export function createReportSummary({
  analysisData, analysisPlane, currentPlane, patientId, sessionTimestamp,
  captureMode = 'camera', totalProcessedFrames = analysisData.length,
  gaitEvents = [], appVersion = APP_VERSION_LABEL, sessionId, kneePeaks = null,
  coverage = null, contactCoverage = null, temporal = null, calibratedSpeed = null, calibration = null
}) {
  const reportPlane = (analysisPlane || currentPlane) === 'sagittal' ? 'sagittal' : 'frontal';
  const gaitCounts = { left: 0, right: 0 };
  for (const event of gaitEvents) {
    if (event.type === 'left_heel_strike') gaitCounts.left++;
    if (event.type === 'right_heel_strike') gaitCounts.right++;
  }

  const stats = {};
  const total = coverage?.processedFrames ?? Math.max(analysisData.length, totalProcessedFrames || 0);
  for (const key of METRICS) {
    // Speed is a session measurement only. Sagittal hip-to-hip geometry does not
    // support measuring pelvic pitch. Robustly guard legacy/uncomputed values.
    const supported = key !== 'speed' &&
      (reportPlane !== 'frontal' || !/^(left|right)/.test(key)) &&
      (key !== 'symmetry' || (reportPlane !== 'sagittal' && Number.isFinite(temporal?.symmetryPct))) &&
      (key !== 'cadence' || Number.isFinite(temporal?.cadenceSpm)) &&
      (reportPlane !== 'sagittal' || (key !== 'pelvis' && key !== 'trunk'));
    stats[key] = supported ? metricStats(analysisData, key) : { count: 0, mean: null };
  }
  const avgSpeed = calibratedSpeed > 0 && Number.isFinite(calibratedSpeed) ? calibratedSpeed : null;
  const avgCadence = Number.isFinite(temporal?.cadenceSpm) ? temporal.cadenceSpm : null;
  const avgSymmetry = reportPlane === 'frontal' && Number.isFinite(temporal?.symmetryPct) ? temporal.symmetryPct : null;
  const intervalValues = { speed: avgSpeed, cadence: avgCadence, symmetry: avgSymmetry };
  const metricAvailability = Object.fromEntries(METRICS.map(key =>
    [key, Object.hasOwn(intervalValues, key) ? intervalValues[key] !== null : stats[key].count > 0]));
  const qualityMetrics = Object.fromEntries(METRICS.map(key => [key, {
    availableFrames: stats[key].count, totalFrames: total,
    availabilityRatio: total > 0 ? stats[key].count / total : 0
  }]));
  if (reportPlane === 'sagittal') {
    for (const [key, side] of [['leftAnkle', 'left'], ['rightAnkle', 'right']]) {
      const count = analysisData.filter(frame => frame?.[key] == null && frame?.ankleAngleUnavailable?.[side]).length;
      if (count) qualityMetrics[key].trackingExcludedFrames = count;
    }
  }
  const durationMs = coverage?.expectedMs ?? analysisData.reduce((max, row) => {
    const time = row.elapsedMs ?? row.timestamp;
    return Number.isFinite(time) ? Math.max(max, time) : max;
  }, 0);
  const validFrames = coverage?.usableFrames ?? analysisData.length;
  const validFrameRatio = total > 0 ? validFrames / total : 0;
  const sessionDate = new Date(sessionTimestamp ?? Date.now());
  const captureModeLabel = captureMode === 'video' ? '動画ファイル' : 'カメラ';
  const adoptPercent = (validFrameRatio * 100).toFixed(1);
  const qualitySummary = `取得: ${captureModeLabel} | 採用/処理フレーム: ${validFrames}/${total} (${adoptPercent}%) | 接地候補: 左 ${gaitCounts.left}回・右 ${gaitCounts.right}回`;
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
  if (!metricAvailability.cadence && !temporal) comments.push('ケイデンス未計測。' + temporalUnavailableText(coverage?.reason));

  return {
    patientId, sessionId: sessionId || buildSessionId({ patientId, sessionTimestamp: sessionDate }),
    appVersion, reportPlane, captureMode, gaitCounts, sessionTimestamp: sessionDate,
    measurementSchemaVersion: MEASUREMENT_SCHEMA_VERSION,
    stepCount: avgCadence !== null && Number.isInteger(temporal?.acceptedIntervals) ? temporal.acceptedIntervals : null,
    coverage, contactCoverage, temporal, speedCalibration: avgSpeed === null ? null : calibration,
    sessionDateLabel: sessionDate.toLocaleDateString('ja-JP'), durationMs, dataPoints: analysisData.length,
    validFrames, totalProcessedFrames: total, validFrameRatio,
    missingLandmarkRatio: total > 0 ? (total - validFrames) / total : 0,
    gaitEventDetected: gaitCounts.left + gaitCounts.right > 0,
    speedPolicyLabel: avgSpeed === null ? 'unavailable' : 'measured-distance',
    metricAvailability, qualityMetrics, qualitySummary, comments, avgSpeed,
    avgCadence, avgSymmetry,
    avgTrunk: stats.trunk.mean, avgPelvis: stats.pelvis.mean,
    avgLeftKnee: stats.leftKnee.mean, avgRightKnee: stats.rightKnee.mean,
    avgLeftHip: stats.leftHip.mean, avgRightHip: stats.rightHip.mean,
    avgLeftAnkle: stats.leftAnkle.mean, avgRightAnkle: stats.rightAnkle.mean,
    kneePeaks, hipAngleNote: 'trunk-thigh-angle'
  };
}
