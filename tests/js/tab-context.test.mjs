import test from 'node:test';
import assert from 'node:assert/strict';

import { RUNTIME_MESSAGES } from '../../src/shared/constants.js';
import {
  CONTENT_FILES,
  findOnPage,
  getActiveTab,
  getPageContext,
  getTab,
  injectContentScripts,
  isRestrictedUrl,
  makeFallbackContext,
  navigateTab,
  sendAction,
  sendToTab,
} from '../../src/background/tab-context.js';

async function withChrome(chrome, fn) {
  const previous = globalThis.chrome;
  globalThis.chrome = chrome;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
  }
}

function createChrome(options = {}) {
  const calls = {
    query: [],
    get: [],
    sent: [],
    injected: [],
    update: [],
    added: 0,
    removed: 0,
  };
  const listeners = new Set();
  const tab = options.tab === undefined ? { id: 7, url: 'https://example.test/page', title: 'Example' } : options.tab;
  const chrome = {
    tabs: {
      async query(queryInfo) {
        calls.query.push(queryInfo);
        if (options.queryError) throw options.queryError;
        return options.activeTabs === undefined ? [tab] : options.activeTabs;
      },
      async get(tabId) {
        calls.get.push(tabId);
        if (options.getError) throw options.getError;
        return tab;
      },
      async sendMessage(tabId, message) {
        calls.sent.push([tabId, message]);
        if (options.sendMessage) return options.sendMessage(tabId, message, calls.sent.length);
        return { ok: true };
      },
      async update(tabId, updateProperties) {
        calls.update.push([tabId, updateProperties]);
        if (options.update) return options.update(tabId, updateProperties, listeners);
        return { id: tabId };
      },
      onUpdated: {
        addListener(listener) {
          calls.added += 1;
          listeners.add(listener);
        },
        removeListener(listener) {
          calls.removed += 1;
          listeners.delete(listener);
        },
      },
    },
    scripting: {
      async executeScript(injection) {
        calls.injected.push(injection);
        if (options.injectError) throw options.injectError;
      },
    },
  };
  return { chrome, calls, listeners, tab };
}

test('isRestrictedUrl blocks browser internals, stores and invalid URLs', () => {
  for (const url of [
    '',
    null,
    undefined,
    'not a url',
    'chrome://settings',
    'chrome-extension://abc/page.html',
    'chrome-search://local-ntp',
    'chrome-untrusted://new-tab-page',
    'edge://settings',
    'brave://settings',
    'opera://settings',
    'vivaldi://settings',
    'yandex://settings',
    'about:blank',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://example.test',
    'data:text/html,hi',
    'javascript:alert(1)',
    'blob:https://example.test/abc',
    'https://chromewebstore.google.com/detail/x',
    'https://chrome.google.com/webstore/detail/x',
    'https://microsoftedge.microsoft.com/addons/detail/x',
  ]) {
    assert.equal(isRestrictedUrl(url), true, `expected restricted: ${String(url)}`);
  }
  for (const url of [
    'https://example.test/page',
    'http://localhost:8080',
    'https://chrome.google.com/other',
    'https://microsoftedge.microsoft.com/other',
  ]) {
    assert.equal(isRestrictedUrl(url), false, `expected allowed: ${url}`);
  }
});

test('makeFallbackContext returns metadata-only restricted context', () => {
  const context = makeFallbackContext({ url: 'https://example.test/docs', title: 'Docs' }, 'unavailable');
  assert.equal(context.url, 'https://example.test/docs');
  assert.equal(context.title, 'Docs');
  assert.equal(context.hostname, 'example.test');
  assert.equal(context.lang, '');
  assert.equal(context.description, '');
  assert.equal(context.selection, '');
  assert.equal(context.section, 'summary');
  assert.deepEqual(context.headings, []);
  assert.equal(context.text, '');
  assert.equal(context.textLength, 0);
  assert.equal(context.textTruncated, false);
  assert.deepEqual(context.searchInputs, []);
  assert.deepEqual(context.interactive, []);
  assert.equal(context.restricted, true);
  assert.equal(context.restrictedReason, 'unavailable');
  assert.ok(!Number.isNaN(Date.parse(context.capturedAt)));

  const empty = makeFallbackContext(null);
  assert.equal(empty.url, '');
  assert.equal(empty.title, '');
  assert.equal(empty.hostname, '');
  assert.equal(empty.restrictedReason, 'restricted');

  const badUrl = makeFallbackContext({ url: '::::', title: 'Broken' });
  assert.equal(badUrl.hostname, '');
});

