/**
 * Browser action popup: shows the current page and provider status, then
 * opens the side panel with a ready-to-run quick question.
 */

import {
  QUICK_MODES,
  RUNTIME_MESSAGES,
  STORAGE_KEYS,
} from '../shared/constants.js';
import {
  applyI18n,
  applyTheme,
  createI18n,
  providerStatusText,
  translate,
} from '../shared/i18n.js';
import { getQuickActions } from '../shared/quick-prompts.js';
import { getSettings } from '../shared/settings.js';

const QUICK_LABEL_KEYS = Object.freeze({
  [QUICK_MODES.where]: 'popupQuickWhere',
  [QUICK_MODES.whatToDo]: 'popupQuickWhat',
  [QUICK_MODES.translate]: 'popupQuickTranslate',
  [QUICK_MODES.summarize]: 'popupQuickSummarize',
});

const QUICK_ICONS = Object.freeze({
  compass:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><polygon points="15.9 8.1 13.9 13.9 8.1 15.9 10.1 10.1 15.9 8.1"/></svg>',
  route:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="2.6"/><path d="M8.6 19h8.9a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7h8.9"/><circle cx="18" cy="5" r="2.6"/></svg>',
  languages:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
  sparkles:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z"/></svg>',
});

const state = {
  settings: null,
  i18n: null,
  tab: null,
  windowId: null,
  context: null,
  opening: false,
};

const el = {};

function t(key, vars) {
  return state.i18n ? state.i18n.t(key, vars) : translate('ru', key, vars);
}

function cacheElements() {
  for (const id of [
    'app',
    'pageTitle',
    'pageMeta',
    'providerRow',
    'providerDot',
    'providerText',
    'askBtn',
    'quickGrid',
    'openChatBtn',
    'settingsBtn',
    'shortcutHint',
    'toastRegion',
  ]) {
    el[id] = document.getElementById(id);
  }
  el.pageIcon = document.querySelector('.page-icon');
}

function showToast(message, { error = false } = {}) {
  const toast = document.createElement('div');
  toast.className = `toast${error ? ' is-error' : ''}`;
  toast.textContent = message;
  el.toastRegion.appendChild(toast);
  setTimeout(() => toast.remove(), 2600);
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname || '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Settings, locale, provider row and quick buttons
// ---------------------------------------------------------------------------

async function applySettings(settings) {
  state.settings = settings;
  state.i18n = createI18n(settings.ui.locale, navigator.language);
  applyTheme(settings.ui.theme);
  applyI18n(document, state.i18n);
  updateProviderRow();
  renderQuickButtons();
  renderPage();
}

function updateProviderRow() {
  if (!state.settings) return;
  const info = providerStatusText(state.settings, state.settings.provider, t);
  el.providerText.textContent = info.text;
  el.providerDot.classList.toggle('is-ready', info.configured);
  el.providerDot.classList.toggle('is-warning', !info.configured);
  el.providerRow.classList.toggle('is-warning', !info.configured);
  el.providerRow.title = t('popupOpenSettings');
}

function renderQuickButtons() {
  el.quickGrid.textContent = '';
  for (const action of getQuickActions(t)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quick-btn';
    button.dataset.mode = action.mode;
    button.title = action.description;

    const icon = document.createElement('span');
    icon.className = 'quick-icon';
    icon.innerHTML = QUICK_ICONS[action.icon] || QUICK_ICONS.sparkles;

    const label = document.createElement('span');
    label.className = 'quick-btn-label';
    label.textContent = t(QUICK_LABEL_KEYS[action.mode] || 'popupOpenChat');

    button.append(icon, label);
    el.quickGrid.appendChild(button);
  }
}

// ---------------------------------------------------------------------------
// Current page card
// ---------------------------------------------------------------------------

function renderPage() {
  if (!state.tab) {
    el.pageTitle.textContent = t('popupNoPage');
    el.pageMeta.textContent = '';
    el.pageIcon.classList.remove('is-restricted');
    return;
  }

  const context = state.context;
  const url = context?.url || state.tab.url || '';
  const title = context?.title || state.tab.title || hostnameOf(url) || url;
  const host = context?.hostname || hostnameOf(url);
  const restricted = Boolean(context?.restricted);

  el.pageTitle.textContent = title || t('popupNoPage');
  el.pageTitle.title = title || '';
  el.pageIcon.classList.toggle('is-restricted', restricted);

  if (restricted) {
    el.pageMeta.textContent = t('popupRestricted');
  } else if (context) {
    const chars = t('popupContextChars', { count: context.textLength || 0 });
    el.pageMeta.textContent = host ? `${host} · ${chars}` : chars;
  } else {
    el.pageMeta.textContent = host;
  }
}

async function loadPage() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    state.tab = tabs && tabs[0] ? tabs[0] : null;
    if (state.tab?.windowId != null) state.windowId = state.tab.windowId;
    renderPage();
    if (!state.tab) return;
    const response = await chrome.runtime.sendMessage({
      type: RUNTIME_MESSAGES.pageGetContext,
      tabId: state.tab.id ?? null,
      section: 'summary',
    });
    if (response?.ok && response.context) {
      state.context = response.context;
      renderPage();
    }
  } catch {
    // Keep the tab metadata from chrome.tabs as a graceful fallback.
  }
}

