import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOM_UTILS = fs.readFileSync(path.join(ROOT, 'src', 'content', 'dom-utils.js'), 'utf8');
const EXTRACTOR = fs.readFileSync(path.join(ROOT, 'src', 'content', 'extractor.js'), 'utf8');

function matchSimple(element, selector) {
  return selector.split(',').some((part) => {
    const trimmed = part.trim();
    if (!trimmed) return false;
    if (trimmed === ':disabled') return Boolean(element.disabled);
    if (trimmed === '[inert]') return element.hasAttribute('inert');
    if (trimmed === 'form') return element.tagName === 'FORM';
    if (trimmed === 'summary') return element.tagName === 'SUMMARY';
    if (trimmed === 'label') return element.tagName === 'LABEL';
    if (trimmed === '[hidden]') return element.hasAttribute('hidden');
    if (trimmed === '[aria-hidden="true"]') return element.getAttribute('aria-hidden') === 'true';
    if (trimmed === 'details:not([open])') return element.tagName === 'DETAILS' && !element.hasAttribute('open');
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const inner = trimmed.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq === -1) return element.hasAttribute(inner);
      const name = inner.slice(0, eq);
      const value = inner.slice(eq + 1).replace(/^"|"$/g, '');
      return element.getAttribute(name) === value;
    }
    return element.tagName === trimmed.toUpperCase();
  });
}

function createDoc(options = {}) {
  const styleRegistry = new Map();
  let createdStyle = null;
  const doc = {
    baseURI: 'https://example.test/dir/page.html',
    title: options.title ?? '  Example   Page  ',
    documentElement: { nodeType: 1, tagName: 'HTML', lang: options.lang ?? 'ru', scrollHeight: options.scrollHeight ?? 2000 },
    head: {
      children: [],
      appendChild(node) {
        this.children.push(node);
        if (node.id) styleRegistry.set(node.id, node);
      },
    },
    body: null,
    defaultView: null,
    getComputedStyle(element) {
      return element.__style || { display: 'block', visibility: 'visible', opacity: '1' };
    },
    getElementById(id) {
      return styleRegistry.get(id) || null;
    },
    createElement(tag) {
      const node = {
        tagName: tag.toUpperCase(),
        id: '',
        textContent: '',
      };
      createdStyle = node;
      return node;
    },
    querySelectorAll(selector) {
      return (options.selectors && options.selectors[selector]) || [];
    },
    querySelector(selector) {
      return (options.queries && options.queries[selector]) || null;
    },
    createRange() {
      return {
        startContainer: null,
        endContainer: null,
        startOffset: 0,
        endOffset: 0,
        setStart(node, offset) {
          this.startContainer = node;
          this.startOffset = offset;
        },
        setEnd(node, offset) {
          this.endContainer = node;
          this.endOffset = offset;
        },
      };
    },
    createTreeWalker(root, whatToShow, filter) {
      const nodes = [];
      const visit = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
          if (filter.acceptNode(node) === 1) nodes.push(node);
          return;
        }
        for (const child of node.childNodes || []) visit(child);
      };
      visit(root);
      let index = 0;
      return {
        nextNode() {
          return index < nodes.length ? nodes[index++] : null;
        },
      };
    },
    get createdStyle() {
      return createdStyle;
    },
  };
  doc.defaultView = { getComputedStyle: doc.getComputedStyle };
  return doc;
}

