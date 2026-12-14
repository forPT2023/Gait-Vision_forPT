import assert from 'node:assert/strict';
import test from 'node:test';
import { LM } from '../src/analysis/constants.js';
import { createFootAngleRefiner } from '../src/analysis/footAngleRefinement.js';

const width = 260;
const height = 180;

function landmarks(shift, { error = 0, oppositeToeX = 190, verticalError = 0, toeError = 0 } = {}) {
  const points = [];
  const point = (x, y) => ({ x: (x + shift) / width, y: y / height, z: 0, visibility: 1 });
  points[LM.LEFT_KNEE] = point(100, 52);
  points[LM.LEFT_ANKLE] = point(101 + error, 113 + verticalError);
  points[LM.LEFT_HEEL] = point(94, 126);
  points[LM.LEFT_FOOT_INDEX] = point(122 + toeError, 125);
  points[LM.RIGHT_FOOT_INDEX] = point(oppositeToeX, 125);
  return points;
}

function canvas(shift, flat = false) {
  return {
    getImageData(left, top, w, h) {
      assert.ok(w * h < 95_000);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const sourceX = left + x - shift;
          const sourceY = top + y;
          const value = flat ? 110 : 120 + 35 * Math.sin((sourceX + sourceY) * 0.21) +
            40 * Math.cos((sourceX * 2 - sourceY) * 0.16) + 18 * Math.cos(sourceY * 0.56);
          const i = 4 * (y * w + x);
          data[i] = data[i + 1] = data[i + 2] = value;
          data[i + 3] = 255;
        }
      }
      return { data };
    }
  };
}

function start() {
  return createFootAngleRefiner({ width, height, cameraNearSide: 'left' });
}

function update(refiner, frame, options = {}) {
  const shift = frame * 4;
  return refiner.update({
    timestamp: frame * 33,
    context: options.context ?? canvas(shift, options.flat),
    landmarks: landmarks(shift, options),
    reliability: { left: options.reliable ?? true, right: true }
  });
}

test('tracks two earlier ankle observations when the independent toe agrees', () => {
  const refiner = start();
  assert.equal(update(refiner, 0), null);
  assert.equal(update(refiner, 1), null);
  assert.equal(update(refiner, 2), null);
  const result = update(refiner, 3, { error: 9 });
  const refined = result?.ankleOverrides.left;
  assert.ok(refined);
  assert.ok(Math.abs(refined.x - 113) < 1);
  assert.ok(Math.abs(refined.y - 113) < 1);
  assert.equal(refined.toe, undefined);
  assert.deepEqual(result.ankleAngleUnavailable, {});
});

test('never uses a refinement for overlapping toes, low texture or uncertain laterality', () => {
  for (const scenario of [{ flat: true }, { oppositeToeX: 126 }, { reliable: false }]) {
    const refiner = start();
    for (let f = 0; f < 3; f++) update(refiner, f, scenario);
    assert.equal(update(refiner, 3, { ...scenario, error: 9 }), null);
  }
});

test('does not re-use motion across timing gaps or unavailable pixels', () => {
  const refiner = start();
  for (let f = 0; f < 3; f++) update(refiner, f);
  assert.equal(update(refiner, 3, { error: 9, context: { getImageData() { throw new Error('readback unavailable'); } } }), null);
  assert.equal(update(refiner, 4, { error: 9 }), null);
  assert.equal(update(refiner, 7, { error: 9 }), null);
  refiner.reset();
  assert.equal(update(refiner, 8, { error: 9 }), null);
});

test('rejects a texture match too far across the projected shank axis', () => {
  const refiner = start();
  for (let f = 0; f < 3; f++) update(refiner, f);
  const result = update(refiner, 3, { error: 17 });
  assert.deepEqual(result.ankleOverrides, {});
  assert.equal(result.ankleAngleUnavailable.left, 'foot-motion-conflict');
});

test('rejects a texture match that changes the projected shank length beyond the patch', () => {
  const refiner = start();
  for (let f = 0; f < 3; f++) update(refiner, f);
  const result = update(refiner, 3, { verticalError: 17 });
  assert.deepEqual(result.ankleOverrides, {});
  assert.equal(result.ankleAngleUnavailable.left, 'foot-motion-conflict');
});

test('recovers the ankle and toe together after two earlier pose-toe confirmations', () => {
  const refiner = start();
  for (let f = 0; f < 3; f++) update(refiner, f);
  const result = update(refiner, 3, { error: 14, toeError: 16 });
  const refined = result?.ankleOverrides.left;
  assert.ok(refined?.toe);
  assert.ok(Math.abs(refined.x - 113) < 1);
  assert.ok(Math.abs(refined.y - 113) < 1);
  assert.ok(Math.abs(refined.toe.x - 134) < 1);
  assert.ok(Math.abs(refined.toe.y - 125) < 1);
  assert.deepEqual(result.ankleAngleUnavailable, {});
});

test('keeps unconfirmed motion from supplying a replacement toe', () => {
  const refiner = start();
  update(refiner, 0);
  update(refiner, 1);
  assert.equal(update(refiner, 2, { error: 14, toeError: 16 }), null);
});

test('withholds an angle when paired motion and the projected foot length conflict', () => {
  const refiner = start();
  for (let f = 0; f < 4; f++) update(refiner, f);
  const result = update(refiner, 4, { error: -4, toeError: 28 });
  assert.deepEqual(result.ankleOverrides, {});
  assert.equal(result.ankleAngleUnavailable.left, 'foot-motion-conflict');
});
