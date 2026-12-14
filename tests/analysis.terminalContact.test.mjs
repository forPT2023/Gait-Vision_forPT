import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../src/analysis/constants.js';
import {
  captureTerminalContactRegion, estimateTerminalContactTime, planTerminalContactReview
} from '../src/analysis/terminalContact.js';

const SIZE = { canvasWidth: 200, canvasHeight: 200 };
const TERMINAL_INDEX = 10;
const timeAt = index => Math.round(index * 1000 / 30);
const TERMINAL = { type: 'right_heel_strike', timestamp: timeAt(TERMINAL_INDEX) };

function footPositions(settleIndex) {
  return Array.from({ length: 16 }, (_, i) => Math.min(i, settleIndex) * 4);
}

function observations(displacements) {
  return displacements.map((shift, index) => {
    const landmarks = Array(33).fill(null);
    const point = (x, y) => ({ x: x / 200, y: y / 200, visibility: 0.9 });
    landmarks[LM.LEFT_SHOULDER] = point(111, 55);
    landmarks[LM.RIGHT_SHOULDER] = point(89, 55);
    landmarks[LM.LEFT_HIP] = point(108, 105);
    landmarks[LM.RIGHT_HIP] = point(92, 105);
    landmarks[LM.LEFT_ANKLE] = point(104, 128);
    landmarks[LM.LEFT_HEEL] = point(106, 135);
    landmarks[LM.RIGHT_ANKLE] = point(93, 120 + shift);
    landmarks[LM.RIGHT_HEEL] = point(92, 130 + shift);
    landmarks[LM.RIGHT_FOOT_INDEX] = point(94, 145 + shift);
    return { timestamp: timeAt(index), landmarks, contactUsable: true };
  });
}

function measure(floorMotion) {
  const plan = planTerminalContactReview(observations(floorMotion), TERMINAL, SIZE);
  assert.ok(plan);
  const regions = floorMotion.slice(plan.startIndex, plan.endIndex + 1).map(shift => {
    const context = { getImageData(x, y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
        const px = x + i;
        const py = y + j - shift;
        const value = 126 + 22 * Math.sin(px * 0.51) + 22 * Math.sin(py * 0.52) +
          28 * Math.sin(px * 0.31 + py * 0.34);
        data.set([value, value, value, 255], 4 * (j * width + i));
      }
      return { data };
    } };
    return captureTerminalContactRegion(context, plan);
  });
  return { plan, regions };
}

test('requires a visible, contiguous source window on both sides of the terminal contact', () => {
  const frames = observations(footPositions(7));
  const plan = planTerminalContactReview(frames, TERMINAL, SIZE);
  assert.equal(plan.startIndex, 3);
  assert.equal(plan.endIndex, 13);
  assert.equal(planTerminalContactReview(frames.slice(0, 13), TERMINAL, SIZE), null);
  assert.equal(planTerminalContactReview(frames, { ...TERMINAL, timestamp: TERMINAL.timestamp + 1 }, SIZE), null);
  frames[12].contactUsable = false;
  assert.equal(planTerminalContactReview(frames, TERMINAL, SIZE), null);
});

test('moves an unsupported terminal contact to an earlier observed shoe slowdown', () => {
  const { plan, regions } = measure(footPositions(7));
  assert.equal(estimateTerminalContactTime(plan, regions), timeAt(7));
});

test('preserves supported or uncertain terminal contacts', () => {
  for (const displacements of [footPositions(10), footPositions(0)]) {
    const { plan, regions } = measure(displacements);
    assert.equal(estimateTerminalContactTime(plan, regions), TERMINAL.timestamp);
    assert.equal(estimateTerminalContactTime(plan, regions.slice(0, -1)), TERMINAL.timestamp);
  }
});
