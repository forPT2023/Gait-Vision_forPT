import { renderMetricCard } from '../metricCard.js';

function card(label, value, digits = 1, unit = '°', available = true) {
  return renderMetricCard({
    label, available: available && Number.isFinite(value),
    value: Number.isFinite(value) ? value.toFixed(digits) + unit : ''
  });
}

export function renderSagittalPrimaryMetrics(summary) {
  const peaks = summary.kneePeaks;
  const showLeft = (peaks?.leftStrideCount ?? 0) >= 2;
  const showRight = (peaks?.rightStrideCount ?? 0) >= 2;
  const peakSection = (showLeft || showRight) ? `
    <h2>🦵 膝屈曲角の最大・最小（ストライド中央値）</h2>
    <p>対象ストライド 左 ${peaks.leftStrideCount}・右 ${peaks.rightStrideCount}。同じ足の2回の接地の間で集計しています。</p>
    <div class="report-metrics">
      ${card('最大屈曲（左）', peaks.leftMaxFlexionMedian, 1, '°', showLeft)}
      ${card('最大屈曲（右）', peaks.rightMaxFlexionMedian, 1, '°', showRight)}
      ${card('最小屈曲（左）', peaks.leftMinFlexionMedian, 1, '°', showLeft)}
      ${card('最小屈曲（右）', peaks.rightMinFlexionMedian, 1, '°', showRight)}
    </div>` : '<p>膝屈曲角の最大・最小を表示するには、少なくとも片側で2ストライド以上が必要です。</p>';

  return `${peakSection}
    <h2>📊 膝関節平均屈曲角（伸展時0°）</h2>
    <div class="report-metrics">
      ${card('平均屈曲（左）', summary.avgLeftKnee, 1, '°', summary.metricAvailability.leftKnee)}
      ${card('平均屈曲（右）', summary.avgRightKnee, 1, '°', summary.metricAvailability.rightKnee)}
      ${card('平均左右差（同時に検出したフレーム）', summary.kneeDiff)}
    </div>
    <h2>補助指標</h2>
    <div class="report-metrics">
      ${card('歩行速度（距離・時間）', summary.avgSpeed, 2, ' m/s', summary.metricAvailability.speed)}
      ${card('ケイデンス', summary.avgCadence, 0, ' spm', summary.metricAvailability.cadence)}
    </div>
    <p>骨盤前後傾はこの撮影方法では算出しません。股関節・足首の角度は映像から推定した幾何学的な角度です。</p>
  `;
}