function createElement(doc, tag, options = {}) {
  const attrs = { ...(options.attrs || {}) };
  const element = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    attrs,
    hidden: Boolean(options.hidden),
    disabled: Boolean(options.disabled),
    required: Boolean(options.required),
    readOnly: Boolean(options.readOnly),
    isContentEditable: Boolean(options.isContentEditable),
    isConnected: options.isConnected ?? true,
    value: options.value ?? '',
    innerText: options.innerText ?? options.textContent ?? '',
    textContent: options.textContent ?? options.innerText ?? '',
    labels: options.labels || [],
    form: options.form || null,
    parentElement: options.parentElement || null,
    childNodes: options.childNodes || [],
    children: [],
    options: options.options || [],
    selectedIndex: options.selectedIndex ?? 0,
    __style: options.style,
    scrollCalls: [],
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
    matches(selector) {
      if (options.matches) return options.matches(selector);
      return matchSimple(element, selector);
    },
    closest(selector) {
      let node = element;
      while (node && node.nodeType === 1) {
        if (node.matches(selector)) return node;
        node = node.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (options.querySelectorAll) return options.querySelectorAll(selector);
      return [];
    },
    cloneNode() {
      if (options.cloneNode) return options.cloneNode();
      return {
        nodeType: 1,
        tagName: element.tagName,
        childNodes: element.childNodes,
        querySelectorAll: () => [],
      };
    },
    getBoundingClientRect() {
      return options.rect || { width: 120, height: 32 };
    },
    getClientRects() {
      return options.clientRects !== undefined ? options.clientRects : [options.rect || { width: 120, height: 32 }];
    },
    scrollIntoView(optionsArg) {
      element.scrollCalls.push(optionsArg);
    },
  };
  return element;
}

function textNode(value, parentElement) {
  return { nodeType: 3, nodeValue: value, parentElement };
}

function loadExtractor(setup = {}) {
  const doc = setup.doc || createDoc(setup.docOptions);
  const selectors = setup.selectors || null;
  if (selectors) doc.querySelectorAll = (selector) => selectors[selector] || [];
  const highlights = new Map();
  class Highlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }
  const sandbox = {
    console,
    URL,
    location: {
      href: 'https://example.test/dir/page.html?q=1#section',
      hostname: 'example.test',
    },
    document: doc,
    innerHeight: setup.innerHeight ?? 800,
    scrollY: setup.scrollY ?? 120,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    CSS: { highlights },
    Highlight,
    getSelection: () => ({ toString: () => setup.selection ?? '  selected   text\n here ' }),
    getComputedStyle: doc.getComputedStyle,
  };
  vm.createContext(sandbox);
  vm.runInContext(DOM_UTILS, sandbox, { filename: 'dom-utils.js' });
  const dom = sandbox.__AskThisPage.dom;
  if (setup.interactive) {
    if (selectors) selectors[dom.INTERACTIVE_SELECTOR] = setup.interactive;
    else doc.querySelectorAll = (selector) => (selector === dom.INTERACTIVE_SELECTOR ? setup.interactive : []);
  }
  vm.runInContext(EXTRACTOR, sandbox, { filename: 'extractor.js' });
  return { sandbox, dom, extractor: sandbox.__AskThisPage.extractor, doc, highlights, Highlight };
}

test('getPageMeta and section selection mode return trimmed page metadata', () => {
  const doc = createDoc({
    title: '  Example   Page  ',
    lang: 'ru',
    queries: {
      'meta[name="description"], meta[property="og:description"]': {
        getAttribute: (name) => (name === 'content' ? '  A   page\n about   widgets ' : null),
      },
    },
  });
  const { extractor } = loadExtractor({
    doc,
    selection: `  hello\n  world ${'x'.repeat(5000)}`,
  });
  const meta = extractor.getPageMeta();
  assert.equal(meta.url, 'https://example.test/dir/page.html?q=1#section');
  assert.equal(meta.title, 'Example Page');
  assert.equal(meta.hostname, 'example.test');
  assert.equal(meta.lang, 'ru');
  assert.equal(meta.description, 'A page about widgets');
  assert.equal(meta.selection.length, 4000);
  assert.ok(meta.selection.startsWith('hello world x'));
  assert.ok(meta.selection.endsWith('…'));
  assert.ok(!Number.isNaN(Date.parse(meta.capturedAt)));

  const selection = extractor.collectPageContext({ section: 'selection', maxChars: 99999 });
  assert.equal(selection.section, 'selection');
  assert.equal(selection.selection, meta.selection);
  assert.equal(selection.text, undefined);
});

