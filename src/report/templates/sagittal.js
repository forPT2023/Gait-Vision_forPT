import { renderMetricCard } from '../metricCard.js';
import { cameraSideLabel } from '../quality.js';

function card(label, value, digits = 1, unit = '°', available = true) {
  return renderMetricCard({
    label, available: available && Number.isFinite(value),
    value: Number.isFinite(value) ? value.toFixed(digits) + unit : ''
  });
}

function renderKneeCycles(peaks) {
  const nearSide = peaks?.cameraNearSide ?? null;
  const nearLabel = cameraSideLabel(nearSide);
  const sides = [
    ['left', '左', peaks?.leftStrideCount ?? 0],
    ['right', '右', peaks?.rightStrideCount ?? 0]
  ];
  if (nearSide === 'right') sides.reverse();
  const sideMetrics = ([side, label, count]) => {
    const tag = label + (nearSide === side ? '・手前' : nearLabel ? '・反対側、参考' : '・参考');
    return [
      card('最大屈曲（' + tag + '）', peaks[side + 'MaxFlexionMedian'], 1, '°', count >= 2),
      card('最小屈曲（' + tag + '）', peaks[side + 'MinFlexionMedian'], 1, '°', count >= 2),
      card('屈曲の振れ幅（' + tag + '）', peaks[side + 'RomMedian'], 1, '°', count >= 2)
    ].join('');
  };
  return `
    <h2>🦵 膝屈曲角と振れ幅（歩行周期ごとの中央値）</h2>
    <p>カメラに近い側: ${nearLabel || '未指定（両側とも参考）'}。採用周期 左 ${peaks?.leftStrideCount ?? 0}・右 ${peaks?.rightStrideCount ?? 0}。</p>
    ${sides.some(([, , count]) => count >= 2) ? `
      ${sides.map(side => '<div class="report-metrics">' + sideMetrics(side) + '</div>').join('')}
      <p>同じ足の接地から次の接地までの有効な周期を使います。振れ幅は各周期の最大角度と最小角度の差です。立脚期・遊脚期は区別しません。</p>
    ` : '<p>片側につき、有効な歩行周期が2つ以上あると表示します。</p>'}
    <p>${Number.isFinite(peaks?.samePhaseDifferenceDeg)
      ? '左右の膝屈曲波形の差（同じ歩行周期位相で比較、参考値）: ' + peaks.samePhaseDifferenceDeg.toFixed(1) + '°（' + (peaks.pairedCycleCount ?? 0) + ' 組）'
      : '左右の膝屈曲波形の比較は未計測です。カメラに近い側の指定と、採用できる左右の周期の組が2組以上必要です。'}</p>
    ${Number.isFinite(peaks?.samePhaseDifferenceDeg)
      ? '<p>各周期を0〜100%にそろえて、同じ割合での角度差を比べています。</p>' : ''}
  `;
}

export function renderSagittalPrimaryMetrics(summary) {
  return `
    ${renderKneeCycles(summary.kneePeaks)}
    <h2>補助指標</h2>
    <div class="report-metrics">
      ${card('歩行速度（距離・時間）', summary.avgSpeed, 2, ' m/s', summary.metricAvailability.speed)}
      ${card('ケイデンス（推定）', summary.avgCadence, 0, ' 歩/分', summary.metricAvailability.cadence)}
    </div>
    <p>骨盤前後傾はこの撮影方法では算出しません。股関節・足首の角度は映像から推定した参考角度です。</p>
  `;
}
