import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOM_UTILS = fs.readFileSync(path.join(ROOT, 'src', 'content', 'dom-utils.js'), 'utf8');
const ACTIONS = fs.readFileSync(path.join(ROOT, 'src', 'content', 'actions.js'), 'utf8');

class FakeEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.bubbles = Boolean(options.bubbles);
    this.cancelable = Boolean(options.cancelable);
    this.composed = Boolean(options.composed);
    this.defaultPrevented = false;
    this.bubbles = Boolean(options.bubbles);
  }

  preventDefault() {
    this.defaultPrevented = true;
  }
}

function matches(node, selector) {
  return selector.split(',').some((part) => matchSingle(node, part.trim()));
}

function matchSingle(node, selector) {
  if (!node || node.nodeType !== 1) return false;
  let rest = selector;
  if (rest === ':disabled') return Boolean(node.disabled);
  const notMatch = /:not\(([^)]+)\)/.exec(rest);
  if (notMatch) {
    rest = rest.replace(notMatch[0], '');
    if (matchSingle(node, notMatch[1])) return false;
  }
  const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  let match;
  let remaining = rest;
  while ((match = attrRe.exec(rest))) {
    const [, name, value] = match;
    remaining = remaining.replace(match[0], '');
    if (!node.hasAttribute(name)) return false;
    if (value !== undefined && node.getAttribute(name) !== value) return false;
  }
  return remaining.trim() === '';
}

function createDoc() {
  const doc = {
    defaultView: null,
    baseURI: 'https://example.test/page',
    title: 'Example',
    activeElement: null,
    body: null,
    documentElement: null,
    getComputedStyle(element) {
      return element.__style || { display: 'block', visibility: 'visible', opacity: '1' };
    },
    getElementById() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    createTreeWalker() {
      return { nextNode: () => null };
    },
  };
  doc.defaultView = { getComputedStyle: doc.getComputedStyle };
  return doc;
}

function createElement(tag, options = {}) {
  const attrs = { ...(options.attrs || {}) };
  const element = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    ownerDocument: options.doc || createDoc(),
    attrs,
    parentElement: options.parentElement || null,
    form: options.form || null,
    hidden: Boolean(options.hidden),
    disabled: Boolean(options.disabled),
    readOnly: Boolean(options.readOnly),
    required: Boolean(options.required),
    isContentEditable: Boolean(options.isContentEditable),
    isConnected: options.isConnected ?? true,
    value: options.value ?? '',
    textContent: options.textContent ?? '',
    innerText: options.innerText ?? options.textContent ?? '',
    options: options.options || [],
    selectedIndex: options.selectedIndex ?? 0,
    style: options.style || {},
    dispatchEvents: [],
    children: [],
    clearClicks: 0,
    clicks: 0,
    focuses: 0,
    scrolls: [],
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
      return matches(element, selector);
    },
    closest(selector) {
      let node = element;
      while (node) {
        if (matches(node, selector)) return node;
        node = node.parentElement;
      }
      return null;
    },
    getBoundingClientRect() {
      return { width: 120, height: 32 };
    },
    getClientRects() {
      return [{ width: 120, height: 32 }];
    },
    focus() {
      element.focuses += 1;
      element.ownerDocument.activeElement = element;
    },
    scrollIntoView(options) {
      element.scrolls.push(options);
    },
    dispatchEvent(event) {
      element.dispatchEvents.push(event);
      return !event.defaultPrevented;
    },
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
    click() {
      element.clicks += 1;
      element.dispatchEvent(new FakeEvent('click', { bubbles: true }));
    },
  };
  return element;
}

