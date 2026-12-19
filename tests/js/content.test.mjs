import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'content', 'content.js'), 'utf8');

function createChrome() {
  const listeners = [];
  const chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          listeners.push(listener);
        },
      },
    },
  };
  return { chrome, listeners };
}

function loadContent({ atp = {}, chrome = createChrome().chrome, sandboxOverrides = {} } = {}) {
  const sandbox = {
    console,
    location: { href: 'https://example.test/page' },
    __AskThisPage: atp,
    ...(chrome ? { chrome } : {}),
    ...sandboxOverrides,
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'content.js' });
  return sandbox;
}

function dispatch(listener, message) {
  return new Promise((resolve) => {
    const returned = listener(message, {}, (response) => resolve(JSON.parse(JSON.stringify(response))));
    if (returned !== true) resolve({ returned });
  });
}

function makeExtractor() {
  const calls = [];
  return {
    calls,
    collectPageContext(options) {
      calls.push(['collectPageContext', options]);
      return { url: 'https://example.test/page', options };
    },
    findOnPage(query, options) {
      calls.push(['findOnPage', query, options]);
      return { ok: true, count: 2, matches: [] };
    },
    stepFindOnPage(direction) {
      calls.push(['stepFindOnPage', direction]);
      return { ok: true, current: 1, total: 2 };
    },
    clearHighlights() {
      calls.push(['clearHighlights']);
    },
  };
}

function makeActions() {
  const calls = [];
  return {
    calls,
    run(tool, args) {
      calls.push([tool, args]);
      return { ok: true, action: tool, args };
    },
  };
}

test('content router answers ping and forwards context, find and action messages', async () => {
  const { chrome, listeners } = createChrome();
  const extractor = makeExtractor();
  const actions = makeActions();
  const sandbox = loadContent({ atp: { extractor, actions }, chrome });
  assert.equal(sandbox.__ATP_CONTENT_READY__, true);
  assert.equal(listeners.length, 1);
  const listener = listeners[0];

  assert.deepEqual(await dispatch(listener, { type: 'atp:content:ping' }), {
    ok: true,
    ready: true,
    version: '0.1.0',
    url: 'https://example.test/page',
    canRead: true,
    canAct: true,
  });

  assert.deepEqual(await dispatch(listener, { type: 'atp:content:getContext' }), {
    ok: true,
    context: { url: 'https://example.test/page', options: {} },
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:getContext', options: { section: 'forms' } }), {
    ok: true,
    context: { url: 'https://example.test/page', options: { section: 'forms' } },
  });

  assert.deepEqual(
    await dispatch(listener, { type: 'atp:content:find', query: 'widget', options: { highlight: false } }),
    { ok: true, count: 2, matches: [] },
  );
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:findStep', direction: 'next' }), {
    ok: true,
    current: 1,
    total: 2,
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:findClear' }), { ok: true });

  assert.deepEqual(await dispatch(listener, { type: 'atp:content:action', tool: 'scroll_page', args: { direction: 'down' } }), {
    ok: true,
    action: 'scroll_page',
    args: { direction: 'down' },
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:action', tool: 'click_element' }), {
    ok: true,
    action: 'click_element',
    args: {},
  });

  assert.deepEqual(JSON.parse(JSON.stringify(extractor.calls)), [
    ['collectPageContext', {}],
    ['collectPageContext', { section: 'forms' }],
    ['findOnPage', 'widget', { highlight: false }],
    ['stepFindOnPage', 'next'],
    ['clearHighlights'],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(actions.calls)), [
    ['scroll_page', { direction: 'down' }],
    ['click_element', {}],
  ]);
});

test('content router rejects unknown, foreign and malformed messages', async () => {
  const { chrome, listeners } = createChrome();
  loadContent({ atp: { extractor: makeExtractor(), actions: makeActions() }, chrome });
  const listener = listeners[0];

  assert.equal(listener({ type: 'atp:other:ping' }, {}, () => {}), false);
  assert.equal(listener({ type: 42 }, {}, () => {}), false);
  assert.equal(listener(null, {}, () => {}), false);

  assert.deepEqual(await dispatch(listener, { type: 'atp:content:unknown' }), {
    ok: false,
    error: { code: 'UNKNOWN_MESSAGE', message: 'Unknown content message: atp:content:unknown' },
  });
});

test('content router reports unavailable modules when extractor or actions are missing', async () => {
  const { chrome, listeners } = createChrome();
  loadContent({ atp: {}, chrome });
  const listener = listeners[0];

  assert.deepEqual(await dispatch(listener, { type: 'atp:content:ping' }), {
    ok: true,
    ready: true,
    version: '0.1.0',
    url: 'https://example.test/page',
    canRead: false,
    canAct: false,
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:getContext', options: { section: 'full' } }), {
    ok: false,
    error: { code: 'READER_UNAVAILABLE', message: 'Page reader is not loaded.' },
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:find', query: 'x' }), {
    ok: false,
    error: { code: 'READER_UNAVAILABLE', message: 'Page reader is not loaded.' },
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:findStep', direction: 'next' }), {
    ok: false,
    error: { code: 'READER_UNAVAILABLE', message: 'Page reader is not loaded.' },
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:findClear' }), { ok: true });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:action', tool: 'click_element', args: {} }), {
    ok: false,
    error: { code: 'ACTIONS_UNAVAILABLE', message: 'Page actions are not loaded.' },
  });
});

test('content router serializes thrown errors with their codes', async () => {
  const extractor = makeExtractor();
  let mode = 'coded';
  extractor.collectPageContext = () => {
    if (mode === 'coded') {
      throw Object.assign(new Error('Reader failed'), { code: 'READ_FAILED' });
    }
    throw new Error('Plain failure');
  };
  const actions = makeActions();
  actions.run = () => {
    throw 'plain string failure';
  };
  const { chrome, listeners } = createChrome();
  loadContent({ atp: { extractor, actions }, chrome });
  const listener = listeners[0];

  assert.deepEqual(await dispatch(listener, { type: 'atp:content:getContext' }), {
    ok: false,
    error: { code: 'READ_FAILED', message: 'Reader failed' },
  });
  mode = 'plain';
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:getContext' }), {
    ok: false,
    error: { code: 'CONTENT_ERROR', message: 'Plain failure' },
  });
  assert.deepEqual(await dispatch(listener, { type: 'atp:content:action', tool: 'click_element' }), {
    ok: false,
    error: { code: 'CONTENT_ERROR', message: 'plain string failure' },
  });
});

test('content router initializes once and skips chrome wiring when chrome is absent', () => {
  const { chrome, listeners } = createChrome();
  const extractor = makeExtractor();
  const sandbox = loadContent({ atp: { extractor }, chrome });
  const listener = listeners[0];
  vm.runInContext(SOURCE, sandbox, { filename: 'content-again.js' });
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0], listener);
  assert.equal(sandbox.__AskThisPage.extractor, extractor);

  const noChrome = loadContent({ atp: {} });
  assert.equal(noChrome.__ATP_CONTENT_READY__, true);
});
