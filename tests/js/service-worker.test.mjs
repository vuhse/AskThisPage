import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PORT_MESSAGES,
  PORT_NAME,
  QUICK_MODES,
  RUNTIME_MESSAGES,
  STORAGE_KEYS,
} from '../../src/shared/constants.js';

function createChromeMock() {
  const state = {
    storageLocal: {},
    storageSession: {},
    runtimeMessages: [],
    sidePanelOpen: [],
    optionsOpened: 0,
    menus: [],
    defaultSuggestion: null,
    suggestions: [],
    tabQueries: [],
    tabs: [],
    tabsGet: [],
    tabsSend: [],
    scriptsExecuted: [],
    updatedListeners: new Set(),
    connectListeners: [],
    messageListeners: [],
    menuClickListeners: [],
    commandListeners: [],
    omniboxChangeListeners: [],
    omniboxEnterListeners: [],
    installedListeners: [],
    startupListeners: [],
    tabRemovedListeners: [],
    i18n: {
      extName: 'AskThisPage',
      extDescription: 'Description',
      actionTitle: 'Open AskThisPage',
      contextMenuAskSelection: 'Ask about selection',
      contextMenuTranslateSelection: 'Translate selection',
      contextMenuAskPage: 'Ask about page',
      omniboxDefault: 'Ask <this> & "that"',
      omniboxSuggestion: 'Ask: %s',
    },
    activeTabResult: [{ id: 9, url: 'https://example.test/page', title: 'Example' }],
    tabById: { id: 3, url: 'chrome://settings', title: 'Settings' },
    sendMessageError: null,
  };
  const chrome = {
    runtime: {
      lastError: undefined,
      onConnect: {
        addListener(listener) {
          state.connectListeners.push(listener);
        },
      },
      onMessage: {
        addListener(listener) {
          state.messageListeners.push(listener);
        },
      },
      onInstalled: {
        addListener(listener) {
          state.installedListeners.push(listener);
        },
      },
      onStartup: {
        addListener(listener) {
          state.startupListeners.push(listener);
        },
      },
      async sendMessage(message) {
        if (state.sendMessageError) throw state.sendMessageError;
        state.runtimeMessages.push(message);
      },
      async openOptionsPage() {
        state.optionsOpened += 1;
      },
    },
    i18n: {
      getMessage(key) {
        return state.i18n[key] || '';
      },
    },
    storage: {
      local: {
        async get(key) {
          if (typeof key === 'string') {
            return Object.prototype.hasOwnProperty.call(state.storageLocal, key)
              ? { [key]: state.storageLocal[key] }
              : {};
          }
          return { ...state.storageLocal };
        },
        async set(values) {
          Object.assign(state.storageLocal, values);
        },
      },
      session: {
        async set(values) {
          Object.assign(state.storageSession, values);
        },
      },
    },
    sidePanel: {
      async open(options) {
        state.sidePanelOpen.push(options);
      },
    },
    contextMenus: {
      removeAll(callback) {
        state.menus = [];
        callback?.();
      },
      create(options, callback) {
        state.menus.push(options);
        callback?.();
      },
      onClicked: {
        addListener(listener) {
          state.menuClickListeners.push(listener);
        },
      },
    },
    commands: {
      onCommand: {
        addListener(listener) {
          state.commandListeners.push(listener);
        },
      },
    },
    omnibox: {
      setDefaultSuggestion(suggestion) {
        state.defaultSuggestion = suggestion;
      },
      onInputChanged: {
        addListener(listener) {
          state.omniboxChangeListeners.push(listener);
        },
      },
      onInputEntered: {
        addListener(listener) {
          state.omniboxEnterListeners.push(listener);
        },
      },
    },
    tabs: {
      async query(queryInfo) {
        state.tabQueries.push(queryInfo);
        return state.activeTabResult;
      },
      async get(tabId) {
        state.tabsGet.push(tabId);
        return state.tabById;
      },
      async sendMessage(...args) {
        state.tabsSend.push(args);
        return { ok: true };
      },
      async update(...args) {
        state.tabsUpdate = args;
        return { id: args[0] };
      },
      onUpdated: {
        addListener(listener) {
          state.updatedListeners.add(listener);
        },
        removeListener(listener) {
          state.updatedListeners.delete(listener);
        },
      },
      onRemoved: {
        addListener(listener) {
          state.tabRemovedListeners.push(listener);
        },
      },
    },
    scripting: {
      async executeScript(injection) {
        state.scriptsExecuted.push(injection);
      },
    },
  };
  return { chrome, state };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const { chrome, state } = createChromeMock();
globalThis.chrome = chrome;
await import('../../src/background/service-worker.js');

test('service worker registers listeners and sets escaped omnibox default suggestion', () => {
  assert.equal(state.connectListeners.length, 1);
  assert.equal(state.messageListeners.length, 1);
  assert.equal(state.menuClickListeners.length, 1);
  assert.equal(state.commandListeners.length, 1);
  assert.equal(state.omniboxChangeListeners.length, 1);
  assert.equal(state.omniboxEnterListeners.length, 1);
  assert.equal(state.installedListeners.length, 1);
  assert.equal(state.startupListeners.length, 1);
  assert.equal(state.tabRemovedListeners.length, 1);
  assert.deepEqual(state.defaultSuggestion, {
    description: 'Ask &lt;this&gt; &amp; &quot;that&quot;',
  });
});

test('install and startup create all context menus and install opens options', () => {
  state.menus = [];
  state.optionsOpened = 0;
  for (const listener of state.installedListeners) listener({ reason: 'install' });
  assert.equal(state.optionsOpened, 1);
  assert.deepEqual(
    state.menus.map((menu) => ({
      id: menu.id,
      title: menu.title,
      contexts: menu.contexts,
    })),
    [
      { id: 'atp-ask-selection', title: 'Ask about selection', contexts: ['selection'] },
      { id: 'atp-translate-selection', title: 'Translate selection', contexts: ['selection'] },
      { id: 'atp-ask-page', title: 'Ask about page', contexts: ['page'] },
    ],
  );

  state.menus = [];
  for (const listener of state.installedListeners) listener({ reason: 'update' });
  assert.equal(state.optionsOpened, 1);
  assert.equal(state.menus.length, 3);

  state.menus = [];
  for (const listener of state.startupListeners) listener();
  assert.equal(state.menus.length, 3);
});

test('context menu actions persist pending intents, open the side panel and broadcast', async () => {
  state.storageSession = {};
  state.sidePanelOpen = [];
  state.runtimeMessages = [];
  state.menuClickListeners[0](
    { menuItemId: 'atp-ask-selection', selectionText: 'Selected words' },
    { id: 5 },
  );
  await flush();
  const askIntent = state.storageSession[STORAGE_KEYS.pendingIntent];
  assert.equal(askIntent.mode, 'explainSelection');
  assert.equal(askIntent.selection, 'Selected words');
  assert.equal(askIntent.focus, false);
  assert.match(askIntent.id, /^intent-/);
  assert.ok(typeof askIntent.ts === 'number');
  assert.deepEqual(state.sidePanelOpen.at(-1), { tabId: 5 });
  assert.equal(state.runtimeMessages.at(-1).type, RUNTIME_MESSAGES.panelIntent);
  assert.equal(state.runtimeMessages.at(-1).intent.id, askIntent.id);

  state.sidePanelOpen = [];
  state.menuClickListeners[0](
    { menuItemId: 'atp-translate-selection', selectionText: 'Hallo' },
    { id: 6 },
  );
  await flush();
  const translateIntent = state.storageSession[STORAGE_KEYS.pendingIntent];
  assert.equal(translateIntent.mode, QUICK_MODES.translateSelection);
  assert.equal(translateIntent.selection, 'Hallo');
  assert.deepEqual(state.sidePanelOpen.at(-1), { tabId: 6 });

  state.tabQueries = [];
  state.sidePanelOpen = [];
  state.menuClickListeners[0]({ menuItemId: 'atp-ask-page' }, null);
  await flush();
  const pageIntent = state.storageSession[STORAGE_KEYS.pendingIntent];
  assert.equal(pageIntent.mode, QUICK_MODES.ask);
  assert.equal(pageIntent.focus, true);
  assert.deepEqual(state.tabQueries.at(-1), { active: true, lastFocusedWindow: true });
  assert.deepEqual(state.sidePanelOpen.at(-1), { tabId: 9 });

  state.sidePanelOpen = [];
  state.menuClickListeners[0]({ menuItemId: 'unknown-menu' }, { id: 7 });
  await flush();
  assert.equal(state.sidePanelOpen.length, 0);
});

test('keyboard commands open the panel with the matching intent', async () => {
  state.sidePanelOpen = [];
  state.commandListeners[0]('open-panel');
  await flush();
  let intent = state.storageSession[STORAGE_KEYS.pendingIntent];
  assert.equal(intent.mode, QUICK_MODES.ask);
  assert.equal(intent.focus, true);
  assert.deepEqual(state.sidePanelOpen.at(-1), { tabId: 9 });

  state.commandListeners[0]('translate-selection');
  await flush();
  intent = state.storageSession[STORAGE_KEYS.pendingIntent];
  assert.equal(intent.mode, QUICK_MODES.translateSelection);
  assert.equal(intent.focus, false);

  const count = state.sidePanelOpen.length;
  state.commandListeners[0]('something-else');
  await flush();
  assert.equal(state.sidePanelOpen.length, count);
});

test('omnibox suggestions escape markup and enter opens the panel with the prompt', async () => {
  const suggestions = [];
  state.omniboxChangeListeners[0]('', (value) => suggestions.push(...value));
  assert.equal(suggestions.length, 0);

  state.omniboxChangeListeners[0]('  <tag> & "x"  ', (value) => suggestions.push(...value));
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].content, '  <tag> & "x"  ');
  assert.equal(
    suggestions[0].description,
    'Ask: <match>&lt;tag&gt; &amp; &quot;x&quot;</match>',
  );

  state.sidePanelOpen = [];
  state.omniboxEnterListeners[0]('   ');
  await flush();
  assert.equal(state.sidePanelOpen.length, 0);

  state.omniboxEnterListeners[0]('  how do I search?  ');
  await flush();
  const intent = state.storageSession[STORAGE_KEYS.pendingIntent];
  assert.equal(intent.mode, QUICK_MODES.ask);
  assert.equal(intent.prompt, 'how do I search?');
  assert.equal(intent.focus, false);
  assert.deepEqual(state.sidePanelOpen.at(-1), { tabId: 9 });
});

