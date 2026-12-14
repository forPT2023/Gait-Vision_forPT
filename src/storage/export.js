const ANALYSIS_CSV_HEADER = 'elapsed_ms,speed_m_s,cadence_spm,symmetry_pct,trunk_deg,pelvis_deg,left_knee_deg,right_knee_deg,left_hip_deg,right_hip_deg,left_ankle_deg,right_ankle_deg';

function toFiniteNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function formatFixed(value, digits) {
  return Number.isFinite(value) ? value.toFixed(digits) : '';
}

function sanitizeFilenameSegment(value, { fallback = 'unknown' } = {}) {
  const normalized = String(value ?? '').trim();
  if (!normalized) return fallback;
  const sanitized = normalized
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^\.+|\.+$/g, '');
  return sanitized || fallback;
}

function formatAnalysisCsvRow(dataPoint = {}) {
  return [
    Math.round(toFiniteNumber(dataPoint.elapsedMs ?? dataPoint.timestamp ?? 0)),
    formatFixed(dataPoint.speed, 3),
    formatFixed(dataPoint.cadence, 1),
    formatFixed(dataPoint.symmetry, 1),
    formatFixed(dataPoint.trunk, 2),
    formatFixed(dataPoint.pelvis, 2),
    formatFixed(dataPoint.leftKnee, 2),
    formatFixed(dataPoint.rightKnee, 2),
    formatFixed(dataPoint.leftHip, 2),
    formatFixed(dataPoint.rightHip, 2),
    formatFixed(dataPoint.leftAnkle, 2),
    formatFixed(dataPoint.rightAnkle, 2)
  ].join(',');
}

export function formatCompactDate({ date = new Date() } = {}) {
  return date.toISOString().split('T')[0].replace(/-/g, '');
}

export function buildCsvExportFilename({ patientId, date = new Date() }) {
  return `gait_${sanitizeFilenameSegment(patientId)}_${formatCompactDate({ date })}.csv`;
}

export function buildPdfReportFilename({ patientId, date = new Date() }) {
  return `gait_report_${sanitizeFilenameSegment(patientId)}_${formatCompactDate({ date })}.pdf`;
}

const MEASUREMENT_METADATA_HEADER = [
  'measurement_schema_version',
  'coverage_expected_ms', 'coverage_observed_ms', 'coverage_percent', 'coverage_longest_gap_ms',
  'processed_frames', 'usable_frames', 'effective_fps',
  'session_cadence_spm', 'session_step_time_symmetry_pct', 'accepted_step_interval_count',
  'left_heel_strike_candidates', 'right_heel_strike_candidates',
  'left_to_right_step_count', 'left_to_right_mean_ms', 'right_to_left_step_count', 'right_to_left_mean_ms',
  'calibrated_distance_m', 'calibrated_start_video_s', 'calibrated_end_video_s',
  'camera_near_side',
  'left_knee_valid_cycle_count', 'right_knee_valid_cycle_count',
  'left_knee_cycle_max_median_deg', 'left_knee_cycle_min_median_deg', 'left_knee_cycle_rom_median_deg',
  'right_knee_cycle_max_median_deg', 'right_knee_cycle_min_median_deg', 'right_knee_cycle_rom_median_deg',
  'knee_paired_cycle_count', 'knee_same_phase_difference_deg'
];

function formatMeasurementMetadata(summary) {
  const { coverage, temporal, speedCalibration, kneePeaks, gaitCounts } = summary;
  const side = kneePeaks?.cameraNearSide;
  return [
    summary.measurementSchemaVersion,
    formatFixed(coverage?.expectedMs, 0), formatFixed(coverage?.observedMs, 0),
    formatFixed((coverage?.coverageRatio ?? NaN) * 100, 1), formatFixed(coverage?.longestUncoveredMs, 0),
    formatFixed(coverage?.processedFrames, 0), formatFixed(coverage?.usableFrames, 0), formatFixed(coverage?.effectiveFps, 2),
    formatFixed(summary.avgCadence, 1), formatFixed(summary.avgSymmetry, 1), formatFixed(temporal?.acceptedIntervals, 0),
    formatFixed(gaitCounts?.left, 0), formatFixed(gaitCounts?.right, 0),
    formatFixed(temporal?.leftToRight?.count, 0), formatFixed(temporal?.leftToRight?.meanMs, 1),
    formatFixed(temporal?.rightToLeft?.count, 0), formatFixed(temporal?.rightToLeft?.meanMs, 1),
    formatFixed(speedCalibration?.distanceMeters, 3), formatFixed(speedCalibration?.startSec, 3),
    formatFixed(speedCalibration?.endSec, 3),
    side === 'left' || side === 'right' ? side : '',
    formatFixed(kneePeaks?.leftStrideCount, 0), formatFixed(kneePeaks?.rightStrideCount, 0),
    formatFixed(kneePeaks?.leftMaxFlexionMedian, 2), formatFixed(kneePeaks?.leftMinFlexionMedian, 2),
    formatFixed(kneePeaks?.leftRomMedian, 2),
    formatFixed(kneePeaks?.rightMaxFlexionMedian, 2), formatFixed(kneePeaks?.rightMinFlexionMedian, 2),
    formatFixed(kneePeaks?.rightRomMedian, 2),
    formatFixed(kneePeaks?.pairedCycleCount, 0), formatFixed(kneePeaks?.samePhaseDifferenceDeg, 2)
  ].join(',');
}

