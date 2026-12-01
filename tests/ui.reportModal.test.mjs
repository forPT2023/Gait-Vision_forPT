import test from 'node:test';
import assert from 'node:assert/strict';

import {
  openReportModal,
  prepareReportForPrint,
  sanitizeReportHtml,
  setReportHtml
} from '../src/ui/reportModal.js';

test('setReportHtml writes only preview html, leaving print canvas IDs unused', () => {
  const preview = { innerHTML: '' };
  const content = { innerHTML: '' };

  setReportHtml({
    documentRef: {
      getElementById(id) {
        if (id === 'report-preview') return preview;
        if (id === 'report-content') return content;
        return null;
      }
    },
    reportHTML: '<div>report</div>'
  });

  assert.equal(preview.innerHTML, '&lt;div&gt;report&lt;/div&gt;');
  assert.equal(content.innerHTML, '');
});

test('setReportHtml escapes raw html payloads in non-DOM environments', () => {
  const preview = { innerHTML: '' };

  setReportHtml({
    documentRef: {
      getElementById(id) {
        if (id === 'report-preview') return preview;
        return null;
      }
    },
    reportHTML:
      '<div onclick="evil()">safe</div><script>alert(1)</script><a href="javascript:evil()">link</a>'
  });

  assert.equal(preview.innerHTML.includes('<script'), false);
  assert.equal(preview.innerHTML.includes('&lt;script&gt;'), true);
  assert.equal(preview.innerHTML.includes('onclick='), true);
});

test('sanitizeReportHtml returns an empty string for non-string input', () => {
  assert.equal(sanitizeReportHtml(null), '');
  assert.equal(sanitizeReportHtml(undefined), '');
  assert.equal(sanitizeReportHtml(123), '');
});



test('sanitizeReportHtml escapes content in non-DOM fallback mode', () => {
  const sanitized = sanitizeReportHtml('<a href=\"javascript:alert(1)\" onclick=\"evil()\">x</a>', {
    documentRef: null
  });

  assert.equal(sanitized, '&lt;a href=&quot;javascript:alert(1)&quot; onclick=&quot;evil()&quot;&gt;x&lt;/a&gt;');
});

test('sanitizeReportHtml escapes iframe markup in non-DOM fallback mode', () => {
  const sanitized = sanitizeReportHtml('<div>safe</div><iframe src=\"https://example.com\"></iframe>', {
    documentRef: null
  });

  assert.equal(sanitized, '&lt;div&gt;safe&lt;/div&gt;&lt;iframe src=&quot;https://example.com&quot;&gt;&lt;/iframe&gt;');
});
test('Escape closes the report, restores focus and re-enables the background', () => {
  const calls = [];
  const background = { inert: false };
  const opener = { isConnected: true, focus: () => calls.push('return focus') };
  let keyboardHandler;
  const modal = {
    classList: {
      add(value) { calls.push(['add', value]); },
      remove(value) { calls.push(['remove', value]); }
    },
    setAttribute() {},
    addEventListener(name, listener) { keyboardHandler = listener; },
    removeEventListener(name, listener) { assert.equal(listener, keyboardHandler); },
    focus() { calls.push('dialog focus'); }
  };
  const documentRef = {
    activeElement: opener,
    getElementById(id) {
      return { 'report-modal': modal, 'main-app': background }[id];
    }
  };

  openReportModal({ documentRef });
  assert.equal(background.inert, true);
  keyboardHandler({ key: 'Escape', preventDefault() {} });
  assert.equal(background.inert, false);
  assert.deepEqual(calls, [['add', 'show'], 'dialog focus', ['remove', 'show'], 'return focus']);
});

test('printing copies rendered canvas bitmaps without duplicating IDs in the document', () => {
  const calls = [];
  const source = { width: 300, height: 200 };
  const clonedChart = {
    getContext: () => ({ drawImage: (...args) => calls.push(args) }),
    removeAttribute: (attribute) => calls.push(attribute)
  };
  const copy = { querySelectorAll: () => [clonedChart], childNodes: [clonedChart] };
  const preview = {
    childElementCount: 1,
    querySelectorAll: () => [source],
    cloneNode: () => copy
  };
  const content = { replaceChildren: (...children) => calls.push(children) };
  const documentRef = {
    getElementById: (id) => ({ 'report-preview': preview, 'report-content': content })[id]
  };
  assert.equal(prepareReportForPrint({ documentRef }), true);
  assert.deepEqual(calls, [[source, 0, 0], 'id', [clonedChart]]);
});
