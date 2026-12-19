/**
 * Content-script message router. Receives requests from the service worker,
 * calls the extractor/action modules and returns plain JSON-serializable data.
 */
(function initContentRouter(global) {
  'use strict';

  if (global.__ATP_CONTENT_READY__) return;
  global.__ATP_CONTENT_READY__ = true;

  const ATP = (global.__AskThisPage ||= {});
  const PREFIX = 'atp:content:';
  const APP_VERSION = '0.1.0';

  async function handleMessage(message) {
    const canRead = Boolean(ATP.extractor);
    const canAct = Boolean(ATP.actions);

    switch (message.type) {
      case `${PREFIX}ping`:
        return { ok: true, ready: true, version: APP_VERSION, url: location.href, canRead, canAct };
      case `${PREFIX}getContext`:
        if (!canRead) throw Object.assign(new Error('Page reader is not loaded.'), { code: 'READER_UNAVAILABLE' });
        return { ok: true, context: ATP.extractor.collectPageContext(message.options || {}) };
      case `${PREFIX}find`:
        if (!canRead) throw Object.assign(new Error('Page reader is not loaded.'), { code: 'READER_UNAVAILABLE' });
        return ATP.extractor.findOnPage(message.query, message.options || {});
      case `${PREFIX}findStep`:
        if (!canRead) throw Object.assign(new Error('Page reader is not loaded.'), { code: 'READER_UNAVAILABLE' });
        return ATP.extractor.stepFindOnPage(message.direction);
      case `${PREFIX}findClear`:
        if (canRead) ATP.extractor.clearHighlights();
        return { ok: true };
      case `${PREFIX}action`:
        if (!canAct) throw Object.assign(new Error('Page actions are not loaded.'), { code: 'ACTIONS_UNAVAILABLE' });
        return ATP.actions.run(message.tool, message.args || {});
      default:
        return { ok: false, error: { code: 'UNKNOWN_MESSAGE', message: `Unknown content message: ${String(message.type)}` } };
    }
  }

  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string' || !message.type.startsWith(PREFIX)) {
      return false;
    }
    Promise.resolve()
      .then(() => handleMessage(message))
      .then((result) => sendResponse(result))
      .catch((error) => {
        sendResponse({
          ok: false,
          error: {
            code: error?.code || 'CONTENT_ERROR',
            message: String(error?.message || error || 'Content script error'),
          },
        });
      });
    return true;
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
