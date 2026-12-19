import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'content', 'dom-utils.js'), 'utf8');

function loadDomUtils(extraGlobal = {}) {
  const sandbox = {
    URL,
    console,
    getComputedStyle(element) {
      return element.__style || { display: 'block', visibility: 'visible', opacity: '1' };
    },
    ...extraGlobal,
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'dom-utils.js' });
  return { sandbox, dom: sandbox.__AskThisPage.dom };
}

function makeDocument(overrides = {}) {
  const doc = {
    baseURI: 'https://example.test/dir/page.html',
    documentElement: { nodeType: 1, tagName: 'HTML', children: [] },
    getElementById() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    ...overrides,
  };
  if (doc.documentElement && !doc.documentElement.ownerDocument) {
    doc.documentElement.ownerDocument = doc;
  }
  return doc;
}

function makeElement(options = {}) {
  const attrs = { ...(options.attrs || {}) };
  const doc = options.ownerDocument || makeDocument();
  const element = {
    nodeType: 1,
    tagName: (options.tag || 'div').toUpperCase(),
    hidden: Boolean(options.hidden),
    disabled: Boolean(options.disabled),
    readOnly: Boolean(options.readOnly),
    isContentEditable: Boolean(options.isContentEditable),
    isConnected: options.isConnected ?? true,
    value: options.value ?? '',
    innerText: options.innerText ?? '',
    textContent: options.textContent ?? '',
    labels: options.labels,
    form: options.form ?? null,
    parentElement: options.parentElement ?? null,
    children: options.children || [],
    ownerDocument: doc,
    __style: options.style,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
    getBoundingClientRect() {
      return options.rect || { width: 120, height: 32 };
    },
    getClientRects() {
      if (options.clientRects !== undefined) return options.clientRects;
      return [options.rect || { width: 120, height: 32 }];
    },
    closest(selector) {
      if (options.closest) return options.closest(selector);
      if (selector === 'label') return options.wrappingLabel ?? null;
      return null;
    },
    matches(selector) {
      if (options.matches) return Boolean(options.matches(selector));
      return false;
    },
    querySelectorAll() {
      return [];
    },
    cloneNode() {
      return {
        querySelectorAll() {
          return [];
        },
        textContent: options.labelText ?? '',
      };
    },
  };
  return element;
}

test('loading dom-utils twice keeps the existing helper object', () => {
  const { sandbox, dom } = loadDomUtils();
  assert.ok(dom);
  assert.equal(typeof dom.isVisible, 'function');
  assert.equal(sandbox.__AskThisPage.dom, dom);
  vm.runInContext(SOURCE, sandbox, { filename: 'dom-utils-again.js' });
  assert.equal(sandbox.__AskThisPage.dom, dom);
});

test('normalizeWhitespace, collapseSpaces, truncate and makeError behave consistently', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.normalizeWhitespace('  a\u00a0\u00a0b  \r\n c\t\td \n\n\n\n e  '), 'a b\nc d\n\ne');
  assert.equal(dom.normalizeWhitespace(null), '');
  assert.equal(dom.collapseSpaces('  one\t two\nthree  '), 'one two three');
  assert.equal(dom.truncate('abcdefghij', 100), 'abcdefghij');
  assert.equal(dom.truncate('abcdefghij', 8), 'abcdefg…');
  assert.equal(dom.truncate('abc defghij', 8), 'abc def…');
  assert.equal(dom.truncate('abcdefghij', 1), 'a');
  assert.equal(dom.truncate(null, 10), '');
  const error = dom.makeError('BAD_INPUT', 'Nope');
  assert.equal(error.message, 'Nope');
  assert.equal(error.code, 'BAD_INPUT');
  assert.equal(error.name, 'Error');
});

