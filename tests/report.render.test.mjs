import test from 'node:test';
import assert from 'node:assert/strict';

import { applyPdfImageLayout, buildPdfImageLayout, buildReportHtml } from '../src/report/render.js';
import { renderStatusBadge } from '../src/report/metricCard.js';

test('renderStatusBadge renders the expected color for each tone', () => {
  assert.equal(renderStatusBadge({ tone: 'good', label: 'OK' }), '<span style="color: #10b981;">OK</span>');
  assert.equal(renderStatusBadge({ tone: 'warn', label: 'WARN' }), '<span style="color: #f59e0b;">WARN</span>');
  assert.equal(renderStatusBadge({ tone: 'alert', label: 'ALERT' }), '<span style="color: #ef4444;">ALERT</span>');
});

test('buildReportHtml renders common header and quality summary fields', () => {
  const html = buildReportHtml({
    patientId: 'PT-0001',
    sessionId: 'session-PT-0001-1',
    reportPlane: 'frontal',
    sessionDateLabel: '2026/1/2',
    captureMode: 'video',
    appVersion: 'test-version',
    qualitySummary: 'capture=video',
    coverage: { coverageRatio: 0.65, observedMs: 1300, expectedMs: 2000, longestUncoveredMs: 500, effectiveFps: 17.5 },
    speedCalibration: { distanceMeters: 2.2, startSec: 1.5, endSec: 3.5 },
    temporal: { acceptedIntervals: 5, leftToRight: { meanMs: 490, count: 3 }, rightToLeft: { meanMs: 510, count: 2 } },
    avgSpeed: 1.1,
    avgCadence: 114,
    avgSymmetry: 95,
    avgTrunk: 9,
    avgLeftKnee: 40,
    avgRightKnee: 42,
    avgPelvis: 6,
    kneeDiff: 2,
    avgLeftHip: 25,
    avgRightHip: 26,
    hipDiff: 1,
    avgLeftAnkle: 95,
    avgRightAnkle: 97,
    ankleDiff: 2,
    comments: ['[frontal.overall.good] OK'],
    dataPoints: 3,
    validFrames: 3,
    totalProcessedFrames: 5,
    stepCount: 6,
    durationMs: 2000,
    metricAvailability: { speed: true, cadence: true, symmetry: true, trunk: true, leftKnee: true, rightKnee: true, leftHip: true, rightHip: true, pelvis: true, leftAnkle: true, rightAnkle: true },
    thresholds: {
      speed: { normalMin: 0.8, normalMax: 1.4 },
      cadence: { normalMin: 100, normalMax: 130 },
      symmetry: { normalMin: 90, normalMax: 100 },
      trunk: { normalMin: 0, normalMax: 10 },
      leftKnee: { normalMin: 0, normalMax: 80 },
      rightKnee: { normalMin: 0, normalMax: 80 },
      leftAnkle: { normalMin: 60, normalMax: 120 },
      rightAnkle: { normalMin: 60, normalMax: 120 },
      pelvis: { normalMin: 0, normalMax: 10 },
      kneeDiff: { threshold: 10 },
      hipDiff: { threshold: 10 },
      ankleDiff: { threshold: 5 }
    }
  });

  assert.ok(html.includes('セッションID'));
  assert.ok(html.includes('session-PT-0001-1'));
  assert.ok(html.includes('解析品質'));
  assert.ok(html.includes('レポート版'));
  assert.ok(html.includes('test-version'));
  assert.ok(html.includes('歩行速度'));
  assert.match(html, /時間カバー率 65\.0%/);
  assert.match(html, /最長の欠測 0\.50 秒/);
  assert.match(html, /実測距離 2\.20 m、動画の通過時刻 1\.500 ～ 3\.500 秒/);
  assert.match(html, /左接地 → 右接地<\/th><td>0\.490 秒（3 区間）/);
  assert.match(html, /右接地 → 左接地<\/th><td>0\.510 秒（2 区間）/);
  assert.doesNotMatch(html, /歩数: 6歩/);
  // 前額面では関節角度詳細テーブルと関節角度比較グラフを表示しない
  assert.ok(!html.includes('関節角度詳細'), '前額面レポートに関節角度詳細テーブルが含まれてはならない');
  assert.ok(!html.includes('report-knee-chart'), '前額面レポートにkneeチャートが含まれてはならない');
});

test('buildReportHtml renders 未計測 for unavailable metrics', () => {
  const html = buildReportHtml({
    patientId: 'PT-0002',
    sessionId: 'session-PT-0002-1',
    reportPlane: 'sagittal',
    sessionDateLabel: '2026/1/2',
    captureMode: 'camera',
    appVersion: 'test-version',
    qualitySummary: 'capture=camera',
    avgSpeed: 0,
    avgCadence: 0,
    avgSymmetry: 0,
    avgTrunk: 0,
    avgLeftKnee: 0,
    avgRightKnee: 0,
    avgPelvis: 0,
    kneeDiff: 0,
    avgLeftHip: 0,
    avgRightHip: 0,
    hipDiff: 0,
    avgLeftAnkle: 0,
    avgRightAnkle: 0,
    ankleDiff: 0,
    comments: ['[sagittal.overall.good] OK'],
    dataPoints: 1,
    validFrames: 1,
    totalProcessedFrames: 1,
    stepCount: 0,
    durationMs: 0,
    metricAvailability: { speed: false, cadence: false, symmetry: false, trunk: false, leftKnee: false, rightKnee: false, leftHip: false, rightHip: false, pelvis: true, leftAnkle: false, rightAnkle: false },
    thresholds: {
      speed: { normalMin: 0.8, normalMax: 1.4 },
      cadence: { normalMin: 100, normalMax: 130 },
      symmetry: { normalMin: 90, normalMax: 100 },
      trunk: { normalMin: 0, normalMax: 10 },
      leftKnee: { normalMin: 0, normalMax: 80 },
      rightKnee: { normalMin: 0, normalMax: 80 },
      leftAnkle: { normalMin: 60, normalMax: 120 },
      rightAnkle: { normalMin: 60, normalMax: 120 },
      pelvis: { normalMin: 0, normalMax: 10 },
      kneeDiff: { threshold: 10 },
      hipDiff: { threshold: 10 },
      ankleDiff: { threshold: 5 }
    }
  });

  assert.ok(html.includes('未計測'));
  // 矢状面では関節角度詳細テーブルを表示する
  assert.ok(html.includes('関節角度詳細'), '矢状面レポートに関節角度詳細テーブルが含まれる必要がある');
  // 矢状面では関節角度グラフセクション（棒グラフcanvas）を表示する
  assert.ok(html.includes('report-knee-chart'), '矢状面レポートに膝関節グラフcanvasが含まれる必要がある');
  assert.ok(html.includes('report-hip-chart'), '矢状面レポートに股関節グラフcanvasが含まれる必要がある');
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
