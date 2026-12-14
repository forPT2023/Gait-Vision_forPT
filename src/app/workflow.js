const CONDITION_KEYS = ['footwear', 'assistance', 'camera'];
const SUMMARY_METRICS = [
  ['avgSpeed', 'speed', '歩行速度', 'm/s', 2],
  ['avgCadence', 'cadence', 'ケイデンス', '歩/分', 0],
  ['avgSymmetry', 'symmetry', 'ステップ時間の左右対称性', '%', 1, 'frontal'],
  ['avgTrunk', 'trunk', '体幹側方傾斜', '°', 1, 'frontal'],
  ['avgLeftKnee', 'leftKnee', '左膝の平均屈曲', '°', 1, 'sagittal'],
  ['avgRightKnee', 'rightKnee', '右膝の平均屈曲', '°', 1, 'sagittal']
];

export function readVideoRange({ start, end, duration }) {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const startSec = start === '' ? 0 : Number(start);
  const requestedEnd = end === '' ? duration : Number(end);
  if (!Number.isFinite(startSec) || !Number.isFinite(requestedEnd) || startSec < 0 ||
      requestedEnd > duration + 0.001 || requestedEnd <= startSec) return null;
  const endSec = Math.min(requestedEnd, duration);
  return endSec > startSec ? { startSec, endSec } : null;
}

export function readCalibration({ distance, start, end }, range) {
  if ([distance, start, end].every(value => value === '')) return { value: null, valid: true };
  if (!range || [distance, start, end].some(value => value === '')) return { value: null, valid: false };
  const distanceMeters = Number(distance);
  const startSec = Number(start);
  const endSec = Math.min(Number(end), range.endSec);
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 ||
      !Number.isFinite(startSec) || !Number.isFinite(endSec) ||
      startSec < range.startSec || Number(end) > range.endSec + 0.001 || endSec <= startSec) {
    return { value: null, valid: false };
  }
  return { value: { distanceMeters, startSec, endSec }, valid: true };
}

export function makeSessionContext({ sessionId, patientId, plane, captureMode, timestamp, conditions, calibration, persist }) {
  return Object.freeze({
    sessionId, patientId, plane, captureMode, timestamp,
    conditions: Object.freeze({ ...conditions }),
    calibration: calibration ? Object.freeze({ ...calibration }) : null,
    persist
  });
}

export function fixFootContact(events, { action, timestamp, minTime, maxTime, windowMs = 180, isEligible = () => true }) {
  if (!Number.isFinite(timestamp) || timestamp < minTime || timestamp > maxTime) return null;
  let start = -Infinity;
  let end = Infinity;
  for (const event of events) {
    if (event.type !== 'visual_break') continue;
    if (event.timestamp <= timestamp) start = Math.max(start, event.timestamp);
    else end = Math.min(end, event.timestamp);
  }
  let nearest = -1;
  let distance = Infinity;
  events.forEach((event, index) => {
    if (!isEligible(event)) return;
    if (event.type === 'visual_break' ? action !== 'remove' : event.timestamp < start || event.timestamp >= end) return;
    const interval = Math.abs(event.timestamp - timestamp);
    if (interval < distance) {
      distance = interval;
      nearest = index;
    }
  });
  const updated = events.slice();
  if (action === 'remove') {
    if (distance > windowMs) return null;
    updated.splice(nearest, 1);
  } else if (action === 'left' || action === 'right') {
    if (distance <= windowMs) updated.splice(nearest, 1);
    updated.push({ timestamp, type: action + '_heel_strike', manual: true });
  } else if (action === 'break') {
    if (timestamp <= minTime || timestamp >= maxTime ||
        events.some(event => event.type === 'visual_break' && event.timestamp === timestamp)) return null;
    updated.push({ timestamp, type: 'visual_break', manual: true });
  } else {
    return null;
  }
  return updated.sort((a, b) => a.timestamp - b.timestamp);
}

