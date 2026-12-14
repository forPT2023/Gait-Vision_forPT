import { sanitizeReportHtml } from '../ui/reportModal.js';

const A4_MARGIN_MM = 10;
const CSS_PIXELS_PER_MM = 96 / 25.4;
const PDF_SCALE = 1.75;

export function layoutReportPages({ height, usableHeight, sectionStarts = [] }) {
  if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(usableHeight) || usableHeight <= 0) {
    throw new Error('レポートのページサイズを取得できませんでした。');
  }

  const end = Math.ceil(height);
  const limit = Math.floor(usableHeight);
  if (limit < 1) throw new Error('レポートのページに表示領域がありません。');
  const boundaries = [...new Set(sectionStarts.filter(Number.isFinite).map(Math.floor))]
    .filter(value => value > 0 && value < end).sort((a, b) => a - b);
  const pages = [];
  let start = 0;
  for (let boundaryIndex = 0; start < end;) {
    let stop = Math.min(start + limit, end);
    if (stop < end) {
      let best = null;
      while (boundaryIndex < boundaries.length && boundaries[boundaryIndex] <= stop) {
        if (boundaries[boundaryIndex] > start) best = boundaries[boundaryIndex];
        boundaryIndex++;
      }
      // Known report sections fit a page. For exceptionally long content, the hard limit still
      // prevents a giant canvas and ensures the rest of the document is included.
      if (best !== null) stop = best;
    }
    pages.push({ offset: start, height: stop - start });
    start = stop;
  }
  return pages;
}

function measureSections(content) {
  const root = content.getBoundingClientRect();
  return Array.from(content.querySelectorAll('.report-compact > h2'), section => {
    const bounds = section.getBoundingClientRect();
    // Break in the whitespace before the next heading, leaving its border with its content.
    const margin = Number.parseFloat(content.ownerDocument.defaultView.getComputedStyle(section).marginTop) || 0;
    return bounds.top - root.top - margin / 2;
  });
}

export async function addReportPagesToPdf({ pdf, documentRef, title, reportHTML, renderCharts, capture }) {
  const printableWidth = pdf.internal.pageSize.getWidth() - A4_MARGIN_MM * 2;
  const printableHeight = pdf.internal.pageSize.getHeight() - A4_MARGIN_MM * 2;
  const paperWidth = Math.floor(printableWidth * CSS_PIXELS_PER_MM);
  if (!Number.isFinite(paperWidth) || paperWidth < 1) {
    throw new Error('レポートのページ幅を取得できませんでした。');
  }
  const mmPerPixel = printableWidth / paperWidth;
  const paper = documentRef.createElement('section');
  paper.classList.add('report-paper', 'report-paper-pdf');
  paper.style.width = paperWidth + 'px';
  paper.setAttribute('aria-hidden', 'true');
  const heading = documentRef.createElement('h1');
  const content = documentRef.createElement('div');
  heading.textContent = title;
  content.innerHTML = sanitizeReportHtml(reportHTML, { documentRef });
  paper.append(heading, content);
  documentRef.body.append(paper);

  const charts = [];
  try {
    renderCharts(content, charts);
    const paperBounds = paper.getBoundingClientRect();
    const contentOffset = content.getBoundingClientRect().top - paperBounds.top;
    const sections = measureSections(content).map(offset => offset + contentOffset);
    const pages = layoutReportPages({
      height: paperBounds.height,
      usableHeight: printableHeight / mmPerPixel,
      sectionStarts: sections
    });

    for (const [index, page] of pages.entries()) {
      // Only one printable page is rasterized at a time. Keep the output below the
      // small canvas area budget of older iPhones and release it immediately.
      const scale = Math.min(PDF_SCALE, Math.sqrt(2_500_000 / (paperWidth * page.height)));
      const canvas = await capture(paper, {
        x: 0, y: page.offset, width: paperWidth, height: page.height,
        windowWidth: 1024, windowHeight: 1200, scrollX: 0, scrollY: 0,
        scale, backgroundColor: '#ffffff', logging: false,
        ignoreElements: (element) => element !== paper && element.parentElement === documentRef.body
      });
      try {
        const png = canvas.toDataURL('image/png');
        if (!png.startsWith('data:image/png') || !canvas.width || !canvas.height) {
          throw new Error('レポートを画像に変換できませんでした。');
        }
        if (index > 0) pdf.addPage();
        pdf.addImage(png, 'PNG', A4_MARGIN_MM, A4_MARGIN_MM, printableWidth, page.height * mmPerPixel);
      } finally {
        canvas.width = canvas.height = 0;
      }
    }
  } finally {
    for (const chart of charts) chart.destroy();
    paper.remove();
  }
}

export function usesIOSPdfSave(navigatorRef = globalThis.navigator) {
  return /iPhone|iPad|iPod/i.test(navigatorRef?.userAgent ?? '') ||
    (navigatorRef?.platform === 'MacIntel' && navigatorRef?.maxTouchPoints > 1);
}

export function createPdfShareFile({ blob, filename, navigatorRef = globalThis.navigator }) {
  if (typeof navigatorRef?.share !== 'function' || typeof navigatorRef.canShare !== 'function' ||
      typeof globalThis.File !== 'function') return null;
  const file = new File([blob], filename, { type: 'application/pdf' });
  try {
    return navigatorRef.canShare({ files: [file] }) ? file : null;
  } catch {
    return null;
  }
}

export async function sharePdfFile({ file, navigatorRef = globalThis.navigator }) {
  try {
    // Invoke synchronously from the share button. PDF rendering takes a separate tap
    // because Web Share needs a fresh user gesture.
    await navigatorRef.share({ files: [file], title: file.name });
    return 'shared';
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    return 'unavailable';
  }
}