const V3_MEASUREMENT_METADATA_HEADER = [
  'angle_coordinate_space', 'cadence_unavailable_reason', 'step_time_symmetry_unavailable_reason',
  'symmetry_left_to_right_step_count', 'symmetry_left_to_right_mean_ms',
  'symmetry_right_to_left_step_count', 'symmetry_right_to_left_mean_ms'
];

const V3_FRAME_ANGLES = [
  ['trunk_side_lean', 'trunk'],
  ['pelvic_obliquity', 'pelvis'],
  ['left_knee_flexion', 'leftKnee'],
  ['right_knee_flexion', 'rightKnee'],
  ['left_trunk_thigh', 'leftHip'],
  ['right_trunk_thigh', 'rightHip'],
  ['left_shank_foot', 'leftAnkle'],
  ['right_shank_foot', 'rightAnkle']
];

function formatV3MeasurementMetadata({ reportPlane, temporal }) {
  const isFrontal = reportPlane === 'frontal';
  const safeReason = reason => typeof reason === 'string' && /^[a-z]+(?:-[a-z]+)*$/.test(reason) ? reason : '';
  return [
    'image-pixels-2d',
    safeReason(temporal?.cadenceReason),
    isFrontal ? safeReason(temporal?.symmetryReason) : '',
    isFrontal ? formatFixed(temporal?.symmetryLeftToRight?.count, 0) : '',
    isFrontal ? formatFixed(temporal?.symmetryLeftToRight?.meanMs, 1) : '',
    isFrontal ? formatFixed(temporal?.symmetryRightToLeft?.count, 0) : '',
    isFrontal ? formatFixed(temporal?.symmetryRightToLeft?.meanMs, 1) : ''
  ].join(',');
}

function formatV3FrameAngles(point) {
  const raw = { ...point?.angles, trunk: point?.rawTrunk, pelvis: point?.rawPelvis };
  return V3_FRAME_ANGLES.flatMap(([, key]) => [formatFixed(raw[key], 2), formatFixed(point?.[key], 2)]).join(',');
}

export function buildAnalysisCsv(analysisData, { bom = '\uFEFF', calibratedSpeed, videoStartSec, summary } = {}) {
  const includeMetadata = Number.isInteger(summary?.measurementSchemaVersion);
  const includeV3 = includeMetadata && summary.measurementSchemaVersion >= 3;
  const includeContext = includeMetadata || calibratedSpeed !== undefined || videoStartSec !== undefined;
  const metadata = includeMetadata ? ',' + formatMeasurementMetadata(summary) : '';
  const v3Metadata = includeV3 ? ',' + formatV3MeasurementMetadata(summary) : '';
  const contactCoverage = summary?.contactCoverage;
  const contactMetadata = contactCoverage ? [
    summary.temporal?.basis === 'visual' ? 'visual' : 'tracked',
    formatFixed((contactCoverage.coverageRatio ?? NaN) * 100, 1),
    formatFixed(contactCoverage.longestUncoveredMs, 0)
  ].join(',') : '';
  const header = [
    ANALYSIS_CSV_HEADER,
    ...(includeContext ? ['video_time_s', 'calibrated_segment_speed_m_s'] : []),
    ...(includeMetadata ? MEASUREMENT_METADATA_HEADER : []),
    ...(includeV3 ? V3_MEASUREMENT_METADATA_HEADER : []),
    ...(includeV3 ? V3_FRAME_ANGLES.flatMap(([name]) => [`raw_${name}_deg`, `smoothed_${name}_deg`]) : []),
    ...(contactMetadata ? ['contact_timing_basis', 'contact_coverage_percent', 'contact_longest_gap_ms'] : [])
  ].join(',');
  const rows = Array.isArray(analysisData) ? analysisData.map(point => {
    const fields = includeMetadata ? {
      ...point,
      cadence: summary.metricAvailability?.cadence ? point?.cadence : null,
      symmetry: summary.metricAvailability?.symmetry ? point?.symmetry : null
    } : point ?? {};
    const row = formatAnalysisCsvRow(fields);
    if (!includeContext) return row;
    const sourceTime = Number.isFinite(videoStartSec) && Number.isFinite(point?.elapsedMs)
      ? videoStartSec + point.elapsedMs / 1000 : null;
    const speed = includeMetadata ? summary.avgSpeed : calibratedSpeed;
    const angles = includeV3 ? ',' + formatV3FrameAngles(point) : '';
    return row + ',' + formatFixed(sourceTime, 3) + ',' + formatFixed(speed, 3) + metadata + v3Metadata + angles +
      (contactMetadata ? ',' + contactMetadata : '');
  }) : [];
  return `${bom}${header}\n${rows.join('\n')}${rows.length ? '\n' : ''}`;
}