test('collectPageContext summary extracts main text, headings, search bars, interactive elements and truncation', () => {
  const doc = createDoc();
  const longText = `Widget documentation ${'detail '.repeat(180)}`;
  const main = createElement(doc, 'main', {
    childNodes: [textNode(`  ${longText}  `, null)],
    cloneNode() {
      return {
        nodeType: 1,
        tagName: 'MAIN',
        childNodes: [textNode(`  ${longText}  `)],
        querySelectorAll: () => [],
      };
    },
  });
  const descriptionMeta = {
    getAttribute: (name) => (name === 'content' ? 'Page description' : null),
  };
  doc.querySelector = (selector) =>
    selector === 'meta[name="description"], meta[property="og:description"]' ? descriptionMeta : null;

  const heading = createElement(doc, 'h1', { innerText: 'Main  title' });
  const hiddenHeading = createElement(doc, 'h2', { innerText: 'Hidden', hidden: true });
  const searchBox = createElement(doc, 'input', {
    attrs: { type: 'search', placeholder: 'Search site', name: 'q', 'aria-label': 'Search' },
    value: '  old   query ',
  });
  const submit = createElement(doc, 'button', { attrs: { type: 'submit' }, innerText: 'Search' });
  const searchForm = createElement(doc, 'form', {
    attrs: { role: 'search', action: '/search', method: 'GET' },
    querySelectorAll(selector) {
      if (selector.startsWith('input:not')) return [searchBox];
      return [submit];
    },
  });
  searchBox.form = searchForm;
  const link = createElement(doc, 'a', {
    attrs: { href: '/docs', 'aria-label': 'Read docs' },
    innerText: 'Docs',
  });
  const interactive = [link, searchBox, hiddenHeading];

  const selectors = {
    'main, [role="main"], article': [main],
    'h1, h2, h3, h4, h5, h6, [role="heading"]': [heading, hiddenHeading],
    'input, textarea, [role="searchbox"]': [searchBox],
    form: [searchForm],
    'a[href]': [link],
  };
  const { extractor } = loadExtractor({
    doc,
    selectors,
    interactive,
    innerHeight: 900,
    scrollY: 450,
  });

  const summary = extractor.collectPageContext({});
  assert.equal(summary.section, 'summary');
  assert.equal(summary.url, 'https://example.test/dir/page.html?q=1#section');
  assert.equal(summary.description, 'Page description');
  assert.equal(summary.textSource, 'main');
  assert.ok(summary.text.startsWith('Widget documentation'));
  assert.equal(summary.textLength, summary.text.length);
  assert.equal(summary.textTruncated, false);
  assert.equal(summary.headings.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(summary.headings[0])), { level: 1, text: 'Main title' });
  assert.equal(summary.searchInputs.length, 1);
  assert.equal(summary.searchInputs[0].name, 'Search');
  assert.equal(summary.searchInputs[0].value, 'old query');
  assert.equal(summary.searchInputs[0].inForm, true);
  assert.equal(summary.searchInputs[0].submitLabel, 'Search');
  assert.equal(summary.interactive.length, 2);
  assert.equal(summary.interactive[0].href, 'https://example.test/docs');
  assert.equal(summary.forms, undefined);
  assert.equal(summary.links, undefined);

  const truncated = extractor.collectPageContext({ maxChars: 10 });
  assert.equal(truncated.text.length, 1000);
  assert.equal(truncated.textTruncated, true);
  assert.equal(truncated.textLength, summary.textLength);

  const full = extractor.collectPageContext({ section: 'full', maxChars: 40000 });
  assert.equal(full.section, 'full');
  assert.deepEqual(JSON.parse(JSON.stringify(full.scroll)), { y: 450, height: 2000, viewport: 900 });
  assert.equal(full.forms.length, 1);
  assert.equal(full.links.length, 1);
  assert.equal(full.interactive.length, 2);

  const invalidSection = extractor.collectPageContext({ section: 'bogus' });
  assert.equal(invalidSection.section, 'summary');
});

