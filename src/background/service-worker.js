/**
 * MV3 service worker: panel chat port, page-context requests, provider test,
 * omnibox, keyboard commands, context menus and pending panel intents.
 */

import {
  EVENT_TYPES,
  PORT_MESSAGES,
  PORT_NAME,
  QUICK_MODES,
  RUNTIME_MESSAGES,
  STORAGE_KEYS,
} from '../shared/constants.js';
import { getProviderConfig } from '../shared/providers.js';
import { getSettings, normalizeSettings } from '../shared/settings.js';
import { runAsk } from './agent.js';
import { testProviderConnection } from './providers/index.js';
import { getPageContext } from './tab-context.js';

/** @type {Map<string, {port: chrome.runtime.Port, controller: AbortController, pending: Map<string, Function>, tabId: number|null, requestId: string}>} */
const activeRequests = new Map();

function serializeError(error) {
  if (error && typeof error.toJSON === 'function') return error.toJSON();
  return {
    name: error?.name || 'Error',
    code: error?.code || 'UNKNOWN',
    message: String(error?.message || error || 'Unknown error'),
    status: Number(error?.status) || 0,
    provider: error?.provider || '',
    details: error?.details || '',
    retryable: Boolean(error?.retryable),
  };
}

function postEvent(port, requestId, event) {
  try {
    port.postMessage({ type: PORT_MESSAGES.event, requestId, event });
  } catch {
    // The port was closed between checks; onDisconnect already aborts the request.
  }
}

function abortState(state) {
  try {
    state.controller.abort();
  } catch {
    // Ignore abort errors.
  }
  for (const resolve of state.pending.values()) {
    try {
      resolve(false);
    } catch {
      // Ignore resolver errors.
    }
  }
  state.pending.clear();
}

function abortRequest(requestId) {
  const state = activeRequests.get(requestId);
  if (state) abortState(state);
}

function abortRequestsForTab(tabId) {
  for (const state of activeRequests.values()) {
    if (state.tabId === tabId) abortState(state);
  }
}

async function handleAskMessage(port, message, ownedRequestIds) {
  const requestId = String(message.requestId || '');
  if (!requestId) return;

  if (activeRequests.has(requestId)) {
    abortRequest(requestId);
  }

  const controller = new AbortController();
  const pending = new Map();
  const state = {
    port,
    controller,
    pending,
    tabId: message.tabId ?? null,
    requestId,
  };
  activeRequests.set(requestId, state);
  ownedRequestIds.add(requestId);

  const emit = (event) => postEvent(port, requestId, event);
  const requestConfirmation = (confirmation) =>
    new Promise((resolve) => {
      if (controller.signal.aborted) {
        resolve(false);
        return;
      }
      pending.set(confirmation.id, resolve);
    });

  try {
    const settings = await getSettings();
    const request = message.request ?? {
      prompt: message.prompt,
      mode: message.mode,
      history: message.history,
      selectionOverride: message.selectionOverride,
    };
    await runAsk({
      requestId,
      request,
      tabId: message.tabId ?? null,
      settings,
      emit,
      requestConfirmation,
      signal: controller.signal,
    });
  } catch (error) {
    emit({ type: EVENT_TYPES.error, error: serializeError(error) });
  } finally {
    for (const resolve of pending.values()) resolve(false);
    pending.clear();
    if (activeRequests.get(requestId) === state) activeRequests.delete(requestId);
    ownedRequestIds.delete(requestId);
  }
}

function handlePortConfirm(message) {
  const state = activeRequests.get(String(message.requestId || ''));
  if (!state) return;
  const confirmationId = String(message.confirmationId || '');
  const resolve = state.pending.get(confirmationId);
  if (resolve) {
    state.pending.delete(confirmationId);
    resolve(Boolean(message.approved));
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  const ownedRequestIds = new Set();

  port.onMessage.addListener((message) => {
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case PORT_MESSAGES.ask:
        void handleAskMessage(port, message, ownedRequestIds);
        break;
      case PORT_MESSAGES.confirm:
        handlePortConfirm(message);
        break;
      case PORT_MESSAGES.abort:
        abortRequest(String(message.requestId || ''));
        break;
      default:
        break;
    }
  });

  port.onDisconnect.addListener(() => {
    for (const requestId of ownedRequestIds) abortRequest(requestId);
    ownedRequestIds.clear();
  });
});

async function handlePageContextMessage(message) {
  const settings = await getSettings();
  const context = await getPageContext(
    message.tabId ?? null,
    { section: message.section || 'summary', maxChars: settings.behavior.maxContextChars },
    { fallbackOnError: true },
  );
  return { ok: true, context };
}

