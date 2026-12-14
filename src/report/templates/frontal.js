import { renderMetricCard } from '../metricCard.js';

export function renderFrontalPrimaryMetrics(summary) {
  const timing = summary.temporal?.basis === 'visual' ? '目視' : '推定';
  const items = [
    ['speed', '歩行速度（距離・時間）', summary.avgSpeed, 2, ' m/s'],
    ['cadence', `ケイデンス（${timing}）`, summary.avgCadence, 0, ' 歩/分'],
    ['symmetry', `ステップ時間の対称性（${timing}）`, summary.avgSymmetry, 1, ' %'],
    ['trunk', '体幹側方傾斜（参考）', summary.avgTrunk, 1, '°']
  ];
  return `
    <h2>📊 主要指標</h2>
    <div class="report-metrics">
      ${items.map(([key, label, number, digits, unit]) => renderMetricCard({
        label, available: summary.metricAvailability[key] && Number.isFinite(number),
        value: Number.isFinite(number) ? number.toFixed(digits) + unit : ''
      })).join('')}
    </div>
    <p>ステップ時間の対称性は左→右・右→左の平均時間のうち、短い方を長い方で割った割合です。連続した歩行内で各方向2区間以上を確認し、同じ件数ずつ使います。</p>
    <p>体幹側方傾斜は、映像上で左右の肩の中点と左右の股関節の中点を結ぶ線の傾きの大きさです。カメラの傾きの影響を受けます。</p>
  `;
}
