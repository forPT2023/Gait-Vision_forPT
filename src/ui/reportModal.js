const UNSAFE_TAG_NAMES = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'frame',
  'frameset',
  'applet'
]);

const UNSAFE_URL_ATTRIBUTE_NAMES = new Set(['href', 'src', 'xlink:href', 'formaction']);

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function stripUnsafeNodes(root) {
  const nodes = Array.from(root.querySelectorAll('*'));

  nodes.forEach((node) => {
    const tagName = node.tagName?.toLowerCase?.();
    if (tagName && UNSAFE_TAG_NAMES.has(tagName)) {
      node.remove();
      return;
    }

    Array.from(node.attributes || []).forEach((attr) => {
      const attributeName = attr.name.toLowerCase();
      const attributeValue = attr.value.trim();

      if (attributeName.startsWith('on')) {
        node.removeAttribute(attr.name);
        return;
      }

      if (attributeName === 'style' && /expression\s*\(|javascript\s*:/i.test(attributeValue)) {
        node.removeAttribute(attr.name);
        return;
      }

      if (UNSAFE_URL_ATTRIBUTE_NAMES.has(attributeName) && /^javascript\s*:/i.test(attributeValue)) {
        node.removeAttribute(attr.name);
      }
    });
  });
}

export function sanitizeReportHtml(reportHTML, { documentRef = globalThis.document } = {}) {
  if (typeof reportHTML !== 'string') return '';

  // Non-DOM environments cannot safely parse HTML. Degrade to escaped text output.
  if (!documentRef?.createElement) return escapeHtml(reportHTML);

  const template = documentRef.createElement('template');
  template.innerHTML = reportHTML;
  stripUnsafeNodes(template.content);
  return template.innerHTML;
}

const NO_FOCUS_SELECTOR = '[disabled], [hidden], [inert], [aria-hidden="true"]';
const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]';
const activeDialogs = new WeakMap();

export function setReportHtml({ documentRef = document, reportHTML }) {
  const preview = documentRef.getElementById('report-preview');
  if (preview) preview.innerHTML = sanitizeReportHtml(reportHTML, { documentRef });
}

export function prepareReportForPrint({ documentRef = document } = {}) {
  const preview = documentRef.getElementById('report-preview');
  const content = documentRef.getElementById('report-content');
  if (!preview || !content || !preview.childElementCount) return false;

  const printCopy = preview.cloneNode(true);
  const sourceCharts = preview.querySelectorAll('canvas');
  printCopy.querySelectorAll('canvas').forEach((canvas, index) => {
    const source = sourceCharts[index];
    if (source.width > 0 && source.height > 0) {
      canvas.getContext('2d')?.drawImage(source, 0, 0);
    }
  });
  printCopy.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
  content.replaceChildren(...printCopy.childNodes);
  return true;
}

export function clearPrintedReport({ documentRef = document } = {}) {
  documentRef.getElementById('report-content')?.replaceChildren();
}

export function printReport({ documentRef = document, windowRef = window } = {}) {
  if (!prepareReportForPrint({ documentRef })) return false;
  windowRef.addEventListener('afterprint', () => clearPrintedReport({ documentRef }), { once: true });
  windowRef.print();
  return true;
}

export function openReportModal({ documentRef = document }) {
  const modal = documentRef.getElementById('report-modal');
  if (!modal) return;
  modal.classList.add('show');
  if (activeDialogs.has(modal)) return;
  const content = documentRef.getElementById('report-modal-content');
  if (content) content.scrollTop = 0;

  const returnFocus = documentRef.activeElement;
  const background = documentRef.getElementById('main-app');
  const hadInert = Boolean(background?.inert);
  if (background) background.inert = true;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'report-title');
  modal.tabIndex = -1;

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeReportModal({ documentRef });
    }
    if (event.key !== 'Tab') return;

    const focusables = Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) =>
      element.tabIndex >= 0 && !element.matches(NO_FOCUS_SELECTOR) && element.getClientRects().length > 0);
    const first = focusables.at(0);
    const last = focusables.at(-1);
    const active = documentRef.activeElement;
    if (!first) {
      event.preventDefault();
      modal.focus();
    } else if (event.shiftKey && (active === first || !focusables.includes(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !focusables.includes(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  activeDialogs.set(modal, { background, hadInert, returnFocus, onKeyDown });
  modal.addEventListener('keydown', onKeyDown);
  modal.focus();
}

export function closeReportModal({ documentRef = document }) {
  const modal = documentRef.getElementById('report-modal');
  if (!modal) return;
  modal.classList.remove('show');
  const dialog = activeDialogs.get(modal);
  if (!dialog) return;
  activeDialogs.delete(modal);
  modal.removeEventListener('keydown', dialog.onKeyDown);
  if (dialog.background) dialog.background.inert = dialog.hadInert;
  if (dialog.returnFocus?.isConnected) dialog.returnFocus.focus();
}
