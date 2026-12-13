import { CHART_DEFINITIONS, CHART_POINT_LIMIT, CHART_WINDOW_SECONDS } from '../config/charts.js';

export function toChartPoint(xValue, value) {
  return { x: xValue, y: Number.isFinite(value) ? value : null };
}

export function adjustChartYRange({ chart, nextValue, definition }) {
  const axis = chart?.options?.scales?.y;
  if (!axis || !definition?.y || !Number.isFinite(nextValue)) return;
  const min = axis.min ?? definition.y.min;
  const max = axis.max ?? definition.y.max;
  const padding = Math.max(1, (max - min) * 0.08);
  if (nextValue < min) axis.min = Math.max(0, Math.floor(nextValue - padding));
  if (nextValue > max) axis.max = Math.ceil(nextValue + padding);
}

const CHART_METRICS = {
  cadence: ['cadence'], symmetry: ['symmetry'], trunk: ['trunk'],
  knee: ['leftKnee', 'rightKnee'], hip: ['leftHip', 'rightHip'], ankle: ['leftAnkle', 'rightAnkle']
};

export function createChartController({
  ChartCtor, document, notifyReset = () => {}, now = () => performance.now()
}) {
  const charts = {};
  let active = false;
  let lastPointX = null;
  let lastRedraw = -Infinity;

  function initCharts() {
    if (!ChartCtor) return;
    for (const [key, definition] of Object.entries(CHART_DEFINITIONS)) {
      const canvas = document.getElementById(definition.elementId);
      if (!canvas) continue;
      charts[key]?.destroy();
      charts[key] = new ChartCtor(canvas, {
        type: 'line',
        data: { datasets: definition.datasets.map(dataset => ({ ...dataset, data: [] })) },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          parsing: false,
          spanGaps: false,
          scales: {
            x: {
              type: 'linear', min: 0, max: CHART_WINDOW_SECONDS,
              title: { display: true, text: '解析時間 (秒)', color: '#cbd5e1' },
              ticks: { color: '#94a3b8' }, grid: { color: '#334155' }
            },
            y: { ...definition.y, ticks: { color: '#94a3b8' }, grid: { color: '#334155' } }
          },
          plugins: { legend: { labels: { color: '#cbd5e1' } } },
          elements: { point: { radius: 1 }, line: { borderWidth: 2, tension: 0 } }
        }
      });
    }
  }

  function drawCharts() {
    for (const chart of Object.values(charts)) chart.update('none');
    lastRedraw = now();
  }

  function startCharts() {
    active = true;
  }

  function pauseCharts() {
    active = false;
    drawCharts();
  }

  function resetCharts({ notify = true } = {}) {
    lastPointX = null;
    for (const [key, chart] of Object.entries(charts)) {
      for (const dataset of chart.data.datasets) dataset.data = [];
      Object.assign(chart.options.scales.y, CHART_DEFINITIONS[key].y);
      Object.assign(chart.options.scales.x, { min: 0, max: CHART_WINDOW_SECONDS });
    }
    drawCharts();
    if (notify) notifyReset();
  }

  function updateCharts(dataPoint, { maxGapMs = 500, redraw = true } = {}) {
    if (!active || !Number.isFinite(dataPoint?.elapsedMs) || dataPoint.elapsedMs < 0) return;
    const x = dataPoint.elapsedMs / 1000;
    if (lastPointX !== null && x <= lastPointX) return;
    const windowStart = Math.max(0, x - CHART_WINDOW_SECONDS);
    for (const [key, chart] of Object.entries(charts)) {
      chart.options.scales.x.min = windowStart;
      chart.options.scales.x.max = windowStart + CHART_WINDOW_SECONDS;
      for (const [index, metric] of CHART_METRICS[key].entries()) {
        const series = chart.data.datasets[index].data;
        const value = dataPoint[metric];
        if (lastPointX !== null && (x - lastPointX) * 1000 > maxGapMs && series.at(-1)?.y !== null) {
          series.push(toChartPoint((lastPointX + x) / 2, null));
        }
        series.push(toChartPoint(x, value));
        while (series.length > CHART_POINT_LIMIT || series[0].x < windowStart) series.shift();
        adjustChartYRange({ chart, nextValue: value, definition: CHART_DEFINITIONS[key] });
      }
    }
    lastPointX = x;
    if (redraw && now() - lastRedraw >= 100) drawCharts();
  }

  function showAnalysis(frames, { maxGapMs } = {}) {
    resetCharts({ notify: false });
    startCharts();
    for (const frame of frames.slice(-CHART_POINT_LIMIT)) updateCharts(frame, { maxGapMs, redraw: false });
    pauseCharts();
  }

  return { initCharts, startCharts, pauseCharts, resetCharts, updateCharts, showAnalysis };
}
