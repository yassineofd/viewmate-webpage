// Scrolling page view: lays pages out, renders the ones near the screen, and
// gives each a text layer (selection, search), a form layer and an overlay.
import { pdfjs } from './loader.js';
import { h } from './ui.js';
import { pageText } from './textindex.js';

const GAP = 12;
const CSS_PER_POINT = 96 / 72;
const MAX_CANVAS_PIXELS = 16_000_000;

export class Viewer {
  /**
   * @param {HTMLElement} scroller
   * @param {object} options {pdf, layout, spread, fit, zoom, page, onPage, onRender, onScale, onForm}
   */
  constructor(scroller, options) {
    Object.assign(this, { layout: 'continuous', spread: false, fit: 'width', zoom: 1, page: 1, forms: true }, options);
    this.scroller = scroller;
    this.pages = [];
    this.scale = 1;
    this.destroyed = false;
    this.textCache = new Map();
    this.sheet = h('div', { class: 'sheet-pages' });
  }

  async init() {
    const first = await this.pdf.getPage(1);
    if (this.destroyed) return;
    const size = first.getViewport({ scale: 1 });
    for (let n = 1; n <= this.pdf.numPages; n++) {
      const el = h('div', { class: 'page', 'data-page': n, 'aria-label': `Page ${n}` });
      this.pages.push({ n, el, width: size.width, height: size.height, rendered: 0, task: null, visible: false });
    }
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const page = this.pages[Number(entry.target.dataset.page) - 1];
        page.visible = entry.isIntersecting;
        if (entry.isIntersecting) this.render(page);
        else this.release(page);
      }
    }, { root: this.scroller, rootMargin: '800px 0px' });

    this.scroller.replaceChildren(this.sheet);
    this.arrange();
    this.relayout();
    this.goTo(this.page);
    for (const page of this.pages) this.observer.observe(page.el);

    this.onScroll = () => {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => { this.frame = 0; this.trackPage(); });
    };
    this.scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.resizer = new ResizeObserver(() => {
      if (this.scroller.clientWidth && this.fit !== 'custom') this.keepPlace(() => this.relayout());
    });
    this.resizer.observe(this.scroller);
    this.measureAll();
  }

  // Real page sizes, fetched in the background so large files open at once.
  async measureAll() {
    let changed = false;
    for (const page of this.pages) {
      const proxy = await this.pdf.getPage(page.n).catch(() => null);
      if (this.destroyed || !proxy) return;
      const { width, height } = proxy.getViewport({ scale: 1 });
      if (Math.abs(width - page.width) > 0.5 || Math.abs(height - page.height) > 0.5) {
        Object.assign(page, { width, height });
        changed = true;
      }
      if (changed && (page.n % 50 === 0 || page.n === this.pages.length)) {
        this.keepPlace(() => this.relayout());
        changed = false;
      }
    }
  }

  // Spreads put the first page alone, like a book cover.
  arrange() {
    const rows = [];
    if (this.spread && this.pages.length > 1) {
      rows.push([this.pages[0]]);
      for (let i = 1; i < this.pages.length; i += 2) rows.push(this.pages.slice(i, i + 2));
    } else {
      rows.push(...this.pages.map((p) => [p]));
    }
    this.rows = rows.map((pages) => {
      const el = h('div', { class: 'row' }, pages.map((p) => p.el));
      for (const p of pages) p.row = el;
      return { el, pages };
    });
    this.sheet.replaceChildren(...this.rows.map((r) => r.el));
    this.showRow();
  }

  showRow() {
    const single = this.layout === 'single';
    this.sheet.classList.toggle('single', single);
    for (const row of this.rows) row.el.hidden = single && !row.pages.some((p) => p.n === this.page);
  }

  // Fitting is per row, so one oversized page (a fold-out, a poster) does not
  // shrink the others or push them off to the side.
  rowScale(row) {
    if (this.fit === 'custom') return this.zoom * CSS_PER_POINT;
    const pairs = this.spread && this.pages.length > 1;
    // A lone page in a spread (the cover) is sized like one half of it.
    const width = row.pages.reduce((sum, p) => sum + p.width, 0) * (pairs && row.pages.length === 1 ? 2 : 1);
    const narrow = this.scroller.clientWidth < 600;
    const roomW = this.scroller.clientWidth - (narrow ? 12 : 40) - (pairs ? GAP : 0);
    const fitWidth = roomW / width;
    if (this.fit === 'page') {
      const roomH = this.scroller.clientHeight - 24;
      return Math.max(0.02, Math.min(fitWidth, roomH / Math.max(...row.pages.map((p) => p.height))));
    }
    return Math.max(0.02, Math.min(fitWidth, 2.2));
  }

  relayout() {
    for (const row of this.rows) {
      const scale = this.rowScale(row);
      for (const page of row.pages) {
        page.scale = scale;
        page.el.style.width = `${Math.floor(page.width * scale)}px`;
        page.el.style.height = `${Math.floor(page.height * scale)}px`;
        page.el.style.setProperty('--scale-factor', scale);
        page.el.style.setProperty('--total-scale-factor', scale);
      }
    }
    this.reportScale();
    for (const page of this.pages) if (page.visible && page.rendered !== page.scale) this.render(page);
  }

  reportScale() {
    this.scale = this.pages[this.page - 1].scale;
    this.onScale?.(this.scale / CSS_PER_POINT);
  }

  keepPlace(change) {
    const page = this.pages[this.page - 1];
    const before = page.el.getBoundingClientRect();
    const view = this.scroller.getBoundingClientRect();
    const down = before.height ? (view.top - before.top) / before.height : 0;
    const across = before.width ? (view.left + view.width / 2 - before.left) / before.width : 0.5;
    change();
    const after = page.el.getBoundingClientRect();
    this.scroller.scrollTop += after.top + down * after.height - view.top;
    this.scroller.scrollLeft += after.left + across * after.width - view.left - view.width / 2;
  }

  setView({ layout, spread, fit, zoom }) {
    const rearrange = spread !== undefined && spread !== this.spread;
    this.layout = layout ?? this.layout;
    this.spread = spread ?? this.spread;
    this.fit = fit ?? this.fit;
    this.zoom = zoom ?? this.zoom;
    if (rearrange) this.arrange();
    this.showRow();
    this.relayout();
    this.goTo(this.page);
  }

  zoomBy(factor) {
    const zoom = Math.max(0.25, Math.min(5, (this.scale / CSS_PER_POINT) * factor));
    this.keepPlace(() => { this.fit = 'custom'; this.zoom = zoom; this.relayout(); });
  }

  setPage(n) {
    if (n === this.page) return;
    this.page = n;
    this.reportScale();
    this.onPage?.(n);
  }

  goTo(n, yFraction = 0) {
    const page = this.pages[Math.max(1, Math.min(this.pages.length, n)) - 1];
    if (!page) return;
    this.setPage(page.n);
    this.showRow();
    const offset = page.el.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top;
    this.scroller.scrollTop += offset + yFraction * page.el.offsetHeight - (yFraction ? this.scroller.clientHeight / 3 : 8);
    const box = (page.row ?? page.el).getBoundingClientRect();
    const view = this.scroller.getBoundingClientRect();
    const target = page.el.getBoundingClientRect();
    if (box.width > view.width) this.scroller.scrollLeft += target.left + Math.min(target.width, view.width) / 2 - view.left - view.width / 2;
  }

  step(direction) {
    const index = this.rows.findIndex((r) => r.pages.some((p) => p.n === this.page));
    const row = this.rows[index + direction];
    if (row) this.goTo(row.pages[0].n);
  }

  trackPage() {
    if (this.layout === 'single') return;
    const box = this.scroller.getBoundingClientRect();
    const line = box.top + box.height * 0.35;
    const atEnd = this.scroller.scrollTop + this.scroller.clientHeight >= this.scroller.scrollHeight - 2;
    const at = atEnd ? box.bottom - 2 : line;
    // Binary search: pages are in document order.
    let low = 0;
    let high = this.rows.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.rows[mid].el.getBoundingClientRect().bottom < at) low = mid + 1;
      else high = mid;
    }
    this.setPage(this.rows[low].pages[0].n);
  }

  async textContent(n) {
    if (!this.textCache.has(n)) {
      const promise = this.pdf.getPage(n).then((p) => p.getTextContent()).then((content) => ({ content, ...pageText(content.items) }));
      this.textCache.set(n, promise);
    }
    return this.textCache.get(n);
  }

  release(page) {
    if (!page.rendered && !page.task) return;
    page.task?.cancel();
    page.task = null;
    page.textLayer?.cancel();
    page.textLayer = null;
    page.textDivs = null;
    page.rendered = 0;
    page.generation = (page.generation ?? 0) + 1;
    page.el.replaceChildren();
  }

  async render(page) {
    const scale = page.scale;
    if (page.rendered === scale) return;
    page.rendered = scale;
    const generation = (page.generation = (page.generation ?? 0) + 1);
    const stale = () => this.destroyed || generation !== page.generation;
    page.task?.cancel();
    page.textLayer?.cancel();

    try {
      const proxy = await this.pdf.getPage(page.n);
      if (stale()) return;
      const viewport = proxy.getViewport({ scale });
      let ratio = window.devicePixelRatio || 1;
      ratio *= Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * ratio * viewport.height * ratio)));
      const canvas = h('canvas', { width: Math.floor(viewport.width * ratio), height: Math.floor(viewport.height * ratio) });
      page.task = proxy.render({
        canvas,
        viewport,
        transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0],
        annotationMode: this.forms ? pdfjs.AnnotationMode.ENABLE_FORMS : pdfjs.AnnotationMode.ENABLE,
      });
      await page.task.promise;
      page.task = null;
      if (stale()) return;

      const textDiv = h('div', { class: 'textLayer' });
      const formDiv = h('div', { class: 'annotationLayer' });
      // The old picture stays on screen until the sharp one is ready.
      page.el.replaceChildren(canvas, textDiv, formDiv);
      const { content } = await this.textContent(page.n);
      if (stale()) return;
      page.textLayer = new pdfjs.TextLayer({ textContentSource: content, container: textDiv, viewport });
      await page.textLayer.render();
      if (stale()) return;
      page.textDivs = page.textLayer.textDivs;
      await this.renderForms(proxy, viewport, formDiv);
      if (stale()) return;
      this.onRender?.(page);
    } catch (error) {
      if (error?.name !== 'RenderingCancelledException' && error?.name !== 'AbortException' && !stale()) {
        console.error(error);
        page.el.replaceChildren(h('p', { class: 'page-error' }, `Page ${page.n} could not be shown.`));
      }
    }
  }

  async renderForms(proxy, viewport, div) {
    const annotations = await proxy.getAnnotations({ intent: 'display' });
    if (!annotations.length) return;
    const linkService = {
      eventBus: { dispatch() {} },
      externalLinkEnabled: true,
      addLinkAttributes(link, url) {
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';
      },
      getDestinationHash: () => '#',
      getAnchorUrl: () => '#',
      goToDestination: (dest) => this.goToDestination(dest),
      executeNamedAction: (action) => {
        if (action === 'NextPage') this.step(1);
        else if (action === 'PrevPage') this.step(-1);
        else if (action === 'FirstPage') this.goTo(1);
        else if (action === 'LastPage') this.goTo(this.pages.length);
      },
      executeSetOCGState() {},
    };
    const flat = viewport.clone({ dontFlip: true });
    const annotationStorage = this.pdf.annotationStorage;
    const layer = new pdfjs.AnnotationLayer({
      div, page: proxy, viewport: flat, linkService, annotationStorage,
    });
    await layer.render({
      annotations, div, page: proxy, viewport: flat, linkService, annotationStorage,
      renderForms: this.forms, enableScripting: false, hasJSActions: false,
      imageResourcesPath: new URL('../../vendor/pdfjs/images/', import.meta.url).href,
      fieldObjects: await this.pdf.getFieldObjects(),
    });
  }

  async pageOfDestination(dest) {
    const explicit = typeof dest === 'string' ? await this.pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return null;
    const [ref] = explicit;
    if (typeof ref === 'number') return ref + 1;
    return this.pdf.getPageIndex(ref).then((i) => i + 1, () => null);
  }

  async goToDestination(dest) {
    const page = await this.pageOfDestination(dest);
    if (page) this.goTo(page);
  }

  /** DOM Range covering [start, end) of the page's text, once it is rendered. */
  async rangeFor(n, start, end) {
    const page = this.pages[n - 1];
    if (!page?.textDivs) return null;
    const { starts } = await this.textContent(n);
    const locate = (offset) => {
      let i = starts.length - 1;
      while (i > 0 && starts[i] > offset) i--;
      // Skip empty items, which have no text node.
      while (i > 0 && !page.textDivs[i]?.firstChild) i--;
      const node = page.textDivs[i]?.firstChild;
      return node ? [node, Math.max(0, Math.min(node.length, offset - starts[i]))] : null;
    };
    const from = locate(start);
    const to = locate(end);
    if (!from || !to) return null;
    const range = document.createRange();
    range.setStart(...from);
    range.setEnd(...to);
    return range;
  }

  destroy() {
    this.destroyed = true;
    this.observer?.disconnect();
    this.resizer?.disconnect();
    this.scroller.removeEventListener('scroll', this.onScroll);
    cancelAnimationFrame(this.frame);
    for (const page of this.pages) this.release(page);
    this.scroller.replaceChildren();
  }
}
