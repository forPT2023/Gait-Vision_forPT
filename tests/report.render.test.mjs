import test from 'node:test';
import assert from 'node:assert/strict';

import { applyPdfImageLayout, buildPdfImageLayout, buildReportHtml } from '../src/report/render.js';
import { renderStatusBadge } from '../src/report/metricCard.js';
import { createReportSummary } from '../src/report/summary.js';

test('renderStatusBadge renders the expected color for each tone', () => {
  assert.equal(renderStatusBadge({ tone: 'good', label: 'OK' }), '<span style="color: #10b981;">OK</span>');
  assert.equal(renderStatusBadge({ tone: 'warn', label: 'WARN' }), '<span style="color: #f59e0b;">WARN</span>');
  assert.equal(renderStatusBadge({ tone: 'alert', label: 'ALERT' }), '<span style="color: #ef4444;">ALERT</span>');
});

test('report header keeps clinical and capture metadata without identifiers for the storage system', () => {
  const summary = createReportSummary({
    patientId: 'PT-<0001>', sessionId: 'session-PT-0001-1', sessionTimestamp: Date.UTC(2026, 0, 2, 12),
    analysisPlane: 'frontal', captureMode: 'video', appVersion: 'test-version',
    analysisData: [{ trunk: 8, cadence: 114, symmetry: 95 }],
    coverage: { coverageRatio: .65, observedMs: 1300, expectedMs: 2000, longestUncoveredMs: 500, effectiveFps: 17.5 },
    calibratedSpeed: 1.1, calibration: { distanceMeters: 2.2, startSec: 1.5, endSec: 3.5 },
    temporal: {
      cadenceSpm: 114, symmetryPct: 95, acceptedIntervals: 5,
      leftToRight: { meanMs: 490, count: 3 }, rightToLeft: { meanMs: 510, count: 2 }
    }
  });
  const html = buildReportHtml(summary, {
    conditions: { footwear: '靴', camera: '正面', assistance: '<杖>' },
    range: { startSec: 1, endSec: 4 }, completion: 'partial'
  });
  assert.match(html, /対象者ID[\s\S]+PT-&lt;0001&gt;[\s\S]+解析日[\s\S]+2026\/1\/2[\s\S]+前額面・動画/);
  assert.match(html, /中断までの結果 ／ 動画の解析区間 1\.00～4\.00 秒/);
  assert.match(html, /撮影位置 正面 ／ 履物 靴 ／ 補助具 &lt;杖&gt;/);
  assert.match(html, /姿勢を追跡できた時間は解析区間の 65%（最長の欠測 0\.50 秒）/);
  assert.match(html, /実測距離 2\.20 m、動画の通過時刻 1\.500 ～ 3\.500 秒/);
  assert.match(html, /左 → 右<\/th><td>0\.490 秒（3 区間）/);
  assert.match(html, /右 → 左<\/th><td>0\.510 秒（2 区間）/);
  assert.doesNotMatch(html, /セッションID|session-PT|test-version|レポート版|分析コメント|17\.5 fps|report-knee-chart/);
});

test('a sagittal report retains available angle graphs and omits empty sections', () => {
  const summary = createReportSummary({
    analysisPlane: 'sagittal', analysisData: [{ leftKnee: 0 }], captureMode: 'camera'
  });
  const html = buildReportHtml(summary);
  assert.match(html, /矢状面・カメラ/);
  assert.match(html, /未計測/);
  assert.match(html, /平均角度（参考）/);
  assert.match(html, /report-knee-chart/);
  assert.doesNotMatch(html, /report-hip-chart|report-timeline-chart|計測上の注意/);
});

