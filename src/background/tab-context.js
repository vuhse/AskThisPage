/**
 * Bridge between the service worker and the active tab's content script.
 * Falls back to URL/title metadata for browser internal or protected pages.
 */

import { NAVIGATION_TIMEOUT_MS, RUNTIME_MESSAGES } from '../shared/constants.js';

export const CONTENT_FILES = Object.freeze([
  'src/content/dom-utils.js',
  'src/content/extractor.js',
  'src/content/actions.js',
  'src/content/content.js',
]);

const RESTRICTED_PROTOCOLS = new Set([
  'chrome:', 'chrome-extension:', 'chrome-search:', 'chrome-untrusted:', 'edge:', 'brave:',
  'opera:', 'vivaldi:', 'yandex:', 'about:', 'devtools:', 'view-source:', 'data:', 'javascript:',
  'blob:',
]);

function atpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function isRestrictedUrl(url) {
  if (!url || typeof url !== 'string') return true;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (RESTRICTED_PROTOCOLS.has(parsed.protocol)) return true;
  if (parsed.hostname === 'chromewebstore.google.com') return true;
  if (parsed.hostname === 'chrome.google.com' && parsed.pathname.startsWith('/webstore')) return true;
  if (parsed.hostname === 'microsoftedge.microsoft.com' && parsed.pathname.startsWith('/addons')) return true;
  return false;
}

function isMissingReceiverError(error) {
  const message = String(error?.message || error || '');
  return /Receiving end does not exist|Could not establish connection|message port closed/i.test(message);
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname || '';
  } catch {
    return '';
  }
}

export function makeFallbackContext(tab, reason = 'restricted') {
  const url = String(tab?.url || '');
  return {
    url,
    title: String(tab?.title || ''),
    hostname: hostnameOf(url),
    lang: '',
    description: '',
    selection: '',
    capturedAt: new Date().toISOString(),
    section: 'summary',
    headings: [],
    text: '',
    textLength: 0,
    textTruncated: false,
    searchInputs: [],
    interactive: [],
    restricted: true,
    restrictedReason: reason,
  };
}

export async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs && tabs[0] ? tabs[0] : null;
}

export async function getTab(tabId) {
  try {
    if (tabId === undefined || tabId === null) {
      const active = await getActiveTab();
      if (!active) throw new Error('No active tab');
      return active;
    }
    return await chrome.tabs.get(tabId);
  } catch (error) {
    throw atpError('NO_TAB', `Cannot access tab: ${String(error?.message || error)}`);
  }
}

export async function injectContentScripts(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [...CONTENT_FILES] });
  } catch (error) {
    throw atpError('PAGE_RESTRICTED', `Cannot inject the page reader into this tab: ${String(error?.message || error)}`);
  }
}

/** Send a message to the tab's content script, injecting it on demand. */
export async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    if (!isMissingReceiverError(error)) {
      throw error;
    }
    await injectContentScripts(tabId);
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (retryError) {
      if (isMissingReceiverError(retryError)) {
        throw atpError('CONTENT_UNAVAILABLE', 'The page reader is not available on this tab.');
      }
      throw retryError;
    }
  }
}

/**
 * Read the page context from a tab. Restricted pages and (optionally) any
 * other failure return a metadata-only fallback instead of throwing.
 */
export async function getPageContext(tabId, options = {}, { fallbackOnError = false } = {}) {
  const tab = await getTab(tabId);
  if (isRestrictedUrl(tab.url)) {
    return makeFallbackContext(tab, 'restricted');
  }
  try {
    const response = await sendToTab(tab.id, {
      type: RUNTIME_MESSAGES.contentGetContext,
      options,
    });
    if (response?.ok && response.context) return response.context;
    throw atpError(
      response?.error?.code || 'READ_FAILED',
      response?.error?.message || 'The page reader returned no context.',
    );
  } catch (error) {
    if (fallbackOnError) return makeFallbackContext(tab, error?.code || 'unavailable');
    if (error?.code) throw error;
    throw atpError('PAGE_ACCESS_FAILED', String(error?.message || error));
  }
}

/** Run one already-confirmed content action in the tab. */
export async function sendAction(tabId, tool, args = {}) {
  const tab = await getTab(tabId);
  if (isRestrictedUrl(tab.url)) {
    throw atpError('PAGE_RESTRICTED', 'Page actions are not available on browser internal pages.');
  }
  const response = await sendToTab(tab.id, {
    type: RUNTIME_MESSAGES.contentAction,
    tool,
    args,
  });
  if (response?.ok === true) return response;
  throw atpError(
    response?.error?.code || 'ACTION_FAILED',
    response?.error?.message || 'The page action failed.',
  );
}

export async function findOnPage(tabId, query, options = {}) {
  const tab = await getTab(tabId);
  if (isRestrictedUrl(tab.url)) {
    throw atpError('PAGE_RESTRICTED', 'Searching the page is not available on browser internal pages.');
  }
  const response = await sendToTab(tab.id, {
    type: RUNTIME_MESSAGES.contentFind,
    query,
    options,
  });
  if (response?.ok) return response;
  throw atpError(
    response?.error?.code || 'FIND_FAILED',
    response?.error?.message || 'Could not search the page.',
  );
}

/** Navigate a tab and wait for the load-complete event (or a timeout). */
export function navigateTab(tabId, url, timeoutMs = NAVIGATION_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
    };
    const finish = (completed) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ok: true, action: 'navigate', url, completed });
    };
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') finish(true);
    };

    chrome.tabs.onUpdated.addListener(listener);
    timer = setTimeout(() => finish(false), timeoutMs);
    Promise.resolve(chrome.tabs.update(tabId, { url })).catch((error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(atpError('NAVIGATION_FAILED', String(error?.message || error)));
    });
  });
}