test('runtime messages route page context and provider test requests', async () => {
  const listener = state.messageListeners[0];
  assert.equal(listener(null, {}, () => {}), false);
  assert.equal(listener({ type: 42 }, {}, () => {}), false);
  assert.equal(listener({ type: 'atp:unknown' }, {}, () => {}), false);

  state.storageLocal[STORAGE_KEYS.settings] = {
    behavior: { maxContextChars: 4000 },
  };
  const contextResponse = await new Promise((resolve) => {
    const returned = listener(
      { type: RUNTIME_MESSAGES.pageGetContext, tabId: 3, section: 'summary' },
      {},
      resolve,
    );
    assert.equal(returned, true);
  });
  assert.equal(contextResponse.ok, true);
  assert.equal(contextResponse.context.restricted, true);
  assert.equal(contextResponse.context.restrictedReason, 'restricted');
  assert.equal(contextResponse.context.url, 'chrome://settings');
  assert.equal(contextResponse.context.title, 'Settings');

  const providerResponse = await new Promise((resolve) => {
    const returned = listener(
      {
        type: RUNTIME_MESSAGES.providerTest,
        settings: { provider: 'gemini', providers: { gemini: { apiKey: '' } } },
      },
      {},
      resolve,
    );
    assert.equal(returned, true);
  });
  assert.equal(providerResponse.ok, false);
  assert.equal(providerResponse.error.code, 'MISSING_API_KEY');
  assert.equal(providerResponse.error.provider, 'gemini');
});