async function handleProviderTestMessage(message) {
  const settings = normalizeSettings(message.settings);
  const config = getProviderConfig(settings);
  const result = await testProviderConnection({ config });
  return { ok: true, result };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  if (message.type === RUNTIME_MESSAGES.pageGetContext) {
    handlePageContextMessage(message)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: serializeError(error) }));
    return true;
  }
  if (message.type === RUNTIME_MESSAGES.providerTest) {
    handleProviderTestMessage(message)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: serializeError(error) }));
    return true;
  }
  return false;
});

// --- Pending intents: commands, context menus and omnibox open the panel ----

async function openPanelWithIntent(intent, { tabId = null, windowId = null } = {}) {
  const stored = {
    ...intent,
    id: `intent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
  };

  // Start persisting and opening in the same user-gesture turn so Chrome keeps
  // the sidePanel.open() activation while the intent is safely stored.
  const persist = Promise.resolve(
    chrome.storage.session.set({ [STORAGE_KEYS.pendingIntent]: stored }),
  ).catch(() => {});
  let openPromise = Promise.resolve();
  try {
    if (tabId !== null && tabId !== undefined) openPromise = Promise.resolve(chrome.sidePanel.open({ tabId }));
    else if (windowId !== null && windowId !== undefined) openPromise = Promise.resolve(chrome.sidePanel.open({ windowId }));
  } catch {
    // Opening may fail if the panel is already open; the broadcast still updates it.
  }
  openPromise.catch(() => {});

  await persist;
  try {
    await chrome.runtime.sendMessage({ type: RUNTIME_MESSAGES.panelIntent, intent: stored });
  } catch {
    // No open panel is listening; it will consume the stored intent on load.
  }
}

const CONTEXT_MENUS = Object.freeze({
  askSelection: 'atp-ask-selection',
  translateSelection: 'atp-translate-selection',
  askPage: 'atp-ask-page',
});

function i18nMessage(key, fallback) {
  try {
    return chrome.i18n.getMessage(key) || fallback;
  } catch {
    return fallback;
  }
}

function createContextMenus() {
  chrome.contextMenus.removeAll(() => {
    const create = (options) => {
      chrome.contextMenus.create(options, () => {
        // Reading lastError prevents "Unchecked runtime.lastError" noise.
        void chrome.runtime.lastError;
      });
    };
    create({
      id: CONTEXT_MENUS.askSelection,
      title: i18nMessage('contextMenuAskSelection', 'Ask AI about selected text'),
      contexts: ['selection'],
    });
    create({
      id: CONTEXT_MENUS.translateSelection,
      title: i18nMessage('contextMenuTranslateSelection', 'Translate selected text'),
      contexts: ['selection'],
    });
    create({
      id: CONTEXT_MENUS.askPage,
      title: i18nMessage('contextMenuAskPage', 'Ask AI about this page'),
      contexts: ['page'],
    });
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  createContextMenus();
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage?.().catch?.(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  createContextMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void (async () => {
    let tabId = tab?.id ?? info.tab?.id ?? null;
    if (tabId === null) {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      tabId = tabs[0]?.id ?? null;
    }
    let intent = null;
    if (info.menuItemId === CONTEXT_MENUS.askSelection) {
      intent = { mode: 'explainSelection', selection: info.selectionText || '', focus: false };
    } else if (info.menuItemId === CONTEXT_MENUS.translateSelection) {
      intent = { mode: QUICK_MODES.translateSelection, selection: info.selectionText || '', focus: false };
    } else if (info.menuItemId === CONTEXT_MENUS.askPage) {
      intent = { mode: QUICK_MODES.ask, focus: true };
    }
    if (intent) await openPanelWithIntent(intent, { tabId });
  })();
});

chrome.commands.onCommand.addListener((command) => {
  void (async () => {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tabId = tabs[0]?.id ?? null;
    if (command === 'open-panel') {
      await openPanelWithIntent({ mode: QUICK_MODES.ask, focus: true }, { tabId });
    } else if (command === 'translate-selection') {
      await openPanelWithIntent({ mode: QUICK_MODES.translateSelection, focus: false }, { tabId });
    }
  })();
});

function escapeOmniboxXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

chrome.omnibox.setDefaultSuggestion({
  description: escapeOmniboxXml(i18nMessage('omniboxDefault', 'Ask AskThisPage about the current page…')),
});

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  const query = String(text || '').trim();
  if (!query) return;
  const template = i18nMessage('omniboxSuggestion', 'Ask AskThisPage: %s');
  const description = escapeOmniboxXml(template).replace('%s', `<match>${escapeOmniboxXml(query)}</match>`);
  suggest([{ content: text, description }]);
});

chrome.omnibox.onInputEntered.addListener((text) => {
  const prompt = String(text || '').trim();
  if (!prompt) return;
  void (async () => {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tabId = tabs[0]?.id ?? null;
    await openPanelWithIntent({ mode: QUICK_MODES.ask, prompt, focus: false }, { tabId });
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  abortRequestsForTab(tabId);
});