function loadActions(sandboxOverrides = {}) {
  const doc = sandboxOverrides.document || createDoc();
  const sandbox = {
    console,
    URL,
    Event: FakeEvent,
    InputEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    MouseEvent: FakeEvent,
    document: doc,
    location: { href: 'https://example.test/page' },
    innerHeight: 800,
    scrollY: 0,
    scrollTo(...args) {
      sandbox.scrollCalls.push(args);
    },
    scrollCalls: [],
    getComputedStyle: doc.getComputedStyle,
    getSelection: () => ({ toString: () => '' }),
    ...sandboxOverrides,
  };
  vm.createContext(sandbox);
  vm.runInContext(DOM_UTILS, sandbox, { filename: 'dom-utils.js' });
  vm.runInContext(ACTIONS, sandbox, { filename: 'actions.js' });
  return { sandbox, dom: sandbox.__AskThisPage.dom, actions: sandbox.__AskThisPage.actions, doc };
}

function setup() {
  const doc = createDoc();
  const { sandbox, dom, actions } = loadActions({ document: doc });
  return { sandbox, dom, actions, doc };
}

function expectCode(code, pattern) {
  return (error) => {
    assert.equal(error.code, code);
    if (pattern) assert.match(error.message, pattern);
    return true;
  };
}

test('clickElement validates refs and visibility and clicks resolved elements', () => {
  const { dom, actions } = setup();
  assert.throws(() => actions.clickElement({ ref: 'missing' }), expectCode('NOT_FOUND', /was not found/));
  assert.throws(() => actions.clickElement(), expectCode('NOT_FOUND'));

  const hidden = createElement('button', { hidden: true, textContent: 'Hidden' });
  const hiddenRef = dom.getOrCreateRef(hidden);
  assert.throws(() => actions.clickElement({ ref: hiddenRef }), expectCode('NOT_VISIBLE', /not visible/));

  const disabled = createElement('button', { disabled: true, textContent: 'Disabled' });
  const disabledRef = dom.getOrCreateRef(disabled);
  assert.throws(() => actions.clickElement({ ref: disabledRef }), expectCode('DISABLED'));

  const link = createElement('a', {
    attrs: { href: '/docs', 'aria-label': 'Read docs' },
    textContent: 'Docs',
  });
  const linkRef = dom.getOrCreateRef(link);
  const result = actions.clickElement({ ref: ` ${linkRef} ` });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'click_element');
  assert.equal(result.target, 'link «Read docs»');
  assert.equal(result.href, 'https://example.test/docs');
  assert.equal(link.clicks, 1);
  assert.equal(link.scrolls.length, 1);

  const plain = createElement('div', { attrs: { role: 'button' }, textContent: 'Run' });
  const plainRef = dom.getOrCreateRef(plain);
  plain.click = undefined;
  const plainResult = actions.clickElement({ ref: plainRef });
  assert.equal(plainResult.href, undefined);
  assert.ok(plain.dispatchEvents.some((event) => event.type === 'click' && event.bubbles));
});