test('visual timing is identified and unnecessary tracking and quality detail are hidden', () => {
  const summary = createReportSummary({
    analysisData: [{ trunk: 0, symmetry: 100, cadence: 120 }],
    coverage: { coverageRatio: .99, longestUncoveredMs: 40 },
    contactCoverage: { coverageRatio: .2, longestUncoveredMs: 1600, reason: 'insufficient-coverage' },
    temporal: {
      basis: 'visual', cadenceSpm: 120, symmetryPct: 100,
      leftToRight: { meanMs: 500, count: 2 }, rightToLeft: { meanMs: 500, count: 2 },
      symmetryLeftToRight: { meanMs: 500, count: 2 }, symmetryRightToLeft: { meanMs: 500, count: 2 }
    }
  });
  const html = buildReportHtml(summary);
  assert.match(html, /ケイデンス（目視）/);
  assert.match(html, /ステップ時間の対称性（目視）/);
  assert.match(html, /左右のステップ時間（目視計測）/);
  assert.match(html, /report-timeline-chart/);
  assert.doesNotMatch(html, /計測上の注意|対称性に使った間隔|両足を追跡/);
});

test('lists a shared timing failure once and includes relevant tracking loss', () => {
  const summary = createReportSummary({
    analysisData: [{ trunk: 8 }],
    coverage: { coverageRatio: .8, longestUncoveredMs: 450 },
    contactCoverage: { coverageRatio: .2, longestUncoveredMs: 1600, reason: 'insufficient-coverage' },
    temporal: { cadenceReason: 'inconsistent-contacts', symmetryReason: 'inconsistent-contacts' }
  });
  const html = buildReportHtml(summary);
  assert.match(html, /ケイデンス・対称性の未計測理由/);
  assert.equal(html.match(/映像で接地を確認してください。/g)?.length, 1);
  assert.match(html, /両足を追跡できた時間は解析区間の 20%（最長の欠測 1\.60 秒）/);
});

test('buildPdfImageLayout creates multipage placements for tall canvases', () => {
  const layout = buildPdfImageLayout({
    canvasWidth: 1000,
    canvasHeight: 3000,
    pageWidth: 210,
    pageHeight: 297,
    margin: 10
  });

  assert.equal(layout.imgWidth, 190);
  assert.equal(layout.imgHeight, 570);
  assert.equal(layout.printableHeight, 277);
  assert.deepEqual(layout.pages.map(({ sourceY, sourceHeight }) => [sourceY, sourceHeight]), [
    [0, 1457], [1457, 1457], [2914, 86]
  ]);
  for (const page of layout.pages) {
    assert.equal(page.y, 10);
    assert.ok(page.height <= 277);
    assert.equal(page.height, page.sourceHeight * 0.19);
  }
});

test('buildPdfImageLayout rejects invalid canvas and page sizes', () => {
  assert.throws(() => buildPdfImageLayout({
    canvasWidth: 0,
    canvasHeight: 3000,
    pageWidth: 210,
    pageHeight: 297,
    margin: 10
  }), /canvas dimensions must be greater than zero/);

  assert.throws(() => buildPdfImageLayout({
    canvasWidth: 1000,
    canvasHeight: 3000,
    pageWidth: 10,
    pageHeight: 20,
    margin: 10
  }), /margins leave no printable area/);
});

test('applyPdfImageLayout rasterizes non-overlapping crops into each printable page', () => {
  const calls = [];
  const canvas = { width: 1000, height: 2000 };
  const pageCanvas = {
    getContext() {
      return { drawImage: (...args) => calls.push(['drawImage', ...args]) };
    },
    toDataURL() { return `data:image/png;height=${this.height}`; }
  };
  const layout = buildPdfImageLayout({
    canvasWidth: canvas.width, canvasHeight: canvas.height, pageWidth: 210, pageHeight: 297
  });

  applyPdfImageLayout({
    pdf: {
      addPage() { calls.push(['addPage']); },
      addImage(...args) { calls.push(['addImage', ...args]); }
    },
    canvas,
    layout,
    createPageCanvas: () => pageCanvas
  });

  assert.deepEqual(calls, [
    ['drawImage', canvas, 0, 0, 1000, 1457, 0, 0, 1000, 1457],
    ['addImage', 'data:image/png;height=1457', 'PNG', 10, 10, 190, 1457 * 0.19],
    ['drawImage', canvas, 0, 1457, 1000, 543, 0, 0, 1000, 543],
    ['addPage'],
    ['addImage', 'data:image/png;height=543', 'PNG', 10, 10, 190, 543 * 0.19]
  ]);
});
