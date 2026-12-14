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
    <h2>歩行指標</h2>
    <div class="report-metrics">
      ${items.map(([key, label, number, digits, unit]) => renderMetricCard({
        label, available: summary.metricAvailability[key] && Number.isFinite(number),
        value: Number.isFinite(number) ? number.toFixed(digits) + unit : ''
      })).join('')}
    </div>
    ${summary.metricAvailability.symmetry ? '<p>対称性は、左右方向の平均ステップ時間の短い方を長い方で割った割合です。</p>' : ''}
    ${summary.metricAvailability.trunk ? '<p>体幹側方傾斜は映像上の傾きで、カメラの傾きにも影響されます。</p>' : ''}
  `;
}
