import { formatCalibration, formatContactCoverage, formatCoverage, formatStepDirection, formatSymmetryBasis, temporalUnavailableText } from './quality.js';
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

function renderFootTrackingNote(summary) {
  const left = summary.qualityMetrics?.leftAnkle?.trackingExcludedFrames || 0;
  const right = summary.qualityMetrics?.rightAnkle?.trackingExcludedFrames || 0;
  return left || right
    ? `<p>足首・足先の追跡が不確かなため、下腿–足部角の集計から左 ${left}・右 ${right} フレームを除外しました。</p>` : '';
}

function renderDetailRows(summary) {
  return `
    <tr>
      <td>膝屈曲角</td>
      <td>${renderMetricValueCell(summary.avgLeftKnee, summary.metricAvailability.leftKnee)}</td>
      <td>${renderMetricValueCell(summary.avgRightKnee, summary.metricAvailability.rightKnee)}</td>
    </tr>
    <tr>
      <td>体幹–大腿角</td>
      <td>${renderMetricValueCell(summary.avgLeftHip, summary.metricAvailability.leftHip)}</td>
      <td>${renderMetricValueCell(summary.avgRightHip, summary.metricAvailability.rightHip)}</td>
    </tr>
    <tr>
      <td>下腿–足部角</td>
      <td>${renderMetricValueCell(summary.avgLeftAnkle, summary.metricAvailability.leftAnkle)}</td>
      <td>${renderMetricValueCell(summary.avgRightAnkle, summary.metricAvailability.rightAnkle)}</td>
    </tr>
  `;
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
  const { temporal } = summary;
  if (!temporal) return '';
  const cadenceReason = temporal.cadenceReason ?? temporal.reason;
  const symmetryReason = temporal.symmetryReason ?? temporal.reason ?? 'insufficient-directions';
  const symmetryDetail = !summary.metricAvailability.symmetry
    ? '対称性は未計測です。' + temporalUnavailableText(symmetryReason)
    : formatSymmetryBasis(temporal);
  return `
    <h2>接地間隔の集計（${temporal.basis === 'visual' ? '目視計測' : '推定'}）</h2>
    <p>採用した交互のステップ間隔は ${Number.isInteger(temporal.acceptedIntervals) ? temporal.acceptedIntervals : 0} 区間${summary.metricAvailability.cadence ? '' : '。ケイデンス未計測。' + temporalUnavailableText(cadenceReason)}</p>
    <table class="report-table">
      <thead><tr><th scope="col">接地の順序</th><th scope="col">平均時間と採用数（全区間）</th></tr></thead>
      <tbody>
        <tr><th scope="row">左接地 → 右接地</th><td>${formatStepDirection(temporal.leftToRight)}</td></tr>
        <tr><th scope="row">右接地 → 左接地</th><td>${formatStepDirection(temporal.rightToLeft)}</td></tr>
      </tbody>
    </table>
    ${summary.reportPlane === 'frontal' && symmetryDetail ? '<p>' + symmetryDetail + '</p>' : ''}
  `;
}

export function buildReportHtml(summary) {
  const coverageText = formatCoverage(summary.coverage);
  const contactCoverageText = formatContactCoverage(summary.contactCoverage);
  const calibrationText = formatCalibration(summary.speedCalibration);
  return `
    <div class="report-compact">
      <div class="report-info-grid">
        <div class="report-info-item">
          <div class="report-info-label">対象者ID</div>
          <div class="report-info-value">${escapeHtml(summary.patientId)}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">セッションID</div>
          <div class="report-info-value">${escapeHtml(summary.sessionId)}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">分析平面</div>
          <div class="report-info-value">${summary.reportPlane === 'frontal' ? '前額面' : '矢状面'}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">分析日時</div>
          <div class="report-info-value">${escapeHtml(summary.sessionDateLabel)}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">取得モード</div>
          <div class="report-info-value">${summary.captureMode === 'video' ? '動画ファイル' : 'カメラ'}</div>
        </div>
        <div class="report-info-item">
          <div class="report-info-label">レポート版</div>
          <div class="report-info-value">${escapeHtml(summary.appVersion)}</div>
        </div>
      </div>

      <div class="report-comments" style="margin-top: 0.75rem; background: #eff6ff; border-left-color: #2563eb; color: #1e3a8a;">
        📋 解析品質: ${escapeHtml(summary.qualitySummary)}
        ${coverageText ? '<p>' + coverageText + '</p>' : ''}
        ${contactCoverageText ? '<p>' + contactCoverageText + '</p>' : ''}
        ${Number.isFinite(summary.coverage?.effectiveFps) ? '<p>実際に処理したフレームの頻度 ' + summary.coverage.effectiveFps.toFixed(1) + ' fps</p>' : ''}
      </div>

      ${renderPrimaryMetrics(summary)}
      ${calibrationText ? '<p>歩行速度の算出条件: ' + calibrationText + '</p>' : ''}
      ${renderTemporal(summary)}

      ${summary.reportPlane === 'sagittal' ? `
      <h2>📊 角度グラフ</h2>
      <div class="report-charts-row">
        <div class="report-chart-box">
          <canvas id="report-knee-chart" class="report-chart-mini"></canvas>
        </div>
        <div class="report-chart-box">
          <canvas id="report-hip-chart" class="report-chart-mini"></canvas>
        </div>
      </div>
      ` : ''}

      <h2>📈 時系列推移 <small style="font-size:0.72rem;color:#64748b;font-weight:normal;">値がない時刻は欠測です</small></h2>
      <div class="report-chart-box">
        <canvas id="report-timeline-chart" class="report-chart-mini"></canvas>
      </div>

      ${summary.reportPlane === 'sagittal' ? `
      <h2>🦺 角度の詳細（取得フレームの平均・参考）</h2>
      <p style="font-size:0.72rem;color:#64748b;margin:0 0 0.5rem 0;">
        映像上の姿勢点から推定した参考角度です。膝屈曲角は伸展を 0° とします。体幹–大腿角は肩・股関節・膝の3点、下腿–足部角は膝・足首・足先の3点から求めます。
      </p>
      ${renderFootTrackingNote(summary)}
      <table class="report-table">
        <thead>
          <tr>
            <th>角度</th>
            <th>左 (°)</th>
            <th>右 (°)</th>
          </tr>
        </thead>
        <tbody>
          ${renderDetailRows(summary)}
        </tbody>
      </table>
      ` : ''}

      <h2>💡 分析コメント</h2>
      <div class="report-comments">
        ${summary.comments.map((comment) => `• ${escapeHtml(comment)}`).join('<br>')}
      </div>

      ${coverageText ? '' : `<p style="text-align: center; font-size: 0.75rem; color: #475569; margin-top: 1rem;">
        データ数: ${summary.dataPoints}点 | 採用/処理フレーム: ${summary.validFrames}/${summary.totalProcessedFrames} | 解析時間: ${(summary.durationMs / 1000).toFixed(1)}秒
      </p>`}
    </div>
  `;
}