test('getActiveTab and getTab resolve explicit and active tabs or fail with NO_TAB', async () => {
  const first = createChrome();
  await withChrome(first.chrome, async () => {
    assert.deepEqual(await getActiveTab(), first.tab);
    assert.deepEqual(first.calls.query, [{ active: true, lastFocusedWindow: true }]);
    assert.deepEqual(await getTab(7), first.tab);
    assert.deepEqual(first.calls.get, [7]);
    assert.deepEqual(await getTab(undefined), first.tab);
  });

  const none = createChrome({ activeTabs: [] });
  await withChrome(none.chrome, async () => {
    assert.equal(await getActiveTab(), null);
    await assert.rejects(getTab(null), (error) => error.code === 'NO_TAB' && /No active tab/.test(error.message));
  });

  const failing = createChrome({ getError: new Error('gone') });
  await withChrome(failing.chrome, async () => {
    await assert.rejects(getTab(3), (error) => error.code === 'NO_TAB' && /Cannot access tab: gone/.test(error.message));
  });
});

test('sendToTab injects content scripts once when the receiver is missing', async () => {
  const { chrome, calls } = createChrome({
    sendMessage(tabId, message, attempt) {
      if (attempt === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { ok: true, echoed: message };
    },
  });
  await withChrome(chrome, async () => {
    const response = await sendToTab(9, { type: 'atp:content:ping' });
    assert.deepEqual(response, { ok: true, echoed: { type: 'atp:content:ping' } });
    assert.equal(calls.sent.length, 2);
    assert.deepEqual(calls.injected, [{ target: { tabId: 9 }, files: [...CONTENT_FILES] }]);
    assert.equal(calls.injected[0].files.length, 4);
  });
});

test('sendToTab reports unavailable content scripts and propagates other errors', async () => {
  const alwaysMissing = createChrome({
    sendMessage() {
      throw new Error('message port closed before a response was received');
    },
  });
  await withChrome(alwaysMissing.chrome, async () => {
    await assert.rejects(
      sendToTab(4, { type: 'atp:content:ping' }),
      (error) => error.code === 'CONTENT_UNAVAILABLE' && /not available on this tab/.test(error.message),
    );
    assert.equal(alwaysMissing.calls.sent.length, 2);
    assert.equal(alwaysMissing.calls.injected.length, 1);
  });

  const injectBlocked = createChrome({
    sendMessage() {
      throw new Error('Receiving end does not exist');
    },
    injectError: new Error('Cannot access contents of url'),
  });
  await withChrome(injectBlocked.chrome, async () => {
    await assert.rejects(
      injectContentScripts(4),
      (error) => error.code === 'PAGE_RESTRICTED' && /Cannot inject the page reader/.test(error.message),
    );
    await assert.rejects(sendToTab(4, { type: 'atp:content:ping' }), (error) => error.code === 'PAGE_RESTRICTED');
    assert.equal(injectBlocked.calls.sent.length, 1);
  });

  const otherError = createChrome({
    sendMessage() {
      throw new Error('Tab was closed');
    },
  });
  await withChrome(otherError.chrome, async () => {
    await assert.rejects(sendToTab(4, { type: 'atp:content:ping' }), /Tab was closed/);
    assert.equal(otherError.calls.injected.length, 0);
  });
});

test('getPageContext returns fallback context for restricted pages without messaging', async () => {
  const { chrome, calls, tab } = createChrome({
    tab: { id: 2, url: 'chrome://settings', title: 'Settings' },
  });
  await withChrome(chrome, async () => {
    const context = await getPageContext(2, { section: 'summary' });
    assert.equal(context.restricted, true);
    assert.equal(context.restrictedReason, 'restricted');
    assert.equal(context.url, tab.url);
    assert.equal(context.title, tab.title);
    assert.equal(calls.sent.length, 0);
  });
});

test('getPageContext forwards options and returns the content-script context', async () => {
  const { chrome, calls } = createChrome({
    sendMessage() {
      return { ok: true, context: { url: 'https://example.test/page', section: 'forms', textLength: 12 } };
    },
  });
  await withChrome(chrome, async () => {
    const context = await getPageContext(7, { section: 'forms', maxChars: 12000 });
    assert.deepEqual(context, { url: 'https://example.test/page', section: 'forms', textLength: 12 });
    assert.deepEqual(calls.sent, [
      [7, { type: RUNTIME_MESSAGES.contentGetContext, options: { section: 'forms', maxChars: 12000 } }],
    ]);
  });
});

test('getPageContext maps reader failures to coded errors or fallbacks', async () => {
  const readerError = createChrome({
    sendMessage() {
      return { ok: false, error: { code: 'READ_FAILED', message: 'The page is not ready' } };
    },
  });
  await withChrome(readerError.chrome, async () => {
    await assert.rejects(
      getPageContext(7),
      (error) => error.code === 'READ_FAILED' && error.message === 'The page is not ready',
    );
    const fallback = await getPageContext(7, {}, { fallbackOnError: true });
    assert.equal(fallback.restricted, true);
    assert.equal(fallback.restrictedReason, 'READ_FAILED');
    assert.equal(fallback.url, 'https://example.test/page');
  });

  const transportError = createChrome({
    sendMessage() {
      throw new Error('boom');
    },
  });
  await withChrome(transportError.chrome, async () => {
    await assert.rejects(
      getPageContext(7),
      (error) => error.code === 'PAGE_ACCESS_FAILED' && error.message === 'boom',
    );
    const fallback = await getPageContext(7, {}, { fallbackOnError: true });
    assert.equal(fallback.restricted, true);
    assert.equal(fallback.restrictedReason, 'unavailable');
  });

  const noReader = createChrome({
    sendMessage() {
      throw new Error('Receiving end does not exist');
    },
  });
  await withChrome(noReader.chrome, async () => {
    await assert.rejects(getPageContext(7), (error) => error.code === 'CONTENT_UNAVAILABLE');
    const fallback = await getPageContext(7, {}, { fallbackOnError: true });
    assert.equal(fallback.restrictedReason, 'CONTENT_UNAVAILABLE');
  });
});

test('sendAction runs only on allowed pages and surfaces action errors', async () => {
  const restricted = createChrome({ tab: { id: 2, url: 'chrome://extensions', title: 'Extensions' } });
  await withChrome(restricted.chrome, async () => {
    await assert.rejects(
      sendAction(2, 'click_element', { ref: 'e1' }),
      (error) => error.code === 'PAGE_RESTRICTED' && /browser internal pages/.test(error.message),
    );
    assert.equal(restricted.calls.sent.length, 0);
  });

  const success = createChrome({
    sendMessage() {
      return { ok: true, action: 'click_element', clicked: true };
    },
  });
  await withChrome(success.chrome, async () => {
    const result = await sendAction(7, 'click_element', { ref: 'e1' });
    assert.deepEqual(result, { ok: true, action: 'click_element', clicked: true });
    assert.deepEqual(success.calls.sent, [
      [7, { type: RUNTIME_MESSAGES.contentAction, tool: 'click_element', args: { ref: 'e1' } }],
    ]);
  });

  const denied = createChrome({
    sendMessage() {
      return { ok: false, error: { code: 'SENSITIVE_FIELD', message: 'Typing is blocked' } };
    },
  });
  await withChrome(denied.chrome, async () => {
    await assert.rejects(
      sendAction(7, 'type_text', { ref: 'e1', text: 'x' }),
      (error) => error.code === 'SENSITIVE_FIELD' && error.message === 'Typing is blocked',
    );
  });

  const generic = createChrome({
    sendMessage() {
      return { ok: false };
    },
  });
  await withChrome(generic.chrome, async () => {
    await assert.rejects(
      sendAction(7, 'click_element', {}),
      (error) => error.code === 'ACTION_FAILED' && error.message === 'The page action failed.',
    );
  });
});

test('findOnPage validates the tab and forwards results or errors', async () => {
  const restricted = createChrome({ tab: { id: 2, url: 'about:blank', title: '' } });
  await withChrome(restricted.chrome, async () => {
    await assert.rejects(findOnPage(2, 'price'), (error) => error.code === 'PAGE_RESTRICTED');
    assert.equal(restricted.calls.sent.length, 0);
  });

  const success = createChrome({
    sendMessage() {
      return { ok: true, query: 'price', count: 3, matches: [] };
    },
  });
  await withChrome(success.chrome, async () => {
    const result = await findOnPage(7, 'price', { highlight: true, maxResults: 8 });
    assert.deepEqual(result, { ok: true, query: 'price', count: 3, matches: [] });
    assert.deepEqual(success.calls.sent, [
      [7, { type: RUNTIME_MESSAGES.contentFind, query: 'price', options: { highlight: true, maxResults: 8 } }],
    ]);
  });

  const failed = createChrome({
    sendMessage() {
      return { ok: false, error: { code: 'FIND_FAILED', message: 'No reader' } };
    },
  });
  await withChrome(failed.chrome, async () => {
    await assert.rejects(findOnPage(7, 'x'), (error) => error.code === 'FIND_FAILED');
  });

  const generic = createChrome({
    sendMessage() {
      return { ok: false };
    },
  });
  await withChrome(generic.chrome, async () => {
    await assert.rejects(
      findOnPage(7, 'x'),
      (error) => error.code === 'FIND_FAILED' && error.message === 'Could not search the page.',
    );
  });
});

test('navigateTab resolves on load complete and cleans up its listener', async () => {
  const { chrome, calls, listeners } = createChrome({
    update(tabId, props, activeListeners) {
      queueMicrotask(() => {
        for (const listener of [...activeListeners]) {
          listener(999, { status: 'complete' });
          listener(tabId, { status: 'loading' });
          listener(tabId, { status: 'complete' });
        }
      });
      return { id: tabId };
    },
  });
  await withChrome(chrome, async () => {
    const result = await navigateTab(7, 'https://example.test/next');
    assert.deepEqual(result, { ok: true, action: 'navigate', url: 'https://example.test/next', completed: true });
    assert.deepEqual(calls.update, [[7, { url: 'https://example.test/next' }]]);
    assert.equal(calls.added, 1);
    assert.equal(calls.removed, 1);
    assert.equal(listeners.size, 0);
  });
});

test('navigateTab resolves with completed=false on timeout', async () => {
  const { chrome, listeners } = createChrome({
    update(tabId) {
      return { id: tabId };
    },
  });
  await withChrome(chrome, async () => {
    const result = await navigateTab(7, 'https://example.test/slow', 10);
    assert.deepEqual(result, { ok: true, action: 'navigate', url: 'https://example.test/slow', completed: false });
    assert.equal(listeners.size, 0);
  });
});

test('navigateTab rejects with NAVIGATION_FAILED when tabs.update fails', async () => {
  const { chrome, listeners } = createChrome({
    update() {
      return Promise.reject(new Error('Cannot navigate'));
    },
  });
  await withChrome(chrome, async () => {
    await assert.rejects(
      navigateTab(7, 'https://example.test/next', 100),
      (error) => error.code === 'NAVIGATION_FAILED' && error.message === 'Cannot navigate',
    );
    assert.equal(listeners.size, 0);
  });
});

test('content script list matches the manifest order', async () => {
  const fs = await import('node:fs');
  const manifest = JSON.parse(fs.readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.content_scripts[0].js, [...CONTENT_FILES]);
});