test('typeText fills inputs and textareas with clear/append semantics and submits forms', () => {
  const { dom, actions, sandbox } = setup();
  const form = createElement('form', { attrs: { action: '/search', role: 'search' } });
  const submit = createElement('button', { attrs: { type: 'submit' }, textContent: 'Search' });
  const input = createElement('input', { attrs: { type: 'search', placeholder: 'Search' }, form });
  input.value = 'old';
  const inputRef = dom.getOrCreateRef(input);
  const formSubmitCalls = [];
  form.requestSubmit = (submitter) => formSubmitCalls.push(submitter);
  form.querySelectorAll = () => [submit];
  submit.ownerDocument = input.ownerDocument;

  const first = actions.typeText({ ref: inputRef, text: 'widget', submit: true });
  assert.equal(first.ok, true);
  assert.equal(first.action, 'type_text');
  assert.equal(first.fieldType, 'search');
  assert.equal(first.textLength, 6);
  assert.equal(first.submitted, true);
  assert.equal(first.submitMethod, 'form');
  assert.equal(input.value, 'widget');
  assert.equal(input.focuses, 1);
  assert.deepEqual(input.dispatchEvents.map((event) => event.type), ['input', 'change']);
  assert.equal(formSubmitCalls.length, 1);
  assert.equal(formSubmitCalls[0], submit);

  const appended = actions.typeText({ ref: inputRef, text: 's', clear: false });
  assert.equal(appended.submitted, false);
  assert.equal(appended.submitMethod, null);
  assert.equal(input.value, 'widgets');
  assert.equal(appended.note, 'Text entered.');

  const textarea = createElement('textarea', { attrs: { placeholder: 'Notes' } });
  textarea.value = 'line';
  const textareaRef = dom.getOrCreateRef(textarea);
  const textareaResult = actions.typeText({ ref: textareaRef, text: '\nmore', clear: false });
  assert.equal(textareaResult.fieldType, 'textarea');
  assert.equal(textarea.value, 'line\nmore');

  const editable = createElement('div', { isContentEditable: true, textContent: 'Hello' });
  const editableRef = dom.getOrCreateRef(editable);
  const editableResult = actions.typeText({ ref: editableRef, text: ' world', clear: false });
  assert.equal(editableResult.fieldType, 'div');
  assert.equal(editable.textContent, 'Hello world');

  const keyOnly = createElement('input', { attrs: { type: 'text', placeholder: 'Find' }, parentElement: null });
  const keyRef = dom.getOrCreateRef(keyOnly);
  const keyResult = actions.typeText({ ref: keyRef, text: 'q', submit: true });
  assert.equal(keyResult.submitted, false);
  assert.equal(keyResult.submitMethod, 'synthetic-enter');
  assert.ok(keyOnly.dispatchEvents.some((event) => event.type === 'keydown'));

  assert.equal(sandbox.__AskThisPage.dom, dom);
});

test('typeText blocks sensitive, disabled, read-only and non-editable targets', () => {
  const { dom, actions } = setup();
  const password = createElement('input', { attrs: { type: 'password' } });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(password), text: 'secret' }),
    expectCode('SENSITIVE_FIELD', /password, OTP and payment/),
  );

  const card = createElement('input', { attrs: { type: 'text', autocomplete: 'cc-number' } });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(card), text: '4111' }),
    expectCode('SENSITIVE_FIELD'),
  );

  const disabled = createElement('input', { attrs: { type: 'text' }, disabled: true });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(disabled), text: 'x' }),
    expectCode('DISABLED'),
  );

  const checkbox = createElement('input', { attrs: { type: 'checkbox' } });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(checkbox), text: 'x' }),
    expectCode('NOT_EDITABLE', /not supported/),
  );

  const readOnly = createElement('input', { attrs: { type: 'text' }, readOnly: true });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(readOnly), text: 'x' }),
    expectCode('NOT_EDITABLE', /read-only/),
  );

  const readOnlyArea = createElement('textarea', { readOnly: true });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(readOnlyArea), text: 'x' }),
    expectCode('NOT_EDITABLE', /read-only/),
  );

  const div = createElement('div', { textContent: 'Not editable' });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(div), text: 'x' }),
    expectCode('NOT_EDITABLE', /does not accept text/),
  );

  const input = createElement('input', { attrs: { type: 'text' } });
  assert.throws(
    () => actions.typeText({ ref: dom.getOrCreateRef(input), text: 'x'.repeat(4001) }),
    expectCode('INVALID_ARGUMENT', /too long/),
  );
});

test('typeText submits without a form through a nearby button when available', () => {
  const { dom, actions } = setup();
  const button = createElement('button', { textContent: 'Search' });
  const container = createElement('div');
  container.querySelectorAll = () => [button];
  const input = createElement('input', { attrs: { type: 'search' }, parentElement: container });
  const result = actions.typeText({ ref: dom.getOrCreateRef(input), text: 'shoes', submit: true });
  assert.equal(result.submitted, true);
  assert.equal(result.submitMethod, 'button');
  assert.equal(button.clicks, 1);
  assert.equal(result.note, 'Text entered and form submitted. The page may be updating.');
});

