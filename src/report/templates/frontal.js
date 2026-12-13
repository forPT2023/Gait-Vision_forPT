import { renderMetricCard } from '../metricCard.js';

export function renderFrontalPrimaryMetrics(summary) {
  const items = [
    ['speed', '歩行速度（距離・時間）', summary.avgSpeed, 2, ' m/s'],
    ['cadence', 'ケイデンス（推定）', summary.avgCadence, 0, ' 歩/分'],
    ['symmetry', 'ステップ時間の対称性（推定）', summary.avgSymmetry, 1, ' %'],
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
    <p>歩行速度は入力した距離と通過時刻から算出します。ステップ時間の対称性は左右両方向への平均ステップ時間を比較した割合です。歩幅や荷重の対称性は含みません。</p>
  `;
}
