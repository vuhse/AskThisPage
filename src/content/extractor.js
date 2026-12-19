/**
 * Page reader: extracts readable content, headings, forms, the page search bar
 * and interactive elements with stable refs. Loaded as a classic content script
 * after dom-utils.js.
 */
(function initExtractor(global) {
  'use strict';

  const ATP = (global.__AskThisPage ||= {});
  if (ATP.extractor) return;
  const D = ATP.dom;
  if (!D) throw new Error('AskThisPage dom-utils must be loaded before extractor');

  const HIGHLIGHT_STYLE_ID = 'atp-find-highlight-style';
  const HIGHLIGHT_NAME = 'atp-find';
  const HIGHLIGHT_ACTIVE_NAME = 'atp-find-active';
  let findState = null;
  const ALLOWED_SECTIONS = new Set(['summary', 'full', 'forms', 'links', 'selection']);
  const MAX_EXTRACTED_TEXT = 150000;
  const SEARCH_FORM_ACTION_RE = /(?:^|[/.?&=_-])(search|find|query|results?)(?:$|[/.?&=_-])/;
  const SUBMIT_LABEL_RE = /^(search|find|go|submit|ok|поиск|найти|искать|запрос|перейти|ок)$/i;

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
  }

  function getPageMeta() {
    const descriptionNode = document.querySelector('meta[name="description"], meta[property="og:description"]');
    const description = D.truncate(D.collapseSpaces(descriptionNode?.getAttribute('content') || ''), 400);
    return {
      url: D.truncate(location.href, 1000),
      title: D.truncate(D.collapseSpaces(document.title || ''), 300),
      hostname: location.hostname || '',
      lang: D.truncate(document.documentElement?.lang || '', 20),
      description,
      selection: D.getSelectedText(),
      capturedAt: new Date().toISOString(),
    };
  }

  function walkText(root) {
    const chunks = [];
    let length = 0;
    let hitLimit = false;

    function walk(node) {
      if (hitLimit || !node) return;
      if (node.nodeType === 3) {
        const value = node.nodeValue || '';
        if (!value) return;
        chunks.push(value);
        length += value.length;
        if (length >= MAX_EXTRACTED_TEXT) hitLimit = true;
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (D.SKIP_TEXT_TAGS.has(tag)) return;
      if (tag === 'BR') {
        chunks.push('\n');
        return;
      }
      const isBlock = D.BLOCK_TAGS.has(tag);
      if (isBlock) chunks.push('\n');
      for (const child of node.childNodes) {
        walk(child);
        if (hitLimit) break;
      }
      if (isBlock) chunks.push('\n');
    }

    walk(root);
    return { text: D.normalizeWhitespace(chunks.join('')), hitLimit };
  }

  function extractTextFromElement(element, { isBody = false } = {}) {
    if (!element) return { text: '', hitLimit: false };
    const clone = element.cloneNode(true);
    clone.querySelectorAll(D.BLOCK_CLONE_REMOVE).forEach((node) => node.remove());
    if (isBody) clone.querySelectorAll('header').forEach((node) => node.remove());
    // Inline display:none / visibility:hidden is not captured by computed styles on a detached clone.
    clone.querySelectorAll('[style]').forEach((node) => {
      const style = node.getAttribute('style') || '';
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) node.remove();
    });
    return walkText(clone);
  }

  function extractMainText() {
    const candidates = Array.from(document.querySelectorAll('main, [role="main"], article')).slice(0, 6);
    let best = null;

    for (const candidate of candidates) {
      const extracted = extractTextFromElement(candidate, { isBody: false });
      if (extracted.text.length > (best?.text.length || 0)) {
        best = { ...extracted, source: 'main' };
      }
    }

    if (!best || best.text.length < 80) {
      const body = document.body || document.documentElement;
      const extracted = extractTextFromElement(body, { isBody: true });
      if (!best || extracted.text.length > best.text.length) {
        best = { ...extracted, source: 'body' };
      }
    }

    return {
      text: best?.text || '',
      textLength: best?.text.length || 0,
      hitLimit: Boolean(best?.hitLimit),
      source: best?.source || 'body',
    };
  }

  function extractHeadings(limit = 30) {
    const headings = [];
    const seen = new Set();
    const nodes = document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]');
    for (const node of nodes) {
      if (headings.length >= limit) break;
      if (!D.isVisible(node)) continue;
      const text = D.truncate(D.collapseSpaces(node.innerText || node.textContent || ''), 200);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      let level = Number.parseInt(node.getAttribute('aria-level') || '', 10);
      if (!Number.isFinite(level) || level < 1 || level > 6) {
        const match = /^H([1-6])$/.exec(node.tagName);
        level = match ? Number(match[1]) : 2;
      }
      headings.push({ level, text });
    }
    return headings;
  }

  function findSubmitControl(scope, input) {
    if (!scope) return null;
    const candidates = Array.from(
      scope.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type]), [role="button"]'),
    );
    for (const candidate of candidates) {
      if (!D.isVisible(candidate) || D.isDisabled(candidate)) continue;
      const type = D.getInputType(candidate);
      if (type === 'reset' || type === 'button') continue;
      const name = D.getAccessibleName(candidate, { maxLength: 80 });
      if (
        candidate.getAttribute('type') === 'submit' ||
        (candidate.tagName === 'BUTTON' && !candidate.getAttribute('type')) ||
        (candidate.tagName === 'INPUT' && type === 'submit') ||
        SUBMIT_LABEL_RE.test(name)
      ) {
        return candidate;
      }
    }
    // Fallback: nearest visible button in the same container as a search input.
    const container = input?.closest('form') || input?.parentElement?.parentElement || scope;
    for (const candidate of container.querySelectorAll('button, [role="button"]')) {
      if (candidate === input || !D.isVisible(candidate) || D.isDisabled(candidate)) continue;
      return candidate;
    }
    return null;
  }

  function isSearchForm(form, fields) {
    if (!form) return false;
    if (String(form.getAttribute('role') || '').toLowerCase() === 'search') return true;
    if (SEARCH_FORM_ACTION_RE.test(String(form.getAttribute('action') || '').toLowerCase())) return true;
    return fields.some((field) => field.search);
  }

  function describeField(element) {
    const tag = element.tagName.toLowerCase();
    const rawType = D.getInputType(element);
    const type = tag === 'input' ? rawType || 'text' : tag === 'select' ? 'select' : 'textarea';
    const search = D.isSearchInput(element);
    const field = {
      ref: D.getOrCreateRef(element),
      tag,
      type,
      name: D.getAccessibleName(element, { maxLength: 120 }),
      required: Boolean(element.required || element.getAttribute('aria-required') === 'true'),
      disabled: D.isDisabled(element),
      sensitive: D.isSensitiveElement(element),
    };
    if (search) {
      field.search = true;
      const value = D.collapseSpaces(element.value || '');
      if (value) field.value = D.truncate(value, 120);
    }
    const placeholder = D.collapseSpaces(element.getAttribute('placeholder') || '');
    if (placeholder) field.placeholder = D.truncate(placeholder, 100);
    if (tag === 'select') {
      field.options = Array.from(element.options || [])
        .slice(0, 25)
        .map((option) => ({
          label: D.truncate(D.collapseSpaces(option.label || option.textContent || ''), 80),
          value: D.truncate(String(option.value ?? ''), 80),
        }));
    }
    return field;
  }

  function collectForms(limit = 8) {
    const forms = [];
    for (const form of document.querySelectorAll('form')) {
      if (forms.length >= limit) break;
      const rawFields = Array.from(
        form.querySelectorAll('input:not([type="hidden"]), select, textarea'),
      ).filter((field) => {
        const type = D.getInputType(field);
        if (['submit', 'button', 'reset', 'image'].includes(type)) return false;
        return D.isVisible(field);
      });
      if (!rawFields.length) continue;

      const fields = rawFields.slice(0, 30).map(describeField);
      // describeField only sets actual search flags on raw elements; keep a separate
      // boolean list to detect search forms even after truncation.
      const rawSearchFlags = rawFields.slice(0, 30).map((field) => D.isSearchInput(field));
      const search = isSearchForm(form, fields.map((field, index) => ({ ...field, search: rawSearchFlags[index] })));
      const submit = findSubmitControl(form, rawFields[0]);
      const entry = {
        ref: D.getOrCreateRef(form),
        action: D.truncate(form.getAttribute('action') || '', 200),
        method: String(form.getAttribute('method') || 'get').toLowerCase(),
        search,
        fields,
      };
      if (submit) {
        entry.submitRef = D.getOrCreateRef(submit);
        entry.submitLabel = D.getAccessibleName(submit, { maxLength: 80 });
      }
      forms.push(entry);
    }
    return forms;
  }

  function collectSearchInputs(limit = 8) {
    const results = [];
    const seen = new Set();
    for (const element of document.querySelectorAll('input, textarea, [role="searchbox"]')) {
      if (results.length >= limit) break;
      if (seen.has(element)) continue;
      seen.add(element);
      if (!D.isSearchInput(element) || !D.isVisible(element)) continue;
      if (D.getInputType(element) === 'hidden') continue;

      const form = element.form || element.closest('form');
      const submit = findSubmitControl(form || element.parentElement?.parentElement, element);
      const value = D.collapseSpaces(element.value || '');
      const item = {
        ref: D.getOrCreateRef(element),
        name: D.getAccessibleName(element, { maxLength: 120 }),
        placeholder: D.truncate(D.collapseSpaces(element.getAttribute('placeholder') || ''), 100),
        value: D.truncate(value, 120),
        inForm: Boolean(form),
      };
      if (form) item.formRef = D.getOrCreateRef(form);
      if (submit) {
        item.submitRef = D.getOrCreateRef(submit);
        item.submitLabel = D.getAccessibleName(submit, { maxLength: 80 });
      }
      results.push(item);
    }
    return results;
  }

  function describeInteractive(element) {
    const tag = element.tagName.toLowerCase();
    const type = D.getInputType(element);
    const role = D.getElementRole(element);
    const item = {
      ref: D.getOrCreateRef(element),
      tag,
      role,
      name: D.getAccessibleName(element, { maxLength: 140 }),
      disabled: D.isDisabled(element),
      sensitive: D.isSensitiveElement(element),
    };
    if (type) item.type = type;
    if (D.isSearchInput(element)) {
      item.search = true;
      const value = D.collapseSpaces(element.value || '');
      if (value) item.value = D.truncate(value, 120);
    }
    if (element.getAttribute('placeholder')) {
      item.placeholder = D.truncate(D.collapseSpaces(element.getAttribute('placeholder')), 100);
    }
    if (tag === 'a' && element.hasAttribute('href')) item.href = D.getHref(element);
    if (element.hasAttribute('aria-expanded')) item.expanded = element.getAttribute('aria-expanded');
    if (element.hasAttribute('aria-checked')) item.checked = element.getAttribute('aria-checked');
    if (element.required) item.required = true;
    return item;
  }

  function extractInteractive(limit = 100) {
    D.pruneRegistry();
    const elements = [];
    const seen = new Set();
    for (const element of document.querySelectorAll(D.INTERACTIVE_SELECTOR)) {
      if (elements.length >= limit) break;
      if (seen.has(element)) continue;
      seen.add(element);
      if (element.closest('[inert]')) continue;
      if (!D.isVisible(element)) continue;
      if (element.tagName === 'INPUT' && D.getInputType(element) === 'hidden') continue;
      // Skip nested controls when an interactive ancestor already represents them.
      const ancestor = element.parentElement?.closest(D.INTERACTIVE_SELECTOR);
      if (ancestor && ancestor !== element && !['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)) {
        const ancestorRole = D.getElementRole(ancestor);
        if (['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio'].includes(ancestorRole)) continue;
      }
      elements.push(describeInteractive(element));
    }
    return elements;
  }

  function extractLinks(limit = 60) {
    const links = [];
    const seen = new Set();
    for (const anchor of document.querySelectorAll('a[href]')) {
      if (links.length >= limit) break;
      if (!D.isVisible(anchor)) continue;
      const href = D.getHref(anchor);
      if (!href || href.startsWith('javascript:')) continue;
      const text = D.getAccessibleName(anchor, { maxLength: 120 });
      const key = `${text}|${href}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ ref: D.getOrCreateRef(anchor), text, href });
    }
    return links;
  }

  /**
   * Collect a page snapshot for the model.
   * @param {{section?: string, maxChars?: number}} [options]
   */
  function collectPageContext(options = {}) {
    const section = ALLOWED_SECTIONS.has(options.section) ? options.section : 'summary';
    const maxChars = clampNumber(options.maxChars, 1000, 40000, 14000);
    const meta = getPageMeta();

    if (section === 'selection') {
      return { ...meta, section, selection: D.truncate(meta.selection, 4000) };
    }
    if (section === 'forms') {
      return {
        ...meta,
        section,
        searchInputs: collectSearchInputs(8),
        forms: collectForms(8),
      };
    }
    if (section === 'links') {
      return { ...meta, section, links: extractLinks(60) };
    }

    const main = extractMainText();
    const truncated = main.text.length > maxChars || main.hitLimit;
    const context = {
      ...meta,
      section,
      headings: extractHeadings(section === 'full' ? 35 : 22),
      text: D.truncate(main.text, maxChars, ''),
      textLength: main.textLength,
      textTruncated: truncated,
      textSource: main.source,
      searchInputs: collectSearchInputs(8),
    };

    if (section === 'full') {
      context.interactive = extractInteractive(100);
      context.forms = collectForms(8);
      context.links = extractLinks(50);
      context.scroll = {
        y: Math.round(global.scrollY || 0),
        height: Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0),
        viewport: global.innerHeight || 0,
      };
    } else {
      context.interactive = extractInteractive(60);
    }
    return context;
  }

  function ensureHighlightStyle() {
    if (document.getElementById(HIGHLIGHT_STYLE_ID)) return;
    try {
      const style = document.createElement('style');
      style.id = HIGHLIGHT_STYLE_ID;
      style.textContent =
        `::highlight(${HIGHLIGHT_NAME}) { background-color: rgba(250, 204, 21, 0.55); color: inherit; }\n` +
        `::highlight(${HIGHLIGHT_ACTIVE_NAME}) { background-color: rgba(249, 115, 22, 0.85); color: #fff; }`;
      (document.head || document.documentElement).appendChild(style);
    } catch {
      // A strict page CSP may block the style element; scrolling still works.
    }
  }

  function clearHighlights() {
    findState = null;
    try {
      global.CSS?.highlights?.delete(HIGHLIGHT_NAME);
      global.CSS?.highlights?.delete(HIGHLIGHT_ACTIVE_NAME);
    } catch {
      // Custom Highlight API is optional.
    }
  }

  function applyHighlight(ranges) {
    if (!ranges.length) return false;
    ensureHighlightStyle();
    const HighlightCtor = global.Highlight;
    if (!global.CSS?.highlights || typeof HighlightCtor !== 'function') return false;
    try {
      global.CSS.highlights.delete(HIGHLIGHT_NAME);
      global.CSS.highlights.delete(HIGHLIGHT_ACTIVE_NAME);
      global.CSS.highlights.set(HIGHLIGHT_NAME, new HighlightCtor(...ranges.slice(0, 100)));
      return true;
    } catch {
      return false;
    }
  }

  function applyActiveHighlight(range) {
    if (!range) return;
    const HighlightCtor = global.Highlight;
    if (!global.CSS?.highlights || typeof HighlightCtor !== 'function') return;
    try {
      global.CSS.highlights.set(HIGHLIGHT_ACTIVE_NAME, new HighlightCtor(range));
    } catch {
      // Active-match highlighting is a progressive enhancement.
    }
  }

  function scrollRangeIntoView(range) {
    const target = range?.startContainer?.parentElement;
    if (!target || typeof target.scrollIntoView !== 'function') return false;
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch {
      target.scrollIntoView();
    }
    return true;
  }

  /**
   * Move to the next/previous match of the last findOnPage search and scroll
   * to it. Returns the zero-based active match index.
   */
  function stepFindOnPage(direction = 1) {
    if (!findState || !findState.ranges.length) {
      return { ok: false, error: { code: 'NO_ACTIVE_FIND', message: 'No active find results on this page.' } };
    }
    const total = findState.ranges.length;
    const delta = Number(direction) < 0 ? -1 : 1;
    findState.index = (findState.index + delta + total) % total;
    const range = findState.ranges[findState.index];
    if (findState.highlight) applyActiveHighlight(range);
    const scrolled = scrollRangeIntoView(range);
    return { ok: true, index: findState.index, total, scrolled };
  }

  /**
   * Search visible text on the page (not just the extracted main article).
   * Highlights all matches with the CSS Custom Highlight API when available and
   * scrolls the first match into view.
   */
  function findOnPage(query, options = {}) {
    const needle = D.collapseSpaces(query);
    if (!needle) return { ok: false, error: { code: 'INVALID_QUERY', message: 'query must not be empty' } };
    const highlight = options.highlight !== false;
    const maxResults = clampNumber(options.maxResults, 1, 20, 8);
    const needleLower = needle.toLowerCase();
    const body = document.body || document.documentElement;
    const visibilityCache = new Map();
    const matches = [];
    const ranges = [];
    let count = 0;
    let countTruncated = false;
    const MAX_COUNT = 500;

    if (!body) {
      return { ok: true, query: needle, count: 0, countTruncated: false, matches: [], highlighted: false, scrolled: false };
    }

    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (D.SKIP_TEXT_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        let visible = visibilityCache.get(parent);
        if (visible === undefined) {
          visible = D.isVisible(parent);
          visibilityCache.set(parent, visible);
        }
        return visible ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });

    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue || '';
      const haystack = value.toLowerCase();
      let from = 0;
      while (from <= haystack.length - needleLower.length) {
        const found = haystack.indexOf(needleLower, from);
        if (found === -1) break;
        if (count >= MAX_COUNT) {
          countTruncated = true;
          break;
        }
        count += 1;
        const start = found;
        const end = found + needle.length;
        if (ranges.length < 150) {
          try {
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, end);
            ranges.push(range);
          } catch {
            // Ignore ranges that cannot be created for unusual DOM nodes.
          }
        }
        if (matches.length < maxResults) {
          const before = value.slice(Math.max(0, start - 55), start);
          const after = value.slice(end, Math.min(value.length, end + 55));
          const snippet = `${start > 55 ? '…' : ''}${D.collapseSpaces(before + value.slice(start, end) + after)}${end + 55 < value.length ? '…' : ''}`;
          matches.push({
            snippet: D.truncate(snippet, 170),
            tag: node.parentElement?.tagName?.toLowerCase() || '',
          });
        }
        from = end;
      }
      if (countTruncated) break;
    }

    let highlighted = false;
    let scrolled = false;
    if (ranges.length) {
      if (highlight) highlighted = applyHighlight(ranges);
      scrolled = scrollRangeIntoView(ranges[0]);
      if (highlight) applyActiveHighlight(ranges[0]);
    }
    findState = ranges.length ? { ranges, index: 0, highlight } : null;

    return {
      ok: true,
      query: needle,
      count,
      countTruncated,
      matches,
      highlighted,
      scrolled,
    };
  }

  ATP.extractor = {
    collectPageContext,
    findOnPage,
    stepFindOnPage,
    clearHighlights,
    getPageMeta,
    extractHeadings,
    extractMainText,
    extractInteractive,
    extractLinks,
    collectForms,
    collectSearchInputs,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
