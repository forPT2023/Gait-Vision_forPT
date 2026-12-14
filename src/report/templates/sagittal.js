import { renderMetricCard } from '../metricCard.js';
import { cameraSideLabel } from '../quality.js';

function card(label, value, digits = 1, unit = '°', available = true) {
  return renderMetricCard({
    label, available: available && Number.isFinite(value),
    value: Number.isFinite(value) ? value.toFixed(digits) + unit : ''
  });
}

function renderKneeCycles(peaks) {
  const nearSide = peaks?.cameraNearSide;
  const nearLabel = cameraSideLabel(nearSide);
  const sides = [
    ['left', '左', peaks?.leftStrideCount ?? 0],
    ['right', '右', peaks?.rightStrideCount ?? 0]
  ];
  if (nearSide === 'right') sides.reverse();
  const angle = (side, key, count) => {
    const value = peaks?.[side + key];
    return count >= 2 && Number.isFinite(value) ? value.toFixed(1) : '未計測';
  };
  const rows = sides.map(([side, label, count]) => `
    <tr>
      <th scope="row">${label}${nearSide === side ? '（手前）' : ''}</th>
      <td>${count}</td>
      <td>${angle(side, 'MaxFlexionMedian', count)}</td>
      <td>${angle(side, 'MinFlexionMedian', count)}</td>
      <td>${angle(side, 'RomMedian', count)}</td>
    </tr>
  `).join('');
  const anyMeasured = sides.some(([, , count]) => count >= 2);
  const pairedDifferenceText = Number.isFinite(peaks?.samePhaseDifferenceDeg)
    ? '<p>同じ歩行周期の割合で比べた膝屈曲の左右差（参考） ' + peaks.samePhaseDifferenceDeg.toFixed(1) +
      '°（' + (peaks.pairedCycleCount ?? 0) + ' 組）。</p>'
    : '';
  return `
    <h2>膝屈曲（歩行周期ごとの中央値・参考）</h2>
    ${anyMeasured ? `
      <table class="report-table">
        <thead>
          <tr><th scope="col">側</th><th scope="col">採用周期</th><th scope="col">最大（°）</th><th scope="col">最小（°）</th><th scope="col">振れ幅（°）</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      ${nearLabel ? '' : '<p>撮影側が未指定です。</p>'}
      ${sides.some(([, , count]) => count < 2) ? '<p>片側につき2周期以上で集計します。</p>' : ''}
    ` : '<p>有効な歩行周期が不足しています（左 ' + (peaks?.leftStrideCount ?? 0) +
      '・右 ' + (peaks?.rightStrideCount ?? 0) + ' 周期）。</p>'}
    ${pairedDifferenceText}
  `;
}

export function renderSagittalPrimaryMetrics(summary) {
  const timing = summary.temporal?.basis === 'visual' ? '目視' : '推定';
  return `
    ${renderKneeCycles(summary.kneePeaks)}
    <h2>歩行指標</h2>
    <div class="report-metrics">
      ${card('歩行速度（距離・時間）', summary.avgSpeed, 2, ' m/s', summary.metricAvailability.speed)}
      ${card('ケイデンス（' + timing + '）', summary.avgCadence, 0, ' 歩/分', summary.metricAvailability.cadence)}
    </div>
  `;
}
