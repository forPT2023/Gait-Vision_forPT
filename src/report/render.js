import { MAX_OBSERVATION_GAP_MS } from '../analysis/gaitQuality.js';
import { formatCalibration, formatStepDirection, formatSymmetryBasis, temporalUnavailableText } from './quality.js';
import { renderFrontalPrimaryMetrics } from './templates/frontal.js';
import { renderSagittalPrimaryMetrics } from './templates/sagittal.js';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function renderMetricValueCell(value, available) {
  return available && Number.isFinite(value) ? value.toFixed(1) : '未計測';
}

function renderPrimaryMetrics(summary) {
  return summary.reportPlane === 'frontal'
    ? renderFrontalPrimaryMetrics(summary)
    : renderSagittalPrimaryMetrics(summary);
}

const ANGLE_ROWS = [
  ['Knee', '膝屈曲角'],
  ['Hip', '体幹–大腿角'],
  ['Ankle', '下腿–足部角']
];

function renderAngleDetails(summary) {
  const { metricAvailability } = summary;
  const rows = ANGLE_ROWS.filter(([key]) => metricAvailability['left' + key] || metricAvailability['right' + key]);
  if (!rows.length) return '';
  return `
    <h2>平均角度（参考）</h2>
    <table class="report-table">
      <thead>
        <tr><th scope="col">角度</th><th scope="col">左（°）</th><th scope="col">右（°）</th></tr>
      </thead>
      <tbody>
        ${rows.map(([key, label]) => `
          <tr>
            <th scope="row">${label}</th>
            <td>${renderMetricValueCell(summary['avgLeft' + key], metricAvailability['left' + key])}</td>
            <td>${renderMetricValueCell(summary['avgRight' + key], metricAvailability['right' + key])}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <p>映像上の姿勢点から算出したフレーム平均です。膝の伸展を 0° とします。</p>
  `;
}

function renderTrackingNote(label, coverage) {
  if (!Number.isFinite(coverage?.coverageRatio) ||
      !(coverage.longestUncoveredMs > MAX_OBSERVATION_GAP_MS || coverage.reason)) return '';
  const text = label + 'を追跡できた時間は解析区間の ' + (coverage.coverageRatio * 100).toFixed(0) + '%';
  return Number.isFinite(coverage.longestUncoveredMs)
    ? text + '（最長の欠測 ' + (coverage.longestUncoveredMs / 1000).toFixed(2) + ' 秒）。'
    : text + 'でした。';
}

function renderQualityNotes(summary) {
  const notes = [renderTrackingNote('姿勢', summary.coverage)];
  if (summary.temporal?.basis !== 'visual' &&
      (summary.contactCoverage?.coverageRatio < summary.coverage?.coverageRatio || !Number.isFinite(summary.coverage?.coverageRatio))) {
    notes.push(renderTrackingNote('両足', summary.contactCoverage));
  }
  const exclusions = [['leftAnkle', '左'], ['rightAnkle', '右']].flatMap(([key, side]) => {
    const count = summary.qualityMetrics?.[key]?.trackingExcludedFrames;
    return Number.isInteger(count) && count > 0 ? [side + ' ' + count] : [];
  });
  if (exclusions.length) notes.push('下腿–足部角から追跡が不確かなフレームを除外しました（' + exclusions.join('・') + '）。');
  const paragraphs = notes.filter(Boolean).map(note => '<p>' + note + '</p>').join('');
  return paragraphs ? '<h2>計測上の注意</h2>' + paragraphs : '';
}

export { renderStatusBadge } from './metricCard.js';

export function buildPdfImageLayout({
  canvasWidth,
  canvasHeight,
  pageWidth,
  pageHeight,
  margin = 10
}) {
  const numericValues = { canvasWidth, canvasHeight, pageWidth, pageHeight, margin };
  for (const [key, value] of Object.entries(numericValues)) {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid PDF layout input: ${key} must be a finite number.`);
    }
  }

  if (canvasWidth <= 0 || canvasHeight <= 0) {
    throw new Error('Invalid PDF layout input: canvas dimensions must be greater than zero.');
  }
  if (pageWidth <= 0 || pageHeight <= 0) {
    throw new Error('Invalid PDF layout input: page dimensions must be greater than zero.');
  }
  if (margin < 0) {
    throw new Error('Invalid PDF layout input: margin must be zero or greater.');
  }

  const imgWidth = pageWidth - (margin * 2);
  const printableHeight = pageHeight - (margin * 2);
  if (imgWidth <= 0 || printableHeight <= 0) {
    throw new Error('Invalid PDF layout input: margins leave no printable area.');
  }

  const scale = imgWidth / canvasWidth;
  const imgHeight = canvasHeight * scale;
  const sourcePageHeight = Math.floor(printableHeight / scale);
  if (sourcePageHeight < 1) {
    throw new Error('Invalid PDF layout input: one source pixel exceeds the printable area.');
  }

  const pages = [];
  for (let sourceY = 0; sourceY < canvasHeight; sourceY += sourcePageHeight) {
    const sourceHeight = Math.min(sourcePageHeight, canvasHeight - sourceY);
    pages.push({
      x: margin,
      y: margin,
      width: imgWidth,
      height: sourceHeight * scale,
      sourceY,
      sourceHeight
    });
  }

  return { imgWidth, imgHeight, printableHeight, pages };
}

