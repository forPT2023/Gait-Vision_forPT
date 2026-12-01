import test from 'node:test';
import assert from 'node:assert/strict';
import { createReportSummary } from '../src/report/summary.js';
import { renderFrontalPrimaryMetrics } from '../src/report/templates/frontal.js';
import { renderSagittalPrimaryMetrics } from '../src/report/templates/sagittal.js';

test('missing frontal metrics are unmeasured and calibrated speed carries units', () => {
  const summary = createReportSummary({
    analysisData: [{ symmetry: null, cadence: null, trunk: 0 }], calibratedSpeed: .8
  });
  const html = renderFrontalPrimaryMetrics(summary);
  assert.match(html, /歩行速度（距離・時間）/);
  assert.match(html, /0\.80 m\/s/);
  assert.match(html, /ステップ時間の対称性/);
  assert.match(html, /未計測/);
  assert.match(html, /0\.0°/);
  assert.doesNotMatch(html, /0\.0 %|正常範囲/);
});

test('sagittal report displays zero flexion without alert and leaves unavailable side unmeasured', () => {
  const summary = createReportSummary({ analysisPlane: 'sagittal', analysisData: [{ leftKnee: 0 }] });
  const html = renderSagittalPrimaryMetrics(summary);
  assert.match(html, /膝関節平均屈曲角（伸展時0°）/);
  assert.match(html, /0\.0°/);
  assert.match(html, /平均屈曲（右）[\s\S]+未計測/);
  assert.match(html, /骨盤前後傾はこの撮影方法では算出しません/);
  assert.doesNotMatch(html, /要注意|立脚終期|遊脚期/);
});

test('peak cards require two strides independently for each side', () => {
  const summary = createReportSummary({
    analysisPlane: 'sagittal', analysisData: [{ leftKnee: 0, rightKnee: 34 }],
    kneePeaks: {
      leftStrideCount: 2, rightStrideCount: 1,
      leftMaxFlexionMedian: 62.5, leftMinFlexionMedian: 0,
      rightMaxFlexionMedian: 83.5, rightMinFlexionMedian: 10
    }
  });
  const html = renderSagittalPrimaryMetrics(summary);
  assert.match(html, /最大屈曲（左）[\s\S]+62\.5°/);
  assert.doesNotMatch(html, /83\.5°/);
});
