export function cameraSideLabel(side) {
  return side === 'left' ? '左' : side === 'right' ? '右' : null;
}

export function formatCoverage(coverage) {
  if (!Number.isFinite(coverage?.coverageRatio)) return coverage ? '時間カバー率未計測（解析時間が不明）' : '';
  return '時間カバー率 ' + (coverage.coverageRatio * 100).toFixed(1) +
    '%（評価に使えた時間 ' + (coverage.observedMs / 1000).toFixed(2) +
    ' / ' + (coverage.expectedMs / 1000).toFixed(2) + ' 秒）' +
    ' ／ 最長の欠測 ' + (coverage.longestUncoveredMs / 1000).toFixed(2) + ' 秒';
}

export function formatContactCoverage(coverage) {
  if (!Number.isFinite(coverage?.coverageRatio)) return '';
  return '両足の追跡 ' + (coverage.coverageRatio * 100).toFixed(1) + '%（' +
    (coverage.observedMs / 1000).toFixed(2) + ' / ' + (coverage.expectedMs / 1000).toFixed(2) +
    ' 秒）。追跡できなかった最長区間 ' + (coverage.longestUncoveredMs / 1000).toFixed(2) + ' 秒。';
}

export function formatCalibration(calibration) {
  if (!calibration) return '';
  const { distanceMeters, startSec, endSec } = calibration;
  if (![distanceMeters, startSec, endSec].every(Number.isFinite)) return '';
  return '実測距離 ' + distanceMeters.toFixed(2) + ' m、動画の通過時刻 ' +
    startSec.toFixed(3) + ' ～ ' + endSec.toFixed(3) + ' 秒（' + (endSec - startSec).toFixed(3) + ' 秒）';
}

export function formatStepDirection(direction) {
  if (!direction || !Number.isInteger(direction.count)) return '未計測';
  const count = direction.count + ' 区間';
  return Number.isFinite(direction.meanMs) ? (direction.meanMs / 1000).toFixed(3) + ' 秒（' + count + '）' : count + '（平均なし）';
}

export function formatSymmetryBasis(temporal) {
  const leftToRight = temporal?.symmetryLeftToRight;
  const rightToLeft = temporal?.symmetryRightToLeft;
  return leftToRight?.count > 0 && rightToLeft?.count > 0
    ? '対称性に使った間隔は左→右 ' + formatStepDirection(leftToRight) +
      '、右→左 ' + formatStepDirection(rightToLeft) + ' です。'
    : '';
}

export function temporalUnavailableText(reason) {
  if (reason === 'unknown-duration') return '解析区間の長さを取得できませんでした。';
  if (reason === 'no-frames') return '解析に使えたフレームがありません。';
  if (reason === 'insufficient-coverage') return '計測に使えた時間が不足しています。';
  if (reason === 'inconsistent-contacts') return '接地候補の間隔や左右が安定していません。映像で接地を確認してください。';
  if (reason === 'insufficient-directions') return '左→右・右→左のステップ間隔が各2区間必要です。';
  if (reason === 'insufficient-continuous-directions') return '連続した歩行の中で、左→右・右→左の間隔が各2区間必要です。';
  return '有効な接地間隔が不足しています。';
}
