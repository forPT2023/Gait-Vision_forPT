import test from 'node:test';
import assert from 'node:assert/strict';

import { layoutReportPages } from '../src/report/pdf.js';

test('paper pagination keeps sagittal chart and table sections together', () => {
  assert.deepEqual(layoutReportPages({
    height: 2300,
    usableHeight: 1046,
    // Metadata and metrics, then stand-alone charts, detail table, and comments.
    sectionStarts: [320, 522, 815, 1031, 1288, 1460, 1780]
  }), [
    { offset: 0, height: 1031 },
    { offset: 1031, height: 749 },
    { offset: 1780, height: 520 }
  ]);
});

test('height and break rounding neither omits nor duplicates source rows', () => {
  const ranges = layoutReportPages({
    height: 310.7, usableHeight: 100.7, sectionStarts: [200.5, 38.8, 38.8, -1, NaN]
  });
  assert.deepEqual(ranges, [
    { offset: 0, height: 38 }, { offset: 38, height: 100 }, { offset: 138, height: 62 },
    { offset: 200, height: 100 }, { offset: 300, height: 11 }
  ]);
});

test('layout rejects report width or height with no printable rows', () => {
  assert.throws(() => layoutReportPages({ height: 0, usableHeight: 1046 }), /ページサイズ/);
  assert.throws(() => layoutReportPages({ height: 1200, usableHeight: .3 }), /表示領域/);
});