test('isElement and visibility checks handle hidden, styled and zero-size nodes', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.isElement(null), false);
  assert.equal(dom.isElement({ nodeType: 3 }), false);
  assert.equal(dom.isElement({ nodeType: 1 }), false);
  const visible = makeElement();
  assert.equal(dom.isElement(visible), true);
  assert.equal(dom.isVisible(visible), true);
  assert.equal(dom.isVisible(null), false);
  assert.equal(dom.isVisible(makeElement({ hidden: true })), false);
  assert.equal(dom.isVisible(makeElement({ attrs: { 'aria-hidden': 'true' } })), false);
  assert.equal(dom.isVisible(makeElement({ closest: (selector) => (selector.startsWith('[hidden]') ? {} : null) })), false);
  assert.equal(dom.isVisible(makeElement({ style: { display: 'none', visibility: 'visible', opacity: '1' } })), false);
  assert.equal(dom.isVisible(makeElement({ style: { display: 'block', visibility: 'hidden', opacity: '1' } })), false);
  assert.equal(dom.isVisible(makeElement({ style: { display: 'block', visibility: 'collapse', opacity: '1' } })), false);
  assert.equal(dom.isVisible(makeElement({ style: { display: 'block', visibility: 'visible', opacity: '0' } })), false);
  assert.equal(dom.isVisible(makeElement({ style: { display: 'block', visibility: 'visible', opacity: '0.4' } })), true);
  assert.equal(dom.isVisible(makeElement({ rect: { width: 0, height: 32 } })), false);
  assert.equal(dom.isVisible(makeElement({ rect: { width: 120, height: 0 } })), false);
  assert.equal(dom.isVisible(makeElement({ clientRects: [] })), false);
  assert.equal(
    dom.isVisible(
      makeElement({
        closest: (selector) => {
          if (selector === 'details:not([open])') return {};
          if (selector === 'summary') return null;
          return null;
        },
      }),
    ),
    false,
  );
  assert.equal(
    dom.isVisible(
      makeElement({
        closest: (selector) => {
          if (selector === 'details:not([open])') return {};
          if (selector === 'summary') return {};
          return null;
        },
      }),
    ),
    true,
  );
});

test('isDisabled and isEditableElement respect attributes and readOnly state', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.isDisabled(null), true);
  assert.equal(dom.isDisabled(makeElement({ tag: 'button' })), false);
  assert.equal(dom.isDisabled(makeElement({ tag: 'button', disabled: true })), true);
  assert.equal(dom.isDisabled(makeElement({ attrs: { 'aria-disabled': 'true' } })), true);
  assert.equal(dom.isDisabled(makeElement({ matches: (selector) => selector === ':disabled' })), true);

  assert.equal(dom.isEditableElement(makeElement({ tag: 'input' })), true);
  assert.equal(dom.isEditableElement(makeElement({ tag: 'input', disabled: true })), false);
  assert.equal(dom.isEditableElement(makeElement({ tag: 'input', readOnly: true })), false);
  assert.equal(dom.isEditableElement(makeElement({ tag: 'textarea' })), true);
  assert.equal(dom.isEditableElement(makeElement({ tag: 'select' })), true);
  assert.equal(dom.isEditableElement(makeElement({ tag: 'div', isContentEditable: true })), true);
  assert.equal(dom.isEditableElement(makeElement({ tag: 'div' })), false);
});

test('getAccessibleName uses aria labels, labels, values, placeholders and fallbacks', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.getAccessibleName(null), '');
  assert.equal(
    dom.getAccessibleName(makeElement({ attrs: { 'aria-label': '  Close   dialog  ' } })),
    'Close dialog',
  );
  const byId = new Map([
    ['l1', { textContent: 'First label' }],
    ['l2', { textContent: 'Second   label' }],
  ]);
  const doc = makeDocument({ getElementById: (id) => byId.get(id) || null });
  assert.equal(
    dom.getAccessibleName(makeElement({ ownerDocument: doc, attrs: { 'aria-labelledby': 'l1 l2' } })),
    'First label Second label',
  );
  const label = { cloneNode: () => ({ querySelectorAll: () => [], textContent: '  Email   address ' }) };
  assert.equal(
    dom.getAccessibleName(makeElement({ labels: [label] })),
    'Email address',
  );
  assert.equal(
    dom.getAccessibleName(makeElement({ tag: 'input', value: 'Send now', attrs: { type: 'submit' } })),
    'Send now',
  );
  assert.equal(
    dom.getAccessibleName(
      makeElement({ tag: 'input', value: 'Submit', attrs: { type: 'submit' } }),
      { includeValue: false },
    ),
    'input',
  );
  assert.equal(dom.getAccessibleName(makeElement({ attrs: { placeholder: 'Search…' } })), 'Search…');
  assert.equal(dom.getAccessibleName(makeElement({ attrs: { title: 'Tooltip' } })), 'Tooltip');
  assert.equal(dom.getAccessibleName(makeElement({ tag: 'img', attrs: { alt: 'Logo' } })), 'Logo');
  assert.equal(dom.getAccessibleName(makeElement({ innerText: '  Button   text ' })), 'Button text');
  assert.equal(dom.getAccessibleName(makeElement({ tag: 'input', attrs: { name: 'q' } })), 'q');
  assert.equal(dom.getAccessibleName(makeElement({ tag: 'input', attrs: { id: 'query' } })), 'query');
  assert.equal(dom.getAccessibleName(makeElement({ tag: 'section' })), 'section');
  assert.equal(dom.getAccessibleName(makeElement({ attrs: { 'aria-label': 'x'.repeat(200) } })), `${'x'.repeat(159)}…`);
});