test('extractHeadings deduplicates visible headings and normalizes levels', () => {
  const doc = createDoc();
  const h1 = createElement(doc, 'h1', { innerText: 'Title' });
  const h2 = createElement(doc, 'h2', { innerText: 'Section', attrs: { 'aria-level': '3' } });
  const duplicate = createElement(doc, 'h2', { innerText: 'Title' });
  const roleHeading = createElement(doc, 'div', {
    innerText: 'Sidebar',
    attrs: { role: 'heading', 'aria-level': '99' },
  });
  const empty = createElement(doc, 'h3', { innerText: '   ' });
  const hidden = createElement(doc, 'h4', { innerText: 'Hidden', hidden: true });
  const headings = [h1, h2, duplicate, roleHeading, empty, hidden];
  const doc2 = createDoc();
  const { extractor } = loadExtractor({
    doc: doc2,
    selectors: { 'h1, h2, h3, h4, h5, h6, [role="heading"]': headings },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(extractor.extractHeadings())), [
    { level: 1, text: 'Title' },
    { level: 3, text: 'Section' },
    { level: 2, text: 'Sidebar' },
  ]);
  assert.equal(extractor.extractHeadings(1).length, 1);
});

test('collectForms and collectSearchInputs describe fields, options and submit controls', () => {
  const doc = createDoc();
  const form = createElement(doc, 'form', {
    attrs: { role: 'search', action: '/catalog/search?q=1', method: 'POST' },
  });
  const searchInput = createElement(doc, 'input', {
    attrs: { type: 'search', placeholder: 'Search products', name: 'q', 'aria-label': 'Поиск' },
    value: '  widget ',
    required: true,
    form,
  });
  const select = createElement(doc, 'select', {
    attrs: { name: 'category', 'aria-label': 'Category' },
    form,
    options: [
      { label: 'Books', value: 'books', textContent: 'Books' },
      { label: '  Games  ', value: 'games', textContent: '  Games  ' },
    ],
  });
  const hidden = createElement(doc, 'input', { attrs: { type: 'hidden', name: 'token' }, form });
  const password = createElement(doc, 'input', {
    attrs: { type: 'password', name: 'password', placeholder: 'Password' },
    form,
  });
  const submit = createElement(doc, 'button', {
    attrs: { type: 'submit' },
    innerText: 'Найти',
  });
  const tooltip = createElement(doc, 'button', {
    attrs: { 'aria-label': 'Reset', type: 'reset' },
    innerText: 'Reset',
  });
  const rawFields = [searchInput, select, hidden, password];
  form.querySelectorAll = (selector) => {
    if (selector.startsWith('input:not')) return rawFields;
    if (selector.includes('button')) return [tooltip, submit];
    return [];
  };
  const { extractor } = loadExtractor({
    doc,
    selectors: {
      form: [form],
      'input, textarea, [role="searchbox"]': [searchInput, select, password],
    },
  });
  const forms = extractor.collectForms();
  assert.equal(forms.length, 1);
  assert.equal(forms[0].action, '/catalog/search?q=1');
  assert.equal(forms[0].method, 'post');
  assert.equal(forms[0].search, true);
  assert.equal(forms[0].submitLabel, 'Найти');
  assert.ok(forms[0].submitRef);
  assert.deepEqual(
    JSON.parse(JSON.stringify(forms[0].fields.map((field) => ({
      tag: field.tag,
      type: field.type,
      name: field.name,
      required: field.required,
      sensitive: field.sensitive,
      search: Boolean(field.search),
      value: field.value,
    })))),
    [
      { tag: 'input', type: 'search', name: 'Поиск', required: true, sensitive: false, search: true, value: 'widget' },
      { tag: 'select', type: 'select', name: 'Category', required: false, sensitive: false, search: false },
      { tag: 'input', type: 'hidden', name: 'token', required: false, sensitive: false, search: false },
      { tag: 'input', type: 'password', name: 'Password', required: false, sensitive: true, search: false },
    ],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(forms[0].fields[1].options)), [
    { label: 'Books', value: 'books' },
    { label: 'Games', value: 'games' },
  ]);

  const searchInputs = extractor.collectSearchInputs();
  assert.equal(searchInputs.length, 1);
  assert.equal(searchInputs[0].name, 'Поиск');
  assert.equal(searchInputs[0].placeholder, 'Search products');
  assert.equal(searchInputs[0].value, 'widget');
  assert.equal(searchInputs[0].inForm, true);
  assert.equal(searchInputs[0].formRef, forms[0].ref);
  assert.equal(searchInputs[0].submitRef, forms[0].submitRef);
  assert.equal(searchInputs[0].submitLabel, 'Найти');
});

