export const CHART_WINDOW_SECONDS = 20;
export const CHART_POINT_LIMIT = 1200;

export const CHART_DEFINITIONS = {
  cadence: {
    elementId: 'chart-cadence',
    datasets: [{ label: 'ケイデンス (steps/min)', borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.1)' }],
    y: { min: 0, max: 160 }
  },
  symmetry: {
    elementId: 'chart-symmetry',
    datasets: [{ label: 'ステップ時間の対称性 (%)', borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.1)' }],
    y: { min: 0, max: 110 }
  },
  trunk: {
    elementId: 'chart-trunk',
    datasets: [{ label: '体幹側方傾斜 (°)', borderColor: '#ef4444', backgroundColor: 'rgba(239, 68, 68, 0.1)' }],
    y: { min: 0, max: 30 }
  },
  knee: {
    elementId: 'chart-knee',
    datasets: [
      { label: '左膝屈曲 (°)', borderColor: '#3b82f6', backgroundColor: 'rgba(59, 130, 246, 0.1)' },
      { label: '右膝屈曲 (°)', borderColor: '#8b5cf6', backgroundColor: 'rgba(139, 92, 246, 0.1)' }
    ],
    y: { min: 0, max: 90 }
  },
  hip: {
    elementId: 'chart-hip',
    datasets: [
      { label: '左 体幹–大腿角 (°)', borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.1)' },
      { label: '右 体幹–大腿角 (°)', borderColor: '#14b8a6', backgroundColor: 'rgba(20, 184, 166, 0.1)' }
    ],
    y: { min: 0, max: 180 }
  },
  ankle: {
    elementId: 'chart-ankle',
    datasets: [
      { label: '左 下腿–足部角 (°)', borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.1)' },
      { label: '右 下腿–足部角 (°)', borderColor: '#f97316', backgroundColor: 'rgba(249, 115, 22, 0.1)' }
    ],
    y: { min: 60, max: 140 }
  }
};
