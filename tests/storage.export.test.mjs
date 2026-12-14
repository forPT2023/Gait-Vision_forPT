import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAnalysisCsv,
  buildCsvExportFilename,
  buildPdfReportFilename,
  downloadBlobFile,
  formatCompactDate,
  shareOrDownloadBlob
} from '../src/storage/export.js';

test('formatCompactDate returns YYYYMMDD for a UTC date', () => {
  assert.equal(
    formatCompactDate({ date: new Date('2026-03-23T12:34:56.000Z') }),
    '20260323'
  );
});

test('buildCsvExportFilename uses the shared compact date stamp', () => {
  assert.equal(
    buildCsvExportFilename({
      patientId: 'PT-0003',
      date: new Date('2026-03-23T12:34:56.000Z')
    }),
    'gait_PT-0003_20260323.csv'
  );
});

test('buildPdfReportFilename uses the shared compact date stamp', () => {
  assert.equal(
    buildPdfReportFilename({
      patientId: 'PT-0003',
      date: new Date('2026-03-23T12:34:56.000Z')
    }),
    'gait_report_PT-0003_20260323.pdf'
  );
});

test('buildCsvExportFilename sanitizes unsafe patient id characters', () => {
  assert.equal(
    buildCsvExportFilename({
      patientId: 'PT/00:03 *A?',
      date: new Date('2026-03-23T12:34:56.000Z')
    }),
    'gait_PT_00_03_A__20260323.csv'
  );
});

test('buildPdfReportFilename falls back when patient id is empty', () => {
  assert.equal(
    buildPdfReportFilename({
      patientId: '   ',
      date: new Date('2026-03-23T12:34:56.000Z')
    }),
    'gait_report_unknown_20260323.pdf'
  );
});

test('buildCsvExportFilename falls back when sanitization removes entire segment', () => {
  assert.equal(
    buildCsvExportFilename({
      patientId: '....',
      date: new Date('2026-03-23T12:34:56.000Z')
    }),
    'gait_unknown_20260323.csv'
  );
});

test('buildAnalysisCsv formats header, BOM, and metric rows', () => {
  const csv = buildAnalysisCsv([
    {
      elapsedMs: 123.6,
      speed: 1.23456,
      cadence: 98.76,
      symmetry: 87.65,
      trunk: 1.234,
      pelvis: 2.345,
      leftKnee: 10.123,
      rightKnee: 11.987,
      leftHip: 12.111,
      rightHip: 13.222,
      leftAnkle: 14.333,
      rightAnkle: 15.444
    }
  ]);

  assert.equal(
    csv,
    '\uFEFFelapsed_ms,speed_m_s,cadence_spm,symmetry_pct,trunk_deg,pelvis_deg,left_knee_deg,right_knee_deg,left_hip_deg,right_hip_deg,left_ankle_deg,right_ankle_deg\n'
      + '124,1.235,98.8,87.7,1.23,2.35,10.12,11.99,12.11,13.22,14.33,15.44\n'
  );
});

test('buildAnalysisCsv leaves missing and non-finite metrics empty', () => {
  const csv = buildAnalysisCsv([
    {
      timestamp: Number.NaN,
      speed: undefined,
      cadence: null,
      symmetry: Number.POSITIVE_INFINITY,
      trunk: 'x',
      pelvis: -1.234,
      leftKnee: undefined,
      rightKnee: null,
      leftHip: Number.NaN,
      rightHip: undefined,
      leftAnkle: '7.1',
      rightAnkle: Number.NEGATIVE_INFINITY
    }
  ], { bom: '' });

  assert.equal(
    csv,
    'elapsed_ms,speed_m_s,cadence_spm,symmetry_pct,trunk_deg,pelvis_deg,left_knee_deg,right_knee_deg,left_hip_deg,right_hip_deg,left_ankle_deg,right_ankle_deg\n'
      + '0,,,,,-1.23,,,,,,\n'
  );
});

