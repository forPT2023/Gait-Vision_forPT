import test from 'node:test';
import assert from 'node:assert/strict';

import { createPdfShareFile, layoutReportPages, sharePdfFile, usesIOSPdfSave } from '../src/report/pdf.js';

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

test('PDF share mode includes iPad desktop user agents without requiring the sharing API', () => {
  assert.equal(usesIOSPdfSave({ userAgent: 'iPhone Safari' }), true);
  assert.equal(usesIOSPdfSave({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(usesIOSPdfSave({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 }), false);
  assert.equal(usesIOSPdfSave({ userAgent: 'Android' }), false);
});

test('PDF sharing offers a named PDF File and calls native share from the second action', async () => {
  const blob = new Blob(['%PDF-1.3'], { type: 'application/pdf' });
  let shared;
  const navigatorRef = {
    canShare({ files }) { return files[0].type === 'application/pdf'; },
    share(payload) { shared = payload; return Promise.resolve(); }
  };
  const file = createPdfShareFile({ blob, filename: 'gait_report_TEST.pdf', navigatorRef });
  assert.equal(shared, undefined);
  assert.equal(await file.text(), '%PDF-1.3');
  const completion = sharePdfFile({ file, navigatorRef });
  assert.deepEqual(shared, { title: 'gait_report_TEST.pdf', files: [file] });
  assert.equal(await completion, 'shared');
});

test('cancelling a share keeps the same PDF available while an unsupported share can offer the separate tab', async () => {
  const blob = new Blob(['%PDF-1.3']);
  const file = new File([blob], 'test.pdf', { type: 'application/pdf' });
  const rejected = name => ({ share: () => Promise.reject(new DOMException('sharing rejected', name)) });
  assert.equal(await sharePdfFile({ file, navigatorRef: rejected('AbortError') }), 'cancelled');
  assert.equal(await sharePdfFile({ file, navigatorRef: rejected('NotAllowedError') }), 'unavailable');
  assert.equal(createPdfShareFile({ blob, filename: file.name, navigatorRef: {
    share() {}, canShare: () => false
  } }), null);
  assert.equal(createPdfShareFile({ blob, filename: file.name, navigatorRef: {} }), null);
});
