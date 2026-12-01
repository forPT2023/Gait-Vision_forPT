import test from 'node:test';
import assert from 'node:assert/strict';
import { createChartController, toChartPoint, adjustChartYRange } from '../src/ui/charts.js';
import { CHART_DEFINITIONS, CHART_WINDOW_SECONDS, CHART_POINT_LIMIT } from '../src/config/charts.js';

function createCharts() {
  const instances = {};
  let resets = 0;
  class FakeChart {
    constructor(id, { data, options }) {
      this.data = data;
      this.options = options;
      this.updates = 0;
      instances[id] = this;
    }
    update() { this.updates++; }
  }
  const controller = createChartController({ ChartCtor: FakeChart,
    document: { getElementById: id => id }, now: () => 0, notifyReset: () => { resets++; } });
  controller.initCharts();
  return { controller, instances, getResets: () => resets };
}

test('chart points distinguish real zero from an invalid or missing sample', () => {
  assert.deepEqual(toChartPoint(3, 0), { x: 3, y: 0 });
  assert.deepEqual(toChartPoint(2, NaN), { x: 2, y: null });
});

test('live chart uses elapsed seconds, draws explicit gaps, and finalizes the last update on pause', () => {
  const { controller, instances } = createCharts();
  const cadence = instances['chart-cadence'];
  const symmetry = instances['chart-symmetry'];
  assert.equal(cadence.options.scales.x.type, 'linear');
  controller.updateCharts({ elapsedMs: 0, cadence: 100 });
  assert.equal(cadence.data.datasets[0].data.length, 0);
  controller.startCharts();
  controller.updateCharts({ elapsedMs: 10, cadence: 110, symmetry: null });
  controller.updateCharts({ elapsedMs: 110, cadence: 112, symmetry: 90 });
  controller.updateCharts({ elapsedMs: 1010, cadence: 120, symmetry: 100 });
  controller.pauseCharts();
  controller.updateCharts({ elapsedMs: 1110, cadence: 111 });
  assert.deepEqual(symmetry.data.datasets[0].data.map(p => p.y), [null, 90, null, 100]);
  assert.equal(cadence.data.datasets[0].data.at(-1).x, 1.01);
  assert.equal(symmetry.options.spanGaps, false);
  assert.equal(cadence.updates, 2);
});

test('chart retains only its rolling time window and has a hard series bound', () => {
  const { controller, instances } = createCharts();
  controller.startCharts();
  for (let i = 0; i < 3500; ++i) controller.updateCharts({ elapsedMs: i * 10, cadence: 100 });
  const chart = instances['chart-cadence'];
  const points = chart.data.datasets[0].data;
  assert.ok(points.length <= CHART_POINT_LIMIT);
  assert.ok(points[0].x >= points.at(-1).x - CHART_WINDOW_SECONDS);
});

test('silent reset clears old elapsed times and range while retaining active state', () => {
  const { controller, instances, getResets } = createCharts();
  controller.startCharts();
  controller.updateCharts({ elapsedMs: 1000, cadence: 200 });
  assert.ok(instances['chart-cadence'].options.scales.y.max > 160);
  controller.resetCharts({ notify: false });
  controller.updateCharts({ elapsedMs: 50, cadence: 15 });
  assert.equal(getResets(), 0);
  assert.equal(instances['chart-cadence'].options.scales.y.max, 160);
  assert.deepEqual(instances['chart-cadence'].data.datasets[0].data, [{ x: .05, y: 15 }]);
  controller.resetCharts();
  assert.equal(getResets(), 1);
});

test('chart y range leaves null values unplotted', () => {
  const y = { min: 60, max: 140 };
  adjustChartYRange({ chart: { options: { scales: { y } } }, nextValue: null, definition: CHART_DEFINITIONS.ankle });
  assert.deepEqual(y, { min: 60, max: 140 });
});