test('extractInteractive and extractLinks skip hidden, inert, nested and duplicate controls', () => {
  const doc = createDoc();
  const parentButton = createElement(doc, 'button', {
    attrs: { role: 'button', 'aria-label': 'Open menu', 'aria-expanded': 'false' },
    innerText: 'Menu',
  });
  const nestedIcon = createElement(doc, 'span', { parentElement: parentButton, innerText: 'icon' });
  // A span with role=button nested in a button ancestor should be skipped.
  nestedIcon.attrs.role = 'button';
  const hiddenButton = createElement(doc, 'button', { hidden: true, innerText: 'Hidden' });
  const inertButton = createElement(doc, 'button', { attrs: { inert: '' }, innerText: 'Inert' });
  const disabledButton = createElement(doc, 'button', { disabled: true, innerText: 'Disabled' });
  const hiddenInput = createElement(doc, 'input', { attrs: { type: 'hidden' } });
  const checkbox = createElement(doc, 'input', {
    attrs: { type: 'checkbox', 'aria-checked': 'true', required: '' },
    required: true,
  });
  const editable = createElement(doc, 'div', { isContentEditable: true, innerText: 'Editable' });
  const interactive = [parentButton, nestedIcon, hiddenButton, inertButton, disabledButton, hiddenInput, checkbox, editable];
  const doc2 = createDoc();

  const anchor = createElement(doc, 'a', {
    attrs: { href: '/docs', 'aria-label': 'Documentation' },
  });
  const anchorDuplicate = createElement(doc, 'a', {
    attrs: { href: 'https://example.test/docs', 'aria-label': 'Documentation' },
  });
  const anchorJavascript = createElement(doc, 'a', { attrs: { href: 'javascript:void(0)' }, innerText: 'Void' });
  const anchorHidden = createElement(doc, 'a', { attrs: { href: '/hidden' }, innerText: 'Hidden', hidden: true });
  const anchorText = createElement(doc, 'button', { attrs: { role: 'link' }, innerText: 'Actually a button' });
  void anchorText;

  const { extractor } = loadExtractor({ doc: doc2, selectors: {}, interactive });
  const result = extractor.extractInteractive(100);
  assert.equal(result.length, 4);
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.map((item) => ({ tag: item.tag, role: item.role, name: item.name, disabled: item.disabled })))),
    [
      { tag: 'button', role: 'button', name: 'Open menu', disabled: false },
      { tag: 'button', role: 'button', name: 'Disabled', disabled: true },
      { tag: 'input', role: 'checkbox', name: 'input', disabled: false },
      { tag: 'div', role: 'textbox', name: 'Editable', disabled: false },
    ],
  );
  assert.equal(result[0].expanded, 'false');
  assert.equal(result[2].checked, 'true');
  assert.equal(result[2].required, true);
  assert.equal(result[2].sensitive, false);

  const linkDoc = createDoc();
  const { extractor: linkExtractor } = loadExtractor({
    doc: linkDoc,
    selectors: { 'a[href]': [anchor, anchorDuplicate, anchorJavascript, anchorHidden] },
  });
  const links = linkExtractor.extractLinks();
  assert.equal(links.length, 1);
  assert.equal(links[0].text, 'Documentation');
  assert.equal(links[0].href, 'https://example.test/docs');
  assert.match(links[0].ref, /^e\d+$/);
});

