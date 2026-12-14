import test from 'node:test';
import assert from 'node:assert/strict';
import { createReportSummary } from '../src/report/summary.js';
import { buildReportHtml } from '../src/report/render.js';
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

test('sagittal report displays zero flexion without an alert or same-frame difference', () => {
  const summary = createReportSummary({ analysisPlane: 'sagittal', analysisData: [{ leftKnee: 0 }] });
  const html = buildReportHtml(summary);
  assert.match(html, /膝の伸展を 0°/);
  assert.match(html, /膝屈曲角<\/th>\s+<td>0\.0<\/td>\s+<td>未計測/);
  assert.doesNotMatch(html, /<th>左右差<\/th>|同じフレームで計測/);
  assert.match(html, /映像上の姿勢点から算出したフレーム平均/);
  assert.doesNotMatch(html, /要注意|立脚終期|遊脚期/);
});

test('the knee cycle table requires two strides independently for each side', () => {
  const summary = createReportSummary({
    analysisPlane: 'sagittal', analysisData: [{ leftKnee: 0, rightKnee: 34 }],
    kneePeaks: {
      leftStrideCount: 2, rightStrideCount: 1, cameraNearSide: 'left',
      leftMaxFlexionMedian: 62.5, leftMinFlexionMedian: 0,
      rightMaxFlexionMedian: 83.5, rightMinFlexionMedian: 10
    }
  });
  const html = renderSagittalPrimaryMetrics(summary);
  assert.match(html, /左（手前）<\/th>\s+<td>2<\/td>\s+<td>62\.5<\/td>/);
  assert.match(html, /右<\/th>\s+<td>1<\/td>\s+<td>未計測<\/td>/);
  assert.doesNotMatch(html, /83\.5/);
});

test('the chosen near side comes first, and cycle ROM is separate from phase-matched knee difference', () => {
  const summary = createReportSummary({
    analysisPlane: 'sagittal', analysisData: [{ elapsedMs: 0 }],
    kneePeaks: {
      leftStrideCount: 4, rightStrideCount: 3, cameraNearSide: 'right',
      leftRomMedian: 40, rightRomMedian: 55, samePhaseDifferenceDeg: 9.3, pairedCycleCount: 2
    }
  });
  const html = renderSagittalPrimaryMetrics(summary);
  assert.ok(html.indexOf('右（手前）</th>') < html.indexOf('左</th>'));
  assert.match(html, /右（手前）<\/th>[\s\S]+55\.0<\/td>/);
  assert.match(html, /同じ歩行周期の割合で比べた膝屈曲の左右差（参考） 9\.3°（2 組）/);
});

test('frontal report distinguishes the available directional means from a withheld symmetry estimate', () => {
  const summary = createReportSummary({
    analysisData: [],
    temporal: {
      cadenceSpm: 120, acceptedIntervals: 4, symmetryPct: null, symmetryReason: 'insufficient-continuous-directions',
      leftToRight: { count: 2, meanMs: 490 }, rightToLeft: { count: 2, meanMs: 510 }
    }
  });
  const html = buildReportHtml(summary);
  assert.match(html, /0\.490 秒（2 区間）/);
  assert.match(html, /対称性の未計測理由　連続した歩行の中で、左→右・右→左の間隔が各2区間必要です。/);
  assert.doesNotMatch(html, /カメラの傾き/);
});