test('selectOption matches values, labels and substrings and dispatches change events', () => {
  const { dom, actions } = setup();
  const div = createElement('div');
  assert.throws(
    () => actions.selectOption({ ref: dom.getOrCreateRef(div), option: 'A' }),
    expectCode('NOT_SELECT', /not a <select>/),
  );
  const sensitive = createElement('select', { attrs: { autocomplete: 'cc-exp' } });
  assert.throws(
    () => actions.selectOption({ ref: dom.getOrCreateRef(sensitive), option: 'A' }),
    expectCode('SENSITIVE_FIELD'),
  );
  const disabled = createElement('select', { disabled: true });
  assert.throws(
    () => actions.selectOption({ ref: dom.getOrCreateRef(disabled), option: 'A' }),
    expectCode('DISABLED'),
  );

  const options = [
    { value: 'en', label: 'English', textContent: 'English' },
    { value: 'ru', label: 'Русский', textContent: 'Русский' },
    { value: 'de', label: 'German (Deutsch)', textContent: 'German (Deutsch)' },
  ];
  const select = createElement('select', { options, attrs: { 'aria-label': 'Language' } });
  let selectValue = '';
  let selectIndex = -1;
  Object.defineProperty(select, 'value', {
    get: () => selectValue,
    set: (value) => {
      selectValue = value;
      selectIndex = options.findIndex((option) => option.value === value);
    },
  });
  Object.defineProperty(select, 'selectedIndex', {
    get: () => selectIndex,
    set: (value) => {
      selectIndex = value;
    },
  });
  const ref = dom.getOrCreateRef(select);

  assert.throws(
    () => actions.selectOption({ ref, option: '   ' }),
    expectCode('INVALID_ARGUMENT', /must not be empty/),
  );

  const byValue = actions.selectOption({ ref, option: 'ru' });
  assert.equal(byValue.option, 'Русский');
  assert.equal(select.value, 'ru');
  assert.equal(select.focuses, 1);
  assert.deepEqual(select.dispatchEvents.map((event) => event.type), ['input', 'change']);
  assert.equal(byValue.target, 'combobox «Language»');

  const byLabel = actions.selectOption({ ref, option: '  english ' });
  assert.equal(byLabel.option, 'English');
  assert.equal(select.value, 'en');

  const bySubstring = actions.selectOption({ ref, option: 'deutsch' });
  assert.equal(bySubstring.option, 'German (Deutsch)');
  assert.equal(select.value, 'de');
  assert.equal(select.selectedIndex, 2);

  assert.throws(
    () => actions.selectOption({ ref, option: 'klingon' }),
    expectCode('OPTION_NOT_FOUND', /was not found/),
  );
});

test('pressKey validates keys, dispatches keyboard events and submits on Enter outside textareas', () => {
  const { dom, actions } = setup();
  assert.throws(() => actions.pressKey({ key: 'F5' }), expectCode('INVALID_KEY', /not allowed/));
  assert.throws(() => actions.pressKey({}), expectCode('INVALID_KEY'));

  const textarea = createElement('textarea');
  const areaRef = dom.getOrCreateRef(textarea);
  const areaResult = actions.pressKey({ key: 'Enter', ref: areaRef });
  assert.equal(areaResult.submitted, false);
  assert.deepEqual(textarea.dispatchEvents.map((event) => event.type), ['keydown', 'keypress', 'keyup']);
  assert.equal(areaResult.target, 'textbox «textarea»');

  const form = createElement('form');
  const submit = createElement('button', { attrs: { type: 'submit' }, textContent: 'Go' });
  const submitted = [];
  form.requestSubmit = (submitter) => submitted.push(submitter);
  form.querySelectorAll = () => [submit];
  const input = createElement('input', { attrs: { type: 'search', placeholder: 'Find' }, form });
  const inputRef = dom.getOrCreateRef(input);
  const result = actions.pressKey({ key: 'Enter', ref: inputRef });
  assert.equal(result.submitted, true);
  assert.equal(result.submitMethod, 'form');
  assert.equal(submitted[0], submit);
  assert.equal(input.focuses, 1);

  const button = createElement('button', { textContent: 'Search', parentElement: null });
  const container = createElement('div');
  container.querySelectorAll = () => [button];
  const keyInput = createElement('input', { attrs: { type: 'search', placeholder: 'Find' }, parentElement: container });
  const buttonResult = actions.pressKey({ key: 'Enter', ref: dom.getOrCreateRef(keyInput) });
  assert.equal(buttonResult.submitted, true);
  assert.equal(buttonResult.submitMethod, 'button');
  assert.equal(button.clicks, 1);
});