test('findOnPage highlights visible matches, steps through them and clears state', () => {
  const doc = createDoc();
  const body = createElement(doc, 'body');
  const p1 = createElement(doc, 'p', { parentElement: body });
  const p2 = createElement(doc, 'p', { parentElement: body });
  const hidden = createElement(doc, 'p', {
    parentElement: body,
    style: { display: 'none', visibility: 'visible', opacity: '1' },
  });
  const text1 = textNode('The widget is here and Widget too', p1);
  const text2 = textNode('Another widget near the end', p2);
  const hiddenText = textNode('widget hidden', hidden);
  p1.childNodes = [text1];
  p2.childNodes = [text2];
  hidden.childNodes = [hiddenText];
  body.childNodes = [p1, p2, hidden];
  doc.body = body;
  doc.querySelector = (selector) =>
    selector === 'meta[name="description"], meta[property="og:description"]' ? null : null;

  const { extractor, highlights, doc: loadedDoc } = loadExtractor({ doc });

  assert.deepEqual(JSON.parse(JSON.stringify(extractor.findOnPage('   '))), {
    ok: false,
    error: { code: 'INVALID_QUERY', message: 'query must not be empty' },
  });

  const result = extractor.findOnPage('widget');
  assert.equal(result.ok, true);
  assert.equal(result.query, 'widget');
  assert.equal(result.count, 3);
  assert.equal(result.countTruncated, false);
  assert.equal(result.matches.length, 3);
  assert.equal(result.matches[0].tag, 'p');
  assert.match(result.matches[0].snippet, /The widget is here and Widget too/);
  assert.equal(result.highlighted, true);
  assert.equal(result.scrolled, true);
  assert.ok(highlights.get('atp-find').ranges.length === 3);
  assert.ok(highlights.get('atp-find-active').ranges.length === 1);
  assert.ok(loadedDoc.createdStyle.textContent.includes('::highlight(atp-find)'));
  assert.ok(loadedDoc.head.children.includes(loadedDoc.createdStyle));
  assert.equal(p1.scrollCalls.length, 1);
  assert.equal(JSON.stringify(p1.scrollCalls[0]), JSON.stringify({ behavior: 'smooth', block: 'center', inline: 'nearest' }));

  const next = extractor.stepFindOnPage(1);
  assert.deepEqual(JSON.parse(JSON.stringify(next)), { ok: true, index: 1, total: 3, scrolled: true });
  const previous = extractor.stepFindOnPage(-1);
  assert.equal(previous.index, 0);
  const wrapped = extractor.stepFindOnPage(-1);
  assert.equal(wrapped.index, 2);

  const limited = extractor.findOnPage('widget', { maxResults: 1, highlight: false });
  assert.equal(limited.count, 3);
  assert.equal(limited.matches.length, 1);
  assert.equal(limited.highlighted, false);

  extractor.clearHighlights();
  assert.equal(highlights.has('atp-find'), false);
  assert.equal(highlights.has('atp-find-active'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(extractor.stepFindOnPage(1))), {
    ok: false,
    error: { code: 'NO_ACTIVE_FIND', message: 'No active find results on this page.' },
  });

  const none = extractor.findOnPage('absent-term');
  assert.equal(none.ok, true);
  assert.equal(none.count, 0);
  assert.equal(none.highlighted, false);
  assert.equal(none.scrolled, false);
  assert.deepEqual(JSON.parse(JSON.stringify(none.matches)), []);
});

test('extractMainText falls back to body when main is short and strips headers on body clones', () => {
  const doc = createDoc();
  const bodyText = 'Body text '.repeat(20);
  const bodyClone = {
    nodeType: 1,
    tagName: 'BODY',
    childNodes: [textNode(bodyText)],
    querySelectorAll(selector) {
      if (selector === 'header') return [];
      return [];
    },
  };
  const main = createElement(doc, 'main', {
    cloneNode: () => ({
      nodeType: 1,
      tagName: 'MAIN',
      childNodes: [textNode('short main')],
      querySelectorAll: () => [],
    }),
  });
  const body = createElement(doc, 'div', {
    cloneNode: () => bodyClone,
  });
  doc.body = body;
  const { extractor } = loadExtractor({
    doc,
    selectors: { 'main, [role="main"], article': [main] },
  });
  const result = extractor.extractMainText();
  assert.equal(result.source, 'body');
  assert.equal(result.text, bodyText.trim());
  assert.equal(result.textLength, result.text.length);
  assert.equal(result.hitLimit, false);

  // Loading the extractor a second time keeps the same module object.
  const { sandbox, extractor: first } = loadExtractor({ doc: createDoc() });
  vm.runInContext(EXTRACTOR, sandbox, { filename: 'extractor-again.js' });
  assert.equal(sandbox.__AskThisPage.extractor, first);
});

test('extractor throws when dom-utils was not loaded first', () => {
  const sandbox = { console };
  vm.createContext(sandbox);
  assert.throws(() => vm.runInContext(EXTRACTOR, sandbox, { filename: 'extractor.js' }), /dom-utils must be loaded before extractor/);
});