export function downloadBlobFile({
  blob,
  filename,
  URLRef = globalThis.URL,
  documentRef = globalThis.document,
  revokeDelayMs = 0
}) {
  if (!URLRef?.createObjectURL || !URLRef?.revokeObjectURL) {
    throw new Error('URL API is unavailable');
  }
  if (!documentRef?.createElement) {
    throw new Error('Document API is unavailable');
  }
  if (blob == null) {
    throw new Error('Blob payload is required');
  }
  const normalizedFilename = String(filename ?? '').trim();
  if (!normalizedFilename) {
    throw new Error('Filename is required');
  }
  const url = URLRef.createObjectURL(blob);
  const link = documentRef.createElement('a');
  link.href = url;
  link.download = normalizedFilename;
  let appended = false;
  let cleanupParent = null;
  if (!link.isConnected && documentRef.body?.appendChild) {
    documentRef.body.appendChild(link);
    appended = true;
    cleanupParent = documentRef.body;
  }
  try {
    link.click();
  } finally {
    if (appended && cleanupParent?.removeChild) {
      cleanupParent.removeChild(link);
    } else if (appended && link.parentNode?.removeChild) {
      link.parentNode.removeChild(link);
    }
    setTimeout(() => URLRef.revokeObjectURL(url), revokeDelayMs);
  }
}

/**
 * デバイスに応じた最適な方法でファイルを保存する。
 *
 * - iOS Safari: <a download> が無視される。Web Share API 経由で「ファイルに保存」等を案内。
 * - Android/Desktop: まず <a download>.click() で直接ダウンロード。
 *   Web Share API があっても強制的に共有シートには飛ばさない（UX 上不便なため）。
 *
 * @param {object} params
 * @param {Blob}     params.blob
 * @param {string}   params.filename
 * @param {boolean}  [params.forceShare=false]  - true のときのみ iOS 以外でも共有シートを使う
 * @param {URL}      [params.URLRef]
 * @param {Document} [params.documentRef]
 * @param {Navigator} [params.navigatorRef]
 * @param {number}   [params.revokeDelayMs]
 * @returns {Promise<'shared'|'downloaded'>}
 */
export async function shareOrDownloadBlob({
  blob,
  filename,
  forceShare = false,
  URLRef = globalThis.URL,
  documentRef = globalThis.document,
  navigatorRef = globalThis.navigator,
  revokeDelayMs = 0
}) {
  if (blob == null) throw new Error('Blob payload is required');
  const normalizedFilename = String(filename ?? '').trim();
  if (!normalizedFilename) throw new Error('Filename is required');

  // iOS Safari 判定: <a download> がほぼ機能しないため Web Share API を使う
  const ua = (navigatorRef?.userAgent ?? '');
  const isIOS = /iPad|iPhone|iPod/.test(ua) ||
    ((navigatorRef?.platform ?? '') === 'MacIntel' && (navigatorRef?.maxTouchPoints ?? 0) > 1);

  const canUseShare =
    typeof navigatorRef?.canShare === 'function' &&
    typeof navigatorRef?.share === 'function';

  // iOS: Web Share API を優先（<a download> が機能しないため）
  // その他: forceShare=true のときのみ共有シートを使う（通常はダウンロード）
  if (canUseShare && (isIOS || forceShare)) {
    const file = new File([blob], normalizedFilename, { type: blob.type || 'application/octet-stream' });
    if (navigatorRef.canShare({ files: [file] })) {
      await navigatorRef.share({ files: [file], title: normalizedFilename });
      return 'shared';
    }
  }

  // 通常のダウンロード（Android / Desktop / iOS でShare失敗した場合）
  downloadBlobFile({ blob, filename: normalizedFilename, URLRef, documentRef, revokeDelayMs });
  return 'downloaded';
}