test('panel port ask reports provider validation errors and ignores malformed traffic', async () => {
  const connect = state.connectListeners[0];
  const foreignPort = {
    name: 'other-port',
    onMessage: { addListener() {} },
    onDisconnect: { addListener() {} },
  };
  connect(foreignPort);

  const messageListeners = [];
  const disconnectListeners = [];
  const posted = [];
  const port = {
    name: PORT_NAME,
    onMessage: {
      addListener(listener) {
        messageListeners.push(listener);
      },
    },
    onDisconnect: {
      addListener(listener) {
        disconnectListeners.push(listener);
      },
    },
    postMessage(message) {
      posted.push(message);
    },
  };
  connect(port);
  assert.equal(messageListeners.length, 1);
  assert.equal(disconnectListeners.length, 1);
  const onMessage = messageListeners[0];

  assert.doesNotThrow(() => onMessage(null));
  assert.doesNotThrow(() => onMessage({ type: PORT_MESSAGES.ask }));
  assert.doesNotThrow(() => onMessage({ type: 'unknown-type' }));
  assert.doesNotThrow(() => onMessage({ type: PORT_MESSAGES.confirm, requestId: 'missing' }));
  assert.doesNotThrow(() => onMessage({ type: PORT_MESSAGES.abort, requestId: 'missing' }));
  assert.equal(posted.length, 0);

  onMessage({
    type: PORT_MESSAGES.ask,
    requestId: 'req-1',
    tabId: 3,
    request: { prompt: 'hello' },
  });
  await flush();
  const errorEvent = posted.find(
    (message) => message.type === PORT_MESSAGES.event && message.event?.type === 'error',
  );
  assert.ok(errorEvent);
  assert.equal(errorEvent.requestId, 'req-1');
  assert.equal(errorEvent.event.error.code, 'MISSING_API_KEY');
  assert.equal(errorEvent.event.error.provider, 'gemini');

  assert.doesNotThrow(() => disconnectListeners[0]());
  assert.doesNotThrow(() => state.tabRemovedListeners[0](3));
});