async function loadShortcut() {
  try {
    const commands = await chrome.commands.getAll();
    const command = (commands || []).find((item) => item.name === 'open-panel');
    const shortcut = String(command?.shortcut || '').trim();
    if (!shortcut) return;
    el.shortcutHint.textContent = t('popupShortcutHint', { shortcut });
    el.shortcutHint.hidden = false;
  } catch {
    // Shortcut hints are optional.
  }
}

// ---------------------------------------------------------------------------
// Opening the side panel with an intent
// ---------------------------------------------------------------------------

function openOptionsPage() {
  try {
    const result = chrome.runtime.openOptionsPage();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    void chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
  }
  window.close();
}

async function openPanelIntent(intent) {
  if (state.opening) return;
  state.opening = true;

  const stored = {
    ...intent,
    id: `intent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
  };

  // Persist the intent and call sidePanel.open() in the same user-gesture
  // turn so Chromium keeps the popup's activation for opening the panel.
  const persist = Promise.resolve(
    chrome.storage.session.set({ [STORAGE_KEYS.pendingIntent]: stored }),
  ).catch(() => {});

  let openError = null;
  try {
    if (state.windowId != null) {
      await Promise.resolve(chrome.sidePanel.open({ windowId: state.windowId }));
    } else if (state.tab?.id != null) {
      await Promise.resolve(chrome.sidePanel.open({ tabId: state.tab.id }));
    } else {
      const current = await chrome.windows.getCurrent();
      await Promise.resolve(chrome.sidePanel.open({ windowId: current.id }));
    }
  } catch (error) {
    openError = error;
  }

  await persist;
  try {
    await chrome.runtime.sendMessage({ type: RUNTIME_MESSAGES.panelIntent, intent: stored });
  } catch {
    // When the panel is closed, it will consume the stored intent on load.
  }

  state.opening = false;
  if (openError) {
    showToast(t('popupError'), { error: true });
    return;
  }
  window.close();
}

function bindEvents() {
  el.askBtn.addEventListener('click', () => {
    void openPanelIntent({ mode: QUICK_MODES.ask, focus: true });
  });

  el.openChatBtn.addEventListener('click', () => {
    void openPanelIntent({ mode: QUICK_MODES.ask, focus: true });
  });

  el.providerRow.addEventListener('click', openOptionsPage);
  el.settingsBtn.addEventListener('click', openOptionsPage);

  el.quickGrid.addEventListener('click', (event) => {
    const button = event.target.closest('.quick-btn');
    if (!button) return;
    const mode = button.dataset.mode;
    if (mode) void openPanelIntent({ mode });
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.close();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEYS.settings]) return;
    void getSettings().then(applySettings);
  });
}

async function boot() {
  cacheElements();
  bindEvents();
  try {
    const current = await chrome.windows.getCurrent();
    if (current?.id != null) state.windowId = current.id;
  } catch {
    // Fall back to the active tab's window.
  }
  await applySettings(await getSettings());
  await loadPage();
  await loadShortcut();
}

void boot();