export function compareConditions(current, previous) {
  if (current.captureMode !== previous.captureMode) return 'different';
  const a = current.conditions;
  const b = previous.conditions;
  if (CONDITION_KEYS.some(key => a?.[key] && b?.[key] && a[key] !== b[key])) return 'different';
  if (CONDITION_KEYS.some(key => !a?.[key] || !b?.[key])) return 'unknown';
  return 'matched';
}

export function sessionMetricRows(record) {
  const { summary, plane } = record;
  if (!summary) return [];
  const hasCycleMetrics = summary.measurementSchemaVersion >= 2;
  const rows = SUMMARY_METRICS
    .filter(([, , , , , metricPlane]) => !metricPlane || plane === metricPlane)
    .filter(([, key]) => !hasCycleMetrics || !['leftKnee', 'rightKnee'].includes(key))
    .map(([key, availabilityKey, label, unit, digits]) => ({
      key, label, unit, digits,
      value: summary.metricAvailability?.[availabilityKey] === false || !Number.isFinite(summary[key]) ? null : summary[key]
    }));
  if (!hasCycleMetrics) return rows;
  for (const [side, label] of [['left', '左'], ['right', '右']]) {
    const direction = side === 'left' ? 'leftToRight' : 'rightToLeft';
    const mean = summary.temporal?.[direction]?.meanMs;
    rows.push({
      key: direction, label: side === 'left' ? '左→右のステップ時間（推定）' : '右→左のステップ時間（推定）',
      unit: '秒', digits: 3, value: Number.isFinite(mean) ? mean / 1000 : null,
      sampleCount: summary.temporal?.[direction]?.count
    });
    if (plane === 'sagittal' && summary.kneePeaks?.cameraNearSide === side) {
      const rom = summary.kneePeaks[side + 'RomMedian'];
      rows.push({ key: side + 'KneeRom', label: label + '膝の屈曲に伴う可動範囲（推定）',
        unit: '°', digits: 1, value: Number.isFinite(rom) ? rom : null });
    }
  }
  return rows;
}

// These interface updates use the same measurement methods as v3.10.83.
const comparisonVersions = new Map([
  ['Gait VISION forPT v3.10.84', 'Gait VISION forPT v3.10.83'],
  ['Gait VISION forPT v3.10.85', 'Gait VISION forPT v3.10.83']
]);

export function assessSessionComparison(current, previous) {
  if (current.patientId !== previous.patientId) return { reason: 'different-patient', rows: [] };
  if (current.plane !== previous.plane) return { reason: 'different-plane', rows: [] };
  if (!current.summary || !previous.summary) return { reason: 'unavailable-summary', rows: [] };
  const currentVersion = comparisonVersions.get(current.appVersion) ?? current.appVersion;
  const previousVersion = comparisonVersions.get(previous.appVersion) ?? previous.appVersion;
  if (currentVersion !== previousVersion ||
      (current.summary.measurementSchemaVersion ?? null) !== (previous.summary.measurementSchemaVersion ?? null)) {
    return { reason: 'different-version', rows: [] };
  }
  if ((current.summary.temporal?.basis ?? 'tracked') !== (previous.summary.temporal?.basis ?? 'tracked')) {
    return { reason: 'different-contact-basis', rows: [] };
  }

  const conditions = compareConditions(current, previous);
  if (conditions !== 'matched') return { reason: conditions + '-conditions', rows: [] };

  const earlierValues = new Map(sessionMetricRows(previous).map(({ key, value }) => [key, value]));
  const rows = [];
  for (const { key, label, unit, digits, value } of sessionMetricRows(current)) {
    if (key === 'avgSpeed' && current.summary.measurementSchemaVersion >= 2) {
      const distance = current.summary.speedCalibration?.distanceMeters;
      const previousDistance = previous.summary.speedCalibration?.distanceMeters;
      if (!Number.isFinite(distance) || !Number.isFinite(previousDistance) || Math.abs(distance - previousDistance) > .01) continue;
    }
    const earlier = earlierValues.get(key);
    if (Number.isFinite(value) && Number.isFinite(earlier)) {
      rows.push({ label, unit, digits, previous: earlier, current: value, delta: value - earlier });
    }
  }
  return { reason: rows.length ? null : 'no-common-metrics', rows };
}