test('buildAnalysisCsv returns header-only csv when analysisData is not an array', () => {
  const csv = buildAnalysisCsv(null, { bom: '' });
  assert.equal(
    csv,
    'elapsed_ms,speed_m_s,cadence_spm,symmetry_pct,trunk_deg,pelvis_deg,left_knee_deg,right_knee_deg,left_hip_deg,right_hip_deg,left_ankle_deg,right_ankle_deg\n'
  );
});

test('buildAnalysisCsv handles sparse/undefined rows without throwing', () => {
  const csv = buildAnalysisCsv([undefined], { bom: '' });
  assert.equal(
    csv,
    'elapsed_ms,speed_m_s,cadence_spm,symmetry_pct,trunk_deg,pelvis_deg,left_knee_deg,right_knee_deg,left_hip_deg,right_hip_deg,left_ankle_deg,right_ankle_deg\n'
      + '0,,,,,,,,,,,\n'
  );
});

test('CSV preserves a measured zero angle and separates calibrated segment speed from per-frame speed', () => {
  const [header, row] = buildAnalysisCsv([{ elapsedMs: 250, leftKnee: 0, cadence: null }], {
    bom: '', videoStartSec: 3, calibratedSpeed: 1.25
  }).split('\n');
  assert.match(header, /video_time_s,calibrated_segment_speed_m_s$/);
  const cells = row.split(',');
  assert.equal(cells[1], '');
  assert.equal(cells[2], '');
  assert.equal(cells[6], '0.00');
  assert.deepEqual(cells.slice(-2), ['3.250', '1.250']);
});