test('getElementRole and getInputType map common controls', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.getElementRole(null), '');
  assert.equal(dom.getElementRole(makeElement({ attrs: { role: 'BUTTON' } })), 'button');
  assert.equal(dom.getElementRole(makeElement({ tag: 'a' })), 'link');
  assert.equal(dom.getElementRole(makeElement({ tag: 'button' })), 'button');
  assert.equal(dom.getElementRole(makeElement({ tag: 'summary' })), 'button');
  assert.equal(dom.getElementRole(makeElement({ tag: 'select' })), 'combobox');
  assert.equal(dom.getElementRole(makeElement({ tag: 'textarea' })), 'textbox');
  assert.equal(dom.getElementRole(makeElement({ tag: 'input' })), 'textbox');
  assert.equal(dom.getElementRole(makeElement({ tag: 'input', attrs: { type: 'search' } })), 'searchbox');
  assert.equal(dom.getElementRole(makeElement({ tag: 'input', attrs: { type: 'submit' } })), 'button');
  assert.equal(dom.getElementRole(makeElement({ tag: 'input', attrs: { type: 'image' } })), 'button');
  assert.equal(dom.getElementRole(makeElement({ tag: 'input', attrs: { type: 'checkbox' } })), 'checkbox');
  assert.equal(dom.getElementRole(makeElement({ tag: 'input', attrs: { type: 'radio' } })), 'radio');
  assert.equal(dom.getElementRole(makeElement({ tag: 'div', isContentEditable: true })), 'textbox');
  assert.equal(dom.getElementRole(makeElement({ tag: 'div' })), 'div');

  assert.equal(dom.getInputType(null), '');
  assert.equal(dom.getInputType(makeElement({ tag: 'input' })), 'text');
  assert.equal(dom.getInputType(makeElement({ tag: 'input', attrs: { type: 'EMAIL' } })), 'email');
  assert.equal(dom.getInputType(makeElement({ tag: 'textarea' })), '');
});

test('isSensitiveElement blocks password, OTP and payment fields', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.isSensitiveElement(null), false);
  assert.equal(dom.isSensitiveElement(makeElement({ tag: 'input', attrs: { type: 'password' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ tag: 'input', attrs: { type: 'text', autocomplete: 'cc-number' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ tag: 'input', attrs: { autocomplete: 'section-blue one-time-code' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ tag: 'textarea', attrs: { autocomplete: 'one-time-code' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { name: 'user_password' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { id: 'cvv' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { placeholder: 'Card number' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { 'aria-label': 'Пароль' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ tag: 'input', attrs: { type: 'search', placeholder: 'Search' } })), false);
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { name: 'passwordless-email' } })), false);
  assert.deepEqual(
    [...dom.getAutocompleteTokens(makeElement({ attrs: { autocomplete: '  Shipping  CC-CSC ' } }))],
    ['shipping', 'cc-csc'],
  );
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { placeholder: 'card_number' } })), true);
  assert.equal(dom.isSensitiveElement(makeElement({ attrs: { id: 'cardNumber' } })), true);
});

