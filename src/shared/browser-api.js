/**
 * Cross-browser shims for side panel / sidebar action.
 *
 * Chromium (Chrome/Edge) → chrome.sidePanel.open(options)
 * Firefox    → browser.sidebarAction.open()  (one per window, persistent)
 *
 * Both browsers accept the `chrome` namespace (Firefox since v106),
 * so the helpers resolve the namespace lazily and never touch browser
 * APIs at module‑load time.  This keeps the module importable from
 * Node‑based tests without a real browser.
 */

export function isFirefox() {
  const win = typeof window !== 'undefined' ? window : globalThis;
  return !!(win.browser?.sidebarAction && !win.chrome?.sidePanel);
}

/**
 * Open the extension panel / sidebar.
 *
 * Chrome / Edge: `chrome.sidePanel.open(options)` – may be called with
 * tabId / windowId.
 * Firefox    : `browser.sidebarAction.open()` – opens the sidebar for the
 * whole window, persists across tabs.
 *
 * On Firefox this function must be called *before* the first `await` in a
 * user‑gesture handler, otherwise the activation is dropped.
 *
 * @param {{tabId?: number|null, windowId?: number|null}} [options]
 * @returns {Promise<unknown>}
 */
export async function openSidePanel({ tabId = null, windowId = null } = {}) {
  const api = globalThis.chrome ?? globalThis.browser ?? null;

  // ---------- Firefox path ----------
  if (isFirefox()) {
    if (api?.sidebarAction?.open) {
      // Firefox requires open() to run before the first await in the
      // user‑gesture turn, so we return the promise directly and let the
      // caller await it in the same turn.
      return api.sidebarAction.open();
    }
    // Fallback: some Firefox builds expose sidePanel even with sidebarAction.
    if (api?.sidePanel?.open) {
      if (tabId !== null && tabId !== undefined) {
        return api.sidePanel.open({ tabId });
      }
      if (windowId !== null && windowId !== undefined) {
        return api.sidePanel.open({ windowId });
      }
      return api.sidePanel.open();
    }
    return Promise.reject(new Error('Firefox sidebar API not available'));
  }

  // ---------- Chromium / Edge path ----------
  if (api?.sidePanel?.open) {
    if (tabId !== null && tabId !== undefined) {
      return api.sidePanel.open({ tabId });
    }
    if (windowId !== null && windowId !== undefined) {
      return api.sidePanel.open({ windowId });
    }
    return api.sidePanel.open();
  }
  return Promise.reject(new Error('Chromium sidePanel API not available'));
}