test('downloadBlobFile clicks a generated blob URL and revokes it later', () => {
  let created = null;
  let revoked = null;
  let clicked = false;
  let appended = 0;
  let removed = 0;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => {
    fn();
    return 1;
  };

  try {
    downloadBlobFile({
      blob: { size: 7 },
      filename: 'demo.csv',
      URLRef: {
        createObjectURL(blob) {
          created = blob;
          return 'blob:export';
        },
        revokeObjectURL(url) {
          revoked = url;
        }
      },
      documentRef: {
        body: {
          appendChild() {
            appended += 1;
          }
        },
        createElement(tag) {
          assert.equal(tag, 'a');
          return {
            href: '',
            download: '',
            isConnected: false,
            parentNode: {
              removeChild() {
                removed += 1;
              }
            },
            click() {
              clicked = true;
            }
          };
        }
      },
      revokeDelayMs: 12
    });
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.deepEqual(created, { size: 7 });
  assert.equal(revoked, 'blob:export');
  assert.equal(clicked, true);
  assert.equal(appended, 1);
  assert.equal(removed, 1);
});

test('downloadBlobFile rejects when URL or document APIs are unavailable', () => {
  assert.throws(
    () => downloadBlobFile({
      blob: { size: 1 },
      filename: 'x.csv',
      URLRef: null,
      documentRef: { createElement() {} }
    }),
    /URL API is unavailable/
  );

  assert.throws(
    () => downloadBlobFile({
      blob: { size: 1 },
      filename: 'x.csv',
      URLRef: { createObjectURL() { return 'blob:x'; }, revokeObjectURL() {} },
      documentRef: null
    }),
    /Document API is unavailable/
  );

  assert.throws(
    () => downloadBlobFile({
      blob: { size: 1 },
      filename: '   ',
      URLRef: { createObjectURL() { return 'blob:x'; }, revokeObjectURL() {} },
      documentRef: { createElement() { return { click() {} }; } }
    }),
    /Filename is required/
  );

  assert.throws(
    () => downloadBlobFile({
      blob: null,
      filename: 'x.csv',
      URLRef: { createObjectURL() { return 'blob:x'; }, revokeObjectURL() {} },
      documentRef: { createElement() { return { click() {} }; } }
    }),
    /Blob payload is required/
  );
});

test('downloadBlobFile still cleans up and revokes URL when click throws', () => {
  let revoked = null;
  let removed = 0;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => {
    fn();
    return 1;
  };

  try {
    assert.throws(
      () => downloadBlobFile({
        blob: { size: 1 },
        filename: 'x.csv',
        URLRef: {
          createObjectURL() {
            return 'blob:oops';
          },
          revokeObjectURL(url) {
            revoked = url;
          }
        },
        documentRef: {
          body: {
            appendChild() {}
          },
          createElement() {
            return {
              isConnected: false,
              parentNode: {
                removeChild() {
                  removed += 1;
                }
              },
              click() {
                throw new Error('click failed');
              }
            };
          }
        }
      }),
      /click failed/
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.equal(removed, 1);
  assert.equal(revoked, 'blob:oops');
});

test('downloadBlobFile removes appended link via document body when parentNode is unavailable', () => {
  let removed = 0;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => {
    fn();
    return 1;
  };

  try {
    downloadBlobFile({
      blob: { size: 1 },
      filename: 'x.csv',
      URLRef: {
        createObjectURL() {
          return 'blob:test';
        },
        revokeObjectURL() {}
      },
      documentRef: {
        body: {
          appendChild() {},
          removeChild() {
            removed += 1;
          }
        },
        createElement() {
          return {
            isConnected: false,
            click() {}
          };
        }
      }
    });
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.equal(removed, 1);
});

// ────────────────────────────────────────────────────────────────────────────
// shareOrDownloadBlob tests
// ────────────────────────────────────────────────────────────────────────────

test('shareOrDownloadBlob uses navigator.share on iOS when canShare returns true', async () => {
  let sharedFiles = null;
  const navigatorRef = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
    canShare(data) { return Array.isArray(data?.files) && data.files.length > 0; },
    async share(data) { sharedFiles = data.files; }
  };
  const URLRef = {
    createObjectURL() { return 'blob:x'; },
    revokeObjectURL() {}
  };
  const documentRef = {
    body: { appendChild() {}, removeChild() {} },
    createElement() { return { href: '', download: '', isConnected: false, click() {} }; }
  };

  const blob = new Blob(['hello'], { type: 'video/mp4' });
  const result = await shareOrDownloadBlob({
    blob,
    filename: 'test.mp4',
    URLRef,
    documentRef,
    navigatorRef
  });

  assert.equal(result, 'shared');
  assert.ok(Array.isArray(sharedFiles));
  assert.equal(sharedFiles.length, 1);
  assert.equal(sharedFiles[0].name, 'test.mp4');
});

test('shareOrDownloadBlob uses navigator.share when forceShare=true even on non-iOS', async () => {
  let sharedFiles = null;
  const navigatorRef = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    canShare(data) { return Array.isArray(data?.files) && data.files.length > 0; },
    async share(data) { sharedFiles = data.files; }
  };
  const URLRef = {
    createObjectURL() { return 'blob:x'; },
    revokeObjectURL() {}
  };
  const documentRef = {
    body: { appendChild() {}, removeChild() {} },
    createElement() { return { href: '', download: '', isConnected: false, click() {} }; }
  };

  const blob = new Blob(['hello'], { type: 'video/mp4' });
  const result = await shareOrDownloadBlob({
    blob,
    filename: 'test.mp4',
    forceShare: true,
    URLRef,
    documentRef,
    navigatorRef
  });

  assert.equal(result, 'shared');
  assert.ok(Array.isArray(sharedFiles));
  assert.equal(sharedFiles[0].name, 'test.mp4');
});

test('shareOrDownloadBlob falls back to download on non-iOS even when canShare returns true', async () => {
  let clicked = false;
  const navigatorRef = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    canShare(data) { return Array.isArray(data?.files) && data.files.length > 0; },
    async share() {}
  };
  const URLRef = {
    createObjectURL() { return 'blob:x'; },
    revokeObjectURL() {}
  };
  const documentRef = {
    body: { appendChild() {} },
    createElement() {
      return {
        href: '', download: '', isConnected: false,
        parentNode: { removeChild() {} },
        click() { clicked = true; }
      };
    }
  };

  const blob = new Blob(['hello'], { type: 'video/mp4' });
  const result = await shareOrDownloadBlob({
    blob,
    filename: 'test.mp4',
    URLRef,
    documentRef,
    navigatorRef
  });

  assert.equal(result, 'downloaded');
  assert.ok(clicked);
});

test('shareOrDownloadBlob falls back to download when canShare returns false', async () => {
  let clicked = false;
  const navigatorRef = {
    canShare() { return false; },
    async share() {}
  };
  const URLRef = {
    createObjectURL() { return 'blob:x'; },
    revokeObjectURL() {}
  };
  const documentRef = {
    body: { appendChild() {} },
    createElement() {
      return {
        href: '', download: '', isConnected: false,
        parentNode: { removeChild() {} },
        click() { clicked = true; }
      };
    }
  };

  const blob = new Blob(['hello'], { type: 'video/mp4' });
  const result = await shareOrDownloadBlob({
    blob,
    filename: 'test.mp4',
    URLRef,
    documentRef,
    navigatorRef
  });

  assert.equal(result, 'downloaded');
  assert.ok(clicked);
});

test('shareOrDownloadBlob falls back to download when navigator.share is unavailable', async () => {
  let clicked = false;
  const navigatorRef = {}; // no share/canShare
  const URLRef = {
    createObjectURL() { return 'blob:x'; },
    revokeObjectURL() {}
  };
  const documentRef = {
    body: { appendChild() {} },
    createElement() {
      return {
        href: '', download: '', isConnected: false,
        parentNode: { removeChild() {} },
        click() { clicked = true; }
      };
    }
  };

  const blob = new Blob(['hello'], { type: 'video/mp4' });
  const result = await shareOrDownloadBlob({
    blob,
    filename: 'test.mp4',
    URLRef,
    documentRef,
    navigatorRef
  });

  assert.equal(result, 'downloaded');
  assert.ok(clicked);
});

test('shareOrDownloadBlob throws when blob is null', async () => {
  await assert.rejects(
    () => shareOrDownloadBlob({ blob: null, filename: 'x.mp4' }),
    /Blob payload is required/
  );
});

test('shareOrDownloadBlob throws when filename is empty', async () => {
  await assert.rejects(
    () => shareOrDownloadBlob({ blob: new Blob(['a']), filename: '' }),
    /Filename is required/
  );
});

test('new CSV appends a versioned session summary without filling unavailable per-frame values', () => {
  const points = [{ elapsedMs: 200, cadence: 115, symmetry: 99, leftKnee: 0 }];
  const base = { bom: '', calibratedSpeed: 1.25, videoStartSec: 2 };
  const summary = {
    measurementSchemaVersion: 2, avgCadence: null, avgSymmetry: null, avgSpeed: 1.25,
    metricAvailability: { cadence: false, symmetry: false },
    gaitCounts: { left: 2, right: 3 },
    coverage: { expectedMs: 8000, observedMs: 6100, coverageRatio: .7625, longestUncoveredMs: 1000 },
    temporal: { acceptedIntervals: 2, leftToRight: { count: 1, meanMs: 480 }, rightToLeft: { count: 1, meanMs: 520 } },
    speedCalibration: { distanceMeters: 5, startSec: 4, endSec: 8 },
    kneePeaks: { cameraNearSide: 'left', leftStrideCount: 3, leftMinFlexionMedian: 0, leftRomMedian: 48 }
  };
  const [header, row] = buildAnalysisCsv(points, { ...base, summary }).trimEnd().split('\n');
  const columns = header.split(',');
  const values = row.split(',');
  assert.equal(columns.length, values.length);
  assert.equal(columns.slice(0,14).join(','), buildAnalysisCsv(points, base).split('\n')[0]);
  const record = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
  assert.equal(record.cadence_spm, '');
  assert.equal(record.symmetry_pct, '');
  assert.equal(record.session_cadence_spm, '');
  assert.equal(record.left_knee_deg, '0.00');
  assert.equal(record.video_time_s, '2.200');
  assert.equal(record.measurement_schema_version, '2');
  assert.equal(record.coverage_percent, '76.3');
  assert.equal(record.calibrated_distance_m, '5.000');
  assert.equal(record.calibrated_start_video_s, '4.000');
  assert.equal(record.left_heel_strike_candidates, '2');
  assert.equal(record.left_to_right_step_count, '1');
  assert.equal(record.left_knee_cycle_min_median_deg, '0.00');
  assert.equal(record.right_knee_cycle_rom_median_deg, '');
  assert.equal(record.camera_near_side, 'left');
});

test('CSV generated from a historical summary retains its original column format', () => {
  const points = [{ elapsedMs: 200, cadence: 115, symmetry: 99 }];
  const context = { calibratedSpeed: .9, videoStartSec: 0 };
  assert.equal(
    buildAnalysisCsv(points, { ...context, summary: { avgCadence: 115, avgSymmetry: 99 } }),
    buildAnalysisCsv(points, context)
  );
});

test('v3 CSV adds raw and smoothed angles and timing provenance after the legacy v2 data', () => {
  const points = [{ elapsedMs: 200, rawTrunk: 3, trunk: 2, rawPelvis: 0, pelvis: 1 }];
  const summary = {
    measurementSchemaVersion: 3, reportPlane: 'frontal', avgCadence: 120, avgSymmetry: 90,
    temporal: {
      symmetryLeftToRight: { count: 2, meanMs: 450 }, symmetryRightToLeft: { count: 2, meanMs: 500 }
    }
  };
  const [header, row] = buildAnalysisCsv(points, { bom: '', summary }).trimEnd().split('\n');
  const previousHeader = buildAnalysisCsv(points, {
    bom: '', summary: { ...summary, measurementSchemaVersion: 2 }
  }).split('\n')[0];
  assert.ok(header.startsWith(previousHeader + ','));
  const columns = header.split(',');
  const values = row.split(',');
  assert.equal(columns.length, values.length);
  const record = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
  assert.equal(record.trunk_deg, '2.00');
  assert.equal(record.angle_coordinate_space, 'image-pixels-2d');
  assert.equal(record.raw_trunk_side_lean_deg, '3.00');
  assert.equal(record.smoothed_trunk_side_lean_deg, '2.00');
  assert.equal(record.raw_pelvic_obliquity_deg, '0.00');
  assert.equal(record.smoothed_pelvic_obliquity_deg, '1.00');
  assert.equal(record.raw_left_trunk_thigh_deg, '');
  assert.equal(record.symmetry_left_to_right_step_count, '2');
  assert.equal(record.symmetry_right_to_left_mean_ms, '500.0');
});

test('CSV records each visual result separately from automated foot tracking', () => {
  const summary = { measurementSchemaVersion: 3, reportPlane: 'frontal',
    contactCoverage: { coverageRatio: .625, longestUncoveredMs: 1000 }, temporal: { basis: 'visual' } };
  const [header, row] = buildAnalysisCsv([{ elapsedMs: 100 }], { bom: '', summary }).trimEnd().split('\n');
  assert.equal(header.split(',').length, row.split(',').length);
  assert.match(header, /contact_timing_basis,contact_coverage_percent,contact_longest_gap_ms$/);
  assert.match(row, /,visual,62\.5,1000$/);
});

test('v3 sagittal CSV keeps legacy reference-angle columns and records the original model-angle estimates separately', () => {
  const points = [{ elapsedMs: 100, angles: { leftHip: 0, rightAnkle: 85 }, leftHip: 10, rightAnkle: 88 }];
  const summary = {
    measurementSchemaVersion: 3, reportPlane: 'sagittal',
    temporal: { cadenceReason: 'insufficient-coverage', symmetryReason: 'insufficient-coverage' }
  };
  const [header, row] = buildAnalysisCsv(points, { bom: '', summary }).trimEnd().split('\n');
  const values = row.split(',');
  const record = Object.fromEntries(header.split(',').map((column, index) => [column, values[index]]));
  assert.equal(record.raw_left_trunk_thigh_deg, '0.00');
  assert.equal(record.smoothed_left_trunk_thigh_deg, '10.00');
  assert.equal(record.left_hip_deg, '10.00');
  assert.equal(record.raw_right_shank_foot_deg, '85.00');
  assert.equal(record.smoothed_right_shank_foot_deg, '88.00');
  assert.equal(record.right_ankle_deg, '88.00');
  assert.equal(record.cadence_unavailable_reason, 'insufficient-coverage');
  assert.equal(record.step_time_symmetry_unavailable_reason, '');
  assert.equal(record.symmetry_left_to_right_step_count, '');
});