test('isSearchInput recognizes search fields by type, role, form and descriptors', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.isSearchInput(null), false);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'button', attrs: { placeholder: 'Search' } })), false);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { type: 'search' } })), true);
  for (const type of ['hidden', 'password', 'email', 'tel', 'number', 'file', 'checkbox', 'radio', 'submit', 'button']) {
    assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { type } })), false, type);
  }
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { role: 'searchbox' } })), true);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'textarea', attrs: { role: 'SEARCHBOX' } })), true);

  const searchForm = makeElement({ attrs: { role: 'search' } });
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', form: searchForm })), true);
  const actionForm = makeElement({ tag: 'form', attrs: { action: '/catalog/search?q=1' } });
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', form: actionForm })), true);
  const productForm = makeElement({ tag: 'form', attrs: { action: '/cart/add' } });
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', form: productForm })), false);

  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { placeholder: 'Search products' } })), true);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { name: 'q' } })), true);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { id: 'site-find' } })), true);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { 'aria-label': 'Найти товар' } })), true);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { class: 'search-box' } })), true);
  assert.equal(dom.isSearchInput(makeElement({ tag: 'input', attrs: { placeholder: 'Email address' } })), false);
});

test('getHref resolves relative URLs and falls back to raw values', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.getHref(null), '');
  assert.equal(dom.getHref(makeElement()), '');
  assert.equal(
    dom.getHref(makeElement({ attrs: { href: '../docs/page?q=1' } })),
    'https://example.test/docs/page?q=1',
  );
  assert.equal(
    dom.getHref(makeElement({ attrs: { href: 'https://[broken' } })),
    'https://[broken',
  );
  assert.equal(
    dom.getHref(makeElement({ attrs: { href: `/${'a'.repeat(500)}` } })).length,
    400,
  );
});

test('getCssPath uses ids and nth-of-type segments and stops at the root', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.getCssPath(null), '');
  const doc = makeDocument();
  const root = doc.documentElement;
  const main = makeElement({ tag: 'div', ownerDocument: doc, attrs: { id: 'main' }, parentElement: root });
  const span = makeElement({ tag: 'span', ownerDocument: doc, parentElement: main });
  main.children = [span];
  assert.equal(dom.getCssPath(span), 'div#main > span');

  const wrapper = makeElement({ tag: 'section', ownerDocument: doc, parentElement: root });
  const p1 = makeElement({ tag: 'p', ownerDocument: doc, parentElement: wrapper });
  const p2 = makeElement({ tag: 'p', ownerDocument: doc, parentElement: wrapper });
  const other = makeElement({ tag: 'div', ownerDocument: doc, parentElement: wrapper });
  wrapper.children = [p1, p2, other];
  assert.equal(dom.getCssPath(p2), 'section > p:nth-of-type(2)');
  assert.equal(dom.getCssPath(root), '');
});

test('ref registry keeps refs stable, resolves connected nodes and prunes stale ones', () => {
  const { dom } = loadDomUtils();
  assert.equal(dom.getOrCreateRef(null), '');
  const first = makeElement({ tag: 'button' });
  const second = makeElement({ tag: 'button' });
  const third = makeElement({ tag: 'button' });
  const firstRef = dom.getOrCreateRef(first);
  const secondRef = dom.getOrCreateRef(second);
  const thirdRef = dom.getOrCreateRef(third);
  assert.match(firstRef, /^e\d+$/);
  assert.notEqual(firstRef, secondRef);
  assert.notEqual(secondRef, thirdRef);
  assert.equal(dom.getOrCreateRef(first), firstRef);

  assert.equal(dom.resolveRef(''), null);
  assert.equal(dom.resolveRef('missing'), null);
  assert.equal(dom.resolveRef(` ${firstRef} `), first);
  second.isConnected = false;
  assert.equal(dom.resolveRef(secondRef), null);
  dom.pruneRegistry(1);
  assert.equal(dom.resolveRef(firstRef), first);
  assert.equal(dom.resolveRef(thirdRef), third);
  assert.equal(dom.resolveRef(secondRef), null);
});

test('describeElement and getSelectedText produce bounded labels and selection', () => {
  const { dom } = loadDomUtils({
    getSelection: () => ({ toString: () => '  selected   words\n here  ' }),
  });
  assert.equal(dom.describeElement(null), 'element');
  assert.equal(
    dom.describeElement(makeElement({ tag: 'button', attrs: { 'aria-label': 'Close' } })),
    'button «Close»',
  );
  assert.equal(dom.describeElement(makeElement({ tag: 'a', innerText: 'Read more' })), 'link «Read more»');
  assert.equal(dom.getSelectedText(), 'selected words here');

  const { dom: noSelectionDom, sandbox } = loadDomUtils();
  delete sandbox.getSelection;
  assert.equal(noSelectionDom.getSelectedText(), '');
});