export function applyPdfImageLayout({ pdf, canvas, layout, format = 'PNG', createPageCanvas = () => canvas.ownerDocument.createElement('canvas') }) {
  const singlePage = layout.pages.length === 1;
  const pageCanvas = singlePage ? canvas : createPageCanvas();
  if (!singlePage) pageCanvas.width = canvas.width;

  layout.pages.forEach((page, index) => {
    if (!singlePage) {
      pageCanvas.height = page.sourceHeight;
      const context = pageCanvas.getContext('2d');
      if (!context) throw new Error('Cannot create a PDF page canvas.');
      context.drawImage(canvas,
        0, page.sourceY, canvas.width, page.sourceHeight,
        0, 0, canvas.width, page.sourceHeight);
    }

    const image = pageCanvas.toDataURL(format === 'JPEG' ? 'image/jpeg' : 'image/png');
    if (index > 0) pdf.addPage();
    pdf.addImage(image, format, page.x, page.y, page.width, page.height);
  });
}

function renderTemporal(summary) {
  const { metricAvailability, temporal } = summary;
  const frontal = summary.reportPlane === 'frontal';
  const cadenceReason = temporal?.cadenceReason ?? temporal?.reason ?? summary.coverage?.reason;
  const symmetryReason = temporal?.symmetryReason ?? temporal?.reason ?? cadenceReason;
  const unavailable = new Map();
  if (!metricAvailability.cadence) unavailable.set(cadenceReason, ['ケイデンス']);
  if (frontal && !metricAvailability.symmetry) {
    unavailable.set(symmetryReason, [...(unavailable.get(symmetryReason) ?? []), '対称性']);
  }
  const timingNotes = Array.from(unavailable, ([reason, labels]) =>
    '<p>' + labels.join('・') + 'の未計測理由　' + temporalUnavailableText(reason) + '</p>').join('');
  const hasDirections = temporal?.leftToRight?.count > 0 || temporal?.rightToLeft?.count > 0;
  const sameCounts = temporal?.symmetryLeftToRight?.count === temporal?.leftToRight?.count &&
    temporal?.symmetryRightToLeft?.count === temporal?.rightToLeft?.count;
  const symmetryBasis = metricAvailability.symmetry && !sameCounts ? formatSymmetryBasis(temporal) : '';
  if (!hasDirections && !timingNotes) return '';
  return `
    <h2>左右のステップ時間（${temporal?.basis === 'visual' ? '目視計測' : '推定'}）</h2>
    ${hasDirections ? `
      <table class="report-table">
        <thead><tr><th scope="col">接地の順序</th><th scope="col">平均時間・区間数</th></tr></thead>
        <tbody>
          <tr><th scope="row">左 → 右</th><td>${formatStepDirection(temporal.leftToRight)}</td></tr>
          <tr><th scope="row">右 → 左</th><td>${formatStepDirection(temporal.rightToLeft)}</td></tr>
        </tbody>
      </table>
    ` : ''}
    ${symmetryBasis ? '<p>' + symmetryBasis + '</p>' : ''}
    ${timingNotes}
  `;
}