test('pressKey falls back to the document active element and rejects disabled targets', () => {
  const doc = createDoc();
  const active = createElement('button', { textContent: 'Active', doc });
  doc.activeElement = active;
  const { dom, actions } = loadActions({ document: doc });
  const activeResult = actions.pressKey({ key: 'Tab' });
  assert.equal(activeResult.key, 'Tab');
  assert.equal(active.focuses, 1);
  assert.deepEqual(active.dispatchEvents.map((event) => event.type), ['keydown', 'keyup']);

  const disabled = createElement('button', { disabled: true });
  assert.throws(
    () => actions.pressKey({ key: 'Escape', ref: dom.getOrCreateRef(disabled) }),
    expectCode('DISABLED'),
  );
});

test('scrollPage clamps amounts and reports page bounds for each direction', () => {
  const doc = createDoc();
  doc.documentElement = { scrollHeight: 2400 };
  doc.body = { scrollHeight: 2500 };
  const { sandbox, actions } = loadActions({ document: doc, innerHeight: 800, scrollY: 500 });
  const scrollCalls = sandbox.scrollCalls;

  const down = actions.scrollPage({ direction: 'down', amount: 50 });
  assert.equal(down.previousY, 500);
  assert.equal(down.targetY, 600);
  assert.equal(down.pageHeight, 2500);
  assert.equal(down.viewportHeight, 800);
  assert.equal(down.atTop, false);
  assert.equal(down.atBottom, false);
  assert.deepEqual(JSON.parse(JSON.stringify(scrollCalls.at(-1))), [{ top: 600, behavior: 'smooth' }]);

  const up = actions.scrollPage({ direction: 'up', amount: 99999 });
  assert.equal(up.targetY, 0);
  assert.equal(up.atTop, true);

  const top = actions.scrollPage({ direction: 'top' });
  assert.equal(top.targetY, 0);

  const bottom = actions.scrollPage({ direction: 'bottom' });
  assert.equal(bottom.targetY, 1700);
  assert.equal(bottom.atBottom, true);

  const huge = actions.scrollPage({ direction: 'down', amount: 5000 });
  assert.equal(huge.targetY, 1700);
  assert.equal(huge.atBottom, true);
});

test('scrollPage uses positional scrollTo when options form throws', () => {
  const doc = createDoc();
  doc.documentElement = { scrollHeight: 1000 };
  doc.body = { scrollHeight: 1000 };
  const calls = [];
  const { actions, sandbox } = loadActions({
    document: doc,
    innerHeight: 400,
    scrollY: 0,
    scrollTo(...args) {
      if (typeof args[0] === 'object') throw new Error('options unsupported');
      calls.push(args);
      sandbox.scrollCalls.push(args);
    },
    scrollCalls: [],
  });
  const result = actions.scrollPage({ direction: 'down' });
  assert.equal(result.targetY, 600);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[0, 600]]);
});

test('run dispatches known tools, rejects unknown tools and loads once', () => {
  const { sandbox, actions, doc } = setup();
  doc.documentElement = { scrollHeight: 800 };
  doc.body = { scrollHeight: 800 };
  assert.throws(
    () => actions.run('does_not_exist', {}),
    (error) => error.code === 'UNKNOWN_TOOL' && /Unknown page action/.test(error.message),
  );

  const scrolled = actions.run('scroll_page', null);
  assert.equal(scrolled.ok, true);
  assert.equal(scrolled.action, 'scroll_page');
  const loaded = actions;
  vm.runInContext(ACTIONS, sandbox, { filename: 'actions-again.js' });
  assert.equal(sandbox.__AskThisPage.actions, loaded);
});