function renderCaptureMetadata(summary, { conditions, range, completion }) {
  const items = [];
  if (completion === 'partial') items.push('中断までの結果');
  if (summary.captureMode === 'video' && Number.isFinite(range?.startSec) && Number.isFinite(range?.endSec)) {
    items.push('動画の解析区間 ' + range.startSec.toFixed(2) + '～' + range.endSec.toFixed(2) + ' 秒');
  } else if (Number.isFinite(summary.durationMs) && summary.durationMs > 0) {
    items.push('解析時間 ' + (summary.durationMs / 1000).toFixed(2) + ' 秒');
  }
  const enteredConditions = [['camera', '撮影位置'], ['footwear', '履物'], ['assistance', '補助具']]
    .filter(([key]) => typeof conditions?.[key] === 'string' && conditions[key].trim())
    .map(([key, label]) => label + ' ' + conditions[key]);
  return [items, enteredConditions].filter(values => values.length)
    .map(values => '<p>' + escapeHtml(values.join(' ／ ')) + '</p>').join('');
}

function renderCharts(summary) {
  const sagittal = summary.reportPlane === 'sagittal';
  const available = summary.metricAvailability;
  const angles = sagittal ? [
    [available.leftKnee || available.rightKnee, 'report-knee-chart'],
    [available.leftHip || available.rightHip, 'report-hip-chart']
  ].filter(([visible]) => visible).map(([, id]) =>
    '<div class="report-chart-box"><canvas id="' + id + '" class="report-chart-mini"></canvas></div>') : [];
  const angleCharts = angles.length > 1 ? '<div class="report-charts-row">' + angles.join('') + '</div>' : angles.join('');
  const timeline = available.cadence || (!sagittal && (available.symmetry || available.trunk));
  return `
    ${angleCharts ? '<h2>角度の推移</h2>' + angleCharts : ''}
    ${timeline ? `
      <h2>${sagittal ? 'ケイデンス' : '歩行指標'}の推移</h2>
      <div class="report-chart-box">
        <canvas id="report-timeline-chart" class="report-chart-mini"></canvas>
      </div>
    ` : ''}
  `;
}

export function buildReportHtml(summary, options = {}) {
  const calibrationText = formatCalibration(summary.speedCalibration);
  return `
    <div class="report-compact">
      <div class="report-info-grid">
        <div class="report-info-item">
          <div class="report-info-label">対象者ID</div>
          <div class="report-info-value">${escapeHtml(summary.patientId)}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">解析日</div>
          <div class="report-info-value">${escapeHtml(summary.sessionDateLabel)}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">撮影</div>
          <div class="report-info-value">${summary.reportPlane === 'frontal' ? '前額面' : '矢状面'}・${summary.captureMode === 'video' ? '動画' : 'カメラ'}</div>
        </div>
      </div>

      ${renderCaptureMetadata(summary, options)}
      ${renderPrimaryMetrics(summary)}
      ${calibrationText ? '<p>' + calibrationText + '</p>' : ''}
      ${renderTemporal(summary)}
      ${renderCharts(summary)}
      ${summary.reportPlane === 'sagittal' ? renderAngleDetails(summary) : ''}
      ${renderQualityNotes(summary)}
    </div>
  `;
}
