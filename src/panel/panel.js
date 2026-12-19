/**
 * AskThisPage side panel.
 *
 * Owns the conversation UI, page context card, in-page find bar, confirmation
 * dialog and the long-lived port to the service worker.
 */

import {
  EVENT_TYPES,
  INTENT_TTL_MS,
  LIMITS,
  PORT_MESSAGES,
  PORT_NAME,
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
import { renderMarkdown } from '../shared/markdown.js';
import { PROVIDERS } from '../shared/providers.js';
import { getQuickActions, getQuickPrompt } from '../shared/quick-prompts.js';
import { getSettings } from '../shared/settings.js';

const CONTENT_FILES = Object.freeze([
  'src/content/dom-utils.js',
  'src/content/extractor.js',
  'src/content/actions.js',
  'src/content/content.js',
]);

const RECEIVER_GONE_RE = /Receiving end does not exist|Could not establish connection|message port closed/i;

const TOOL_LABEL_KEYS = Object.freeze({
  get_page_context: 'toolGetPageContext',
  find_on_page: 'toolFindOnPage',
  scroll_page: 'toolScrollPage',
  click_element: 'toolClickElement',
  type_text: 'toolTypeText',
  select_option: 'toolSelectOption',
  press_key: 'toolPressKey',
  navigate: 'toolNavigate',
});

const CONFIG_ERROR_CODES = new Set([
  'MISSING_API_KEY',
  'MISSING_MODEL',
  'MISSING_BASE_URL',
  'INVALID_BASE_URL',
  'UNKNOWN_PROVIDER',
  'AUTH',
]);

const ERROR_MESSAGE_KEYS = Object.freeze({
  MISSING_MODEL: 'errMissingModel',
  MISSING_BASE_URL: 'errMissingBaseUrl',
  INVALID_BASE_URL: 'errInvalidBaseUrl',
  AUTH: 'errAuth',
  RATE_LIMIT: 'errRateLimit',
  QUOTA: 'errQuota',
  MODEL_NOT_FOUND: 'errModelNotFound',
  CONTEXT_LENGTH: 'errContextLength',
  BLOCKED: 'errBlocked',
  TIMEOUT: 'errTimeout',
  NETWORK: 'errNetwork',
  SERVER: 'errServer',
  BAD_REQUEST: 'errBadRequest',
  EMPTY_RESPONSE: 'errNoResponse',
  PAGE_RESTRICTED: 'errPageRestricted',
  PAGE_ACCESS_FAILED: 'errPageRestricted',
  CONTENT_UNAVAILABLE: 'errPageRestricted',
  NOT_FOUND: 'errNotFound',
  SENSITIVE_FIELD: 'errSensitiveField',
  DISABLED: 'errDisabled',
  CONNECTION_LOST: 'errConnectionLost',
  CONNECTION_FAILED: 'errConnectionLost',
});

const QUICK_ICONS = Object.freeze({
  compass:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><polygon points="15.9 8.1 13.9 13.9 8.1 15.9 10.1 10.1 15.9 8.1"/></svg>',
  route:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="2.6"/><path d="M8.6 19h8.9a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7h8.9"/><circle cx="18" cy="5" r="2.6"/></svg>',
  languages:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
  sparkles:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z"/></svg>',
});

const ASSISTANT_AVATAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/></svg>';

const COPY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

const el = {};

const state = {
  settings: null,
  i18n: null,
  port: null,
  tab: null,
  pageContext: null,
  refLabels: new Map(),
  messages: [],
  history: [],
  active: null,
  busy: false,
  find: null,
  lastUrl: null,
  handledIntentIds: new Set(),
  intentQueue: Promise.resolve(),
  pageSeq: 0,
  findSeq: 0,
};

function t(key, vars) {
  return state.i18n ? state.i18n.t(key, vars) : translate('ru', key, vars);
}

function clip(value, maxLength = 140) {
  const text = String(value ?? '');
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

function cacheElements() {
  const ids = [
    'app',
    'providerBadge',
    'providerDot',
    'providerBadgeText',
    'newChatBtn',
    'settingsBtn',
    'pageDot',
    'pageTitle',
    'pageMeta',
    'refreshPageBtn',
    'restrictedHint',
    'selectionChip',
    'selectionText',
    'findInput',
    'findCount',
    'findPrevBtn',
    'findNextBtn',
    'messages',
    'welcome',
    'quickActions',
    'messageList',
    'composer',
    'promptInput',
    'sendBtn',
    'stopBtn',
    'composerHint',
    'confirmOverlay',
    'confirmSummary',
    'confirmDetails',
    'confirmReasonRow',
    'confirmReason',
    'confirmDenyBtn',
    'confirmApproveBtn',
    'toastRegion',
  ];
  for (const id of ids) el[id] = document.getElementById(id);
}

// ---------------------------------------------------------------------------
// Settings and localization
// ---------------------------------------------------------------------------

async function applySettings(settings) {
  state.settings = settings;
  state.i18n = createI18n(settings.ui.locale, navigator.language);
  applyTheme(settings.ui.theme);
  applyI18n(document, state.i18n);
  renderQuickActions();
  updateProviderBadge();
  updateComposerHint();
  if (state.pageContext) renderPageContext(state.pageContext);
  renderFindCount();
}

function updateProviderBadge() {
  if (!state.settings || !el.providerBadgeText) return;
  const info = providerStatusText(state.settings, state.settings.provider, t);
  el.providerBadgeText.textContent = info.text;
  el.providerBadge.title = info.configured ? info.text : t('popupNeedsSetup');
  el.providerDot.classList.toggle('is-ready', info.configured);
  el.providerDot.classList.toggle('is-warning', !info.configured);
}

function updateComposerHint() {
  if (!el.composerHint) return;
  el.composerHint.textContent = t(state.busy ? 'composerHintBusy' : 'composerHint');
}

function renderQuickActions() {
  if (!el.quickActions) return;
  el.quickActions.textContent = '';
  for (const action of getQuickActions(t)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quick-card';
    button.dataset.mode = action.mode;

    const icon = document.createElement('span');
    icon.className = 'quick-icon';
    icon.innerHTML = QUICK_ICONS[action.icon] || QUICK_ICONS.sparkles;

    const title = document.createElement('span');
    title.className = 'quick-title';
    title.textContent = action.title;

    const description = document.createElement('span');
    description.className = 'quick-desc';
    description.textContent = action.description;

    button.append(icon, title, description);
    el.quickActions.appendChild(button);
  }
}

// ---------------------------------------------------------------------------
// Toast / clipboard helpers
// ---------------------------------------------------------------------------

function showToast(message, { error = false } = {}) {
  if (!el.toastRegion) return;
  const toast = document.createElement('div');
  toast.className = `toast${error ? ' is-error' : ''}`;
  toast.textContent = message;
  el.toastRegion.appendChild(toast);
  setTimeout(() => toast.remove(), 2400);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

// ---------------------------------------------------------------------------
// Page context card
// ---------------------------------------------------------------------------

function hostnameOf(url) {
  try {
    return new URL(url).hostname || '';
  } catch {
    return '';
  }
}

function rebuildRefLabels(context) {
  const map = new Map();
  const add = (item) => {
    if (!item || !item.ref) return;
    const label = clip(item.name || item.placeholder || item.label || item.text || item.tag || '', 60);
    map.set(item.ref, label ? `${label} (${item.ref})` : item.ref);
  };
  for (const item of context?.interactive || []) add(item);
  for (const item of context?.searchInputs || []) add(item);
  for (const form of context?.forms || []) {
    for (const field of form?.fields || []) add(field);
  }
  for (const link of context?.links || []) add(link);
  state.refLabels = map;
}

function describeTarget(ref) {
  if (!ref) return '';
  return state.refLabels.get(ref) || ref;
}

function renderPageContext(context) {
  if (!context) {
    el.pageTitle.textContent = t('popupNoPage');
    el.pageMeta.textContent = '';
    el.pageDot.classList.remove('is-ready', 'is-warning');
    el.restrictedHint.hidden = true;
    el.selectionChip.hidden = true;
    el.findInput.disabled = true;
    return;
  }

  const restricted = Boolean(context.restricted);
  const host = context.hostname || hostnameOf(context.url);
  el.pageTitle.textContent = context.title || host || context.url || t('pageUnavailableMeta');
  el.pageTitle.title = context.title || context.url || '';
  el.pageMeta.textContent = restricted
    ? t('pageMetaTextOnly', { host: host || '—' })
    : t('pageMetaSummary', { host: host || '—', chars: context.textLength || 0 });
  el.pageDot.classList.toggle('is-ready', !restricted);
  el.pageDot.classList.toggle('is-warning', restricted);
  el.restrictedHint.hidden = !restricted;
  el.findInput.disabled = restricted;

  const selection = String(context.selection || '').replace(/\s+/g, ' ').trim();
  if (selection && !restricted) {
    el.selectionChip.hidden = false;
    el.selectionText.textContent = t('selectionChip', { text: clip(selection, 90) });
    el.selectionText.title = selection;
  } else {
    el.selectionChip.hidden = true;
    el.selectionText.textContent = '';
    el.selectionText.removeAttribute('title');
  }

  if (restricted) resetFindInput({ clearPage: false });
}

async function refreshPageContext({ silent = false } = {}) {
  const seq = ++state.pageSeq;
  if (!silent) el.refreshPageBtn.classList.add('is-spinning');
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs && tabs[0] ? tabs[0] : null;
    state.tab = tab;
    if (seq !== state.pageSeq) return;

    if (!tab) {
      state.pageContext = null;
      state.lastUrl = null;
      renderPageContext(null);
      return;
    }

    let context = null;
    try {
      const response = await chrome.runtime.sendMessage({
        type: RUNTIME_MESSAGES.pageGetContext,
        tabId: tab.id ?? null,
        section: 'summary',
      });
      if (response?.ok && response.context) {
        context = response.context;
      } else if (response?.error) {
        throw Object.assign(new Error(response.error.message || 'Page context failed'), response.error);
      }
    } catch {
      context = {
        url: tab.url || '',
        title: tab.title || '',
        hostname: hostnameOf(tab.url),
        selection: '',
        text: '',
        textLength: 0,
        textTruncated: false,
        restricted: false,
        section: 'summary',
        headings: [],
        searchInputs: [],
        interactive: [],
      };
    }

    if (seq !== state.pageSeq) return;
    if (state.lastUrl !== context.url) resetFindInput({ clearPage: false });
    state.lastUrl = context.url;
    state.pageContext = context;
    rebuildRefLabels(context);
    renderPageContext(context);
  } finally {
    if (seq === state.pageSeq) el.refreshPageBtn.classList.remove('is-spinning');
  }
}

let pageRefreshTimer = null;
function schedulePageRefresh(delay = 350) {
  clearTimeout(pageRefreshTimer);
  pageRefreshTimer = setTimeout(() => {
    void refreshPageContext({ silent: true });
  }, delay);
}

// ---------------------------------------------------------------------------
// Side panel port and request lifecycle
// ---------------------------------------------------------------------------

function ensurePort() {
  if (state.port) return state.port;
  try {
    const port = chrome.runtime.connect({ name: PORT_NAME });
    state.port = port;
    port.onMessage.addListener((message) => {
      if (!message || message.type !== PORT_MESSAGES.event) return;
      handlePortEvent(String(message.requestId || ''), message.event || {});
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (state.port !== port) return;
      state.port = null;
      const active = state.active;
      if (active) finishWithError(active, { code: 'CONNECTION_LOST' });
    });
    return port;
  } catch {
    state.port = null;
    return null;
  }
}

function postPort(message) {
  const port = state.port || ensurePort();
  if (!port) return false;
  try {
    port.postMessage(message);
    return true;
  } catch {
    state.port = null;
    return false;
  }
}

function handlePortEvent(requestId, event) {
  const active = state.active;
  if (!active || active.requestId !== requestId) return;
  switch (event.type) {
    case EVENT_TYPES.status:
      handleStatusEvent(active, event);
      break;
    case EVENT_TYPES.toolStart:
      handleToolStart(active, event);
      break;
    case EVENT_TYPES.toolResult:
      handleToolResult(active, event);
      break;
    case EVENT_TYPES.confirmationRequest:
      handleConfirmationRequest(active, event);
      break;
    case EVENT_TYPES.done:
      finishDone(active, event);
      break;
    case EVENT_TYPES.error:
      finishWithError(active, event.error || {});
      break;
    default:
      break;
  }
}

function setBusy(busy) {
  state.busy = busy;
  el.app.classList.toggle('is-busy', busy);
  el.sendBtn.hidden = busy;
  el.stopBtn.hidden = !busy;
  el.stopBtn.disabled = false;
  el.sendBtn.disabled = busy || !el.promptInput.value.trim();
  updateComposerHint();
}

function hideWelcome() {
  el.welcome.hidden = true;
}

function showWelcome() {
  el.welcome.hidden = false;
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    el.messages.scrollTop = el.messages.scrollHeight;
  });
}

function providerName(providerId) {
  const id = providerId || state.settings?.provider || 'gemini';
  const meta = PROVIDERS[id] || PROVIDERS.gemini;
  return t(meta.i18nKey || 'providerCustom');
}

function localizedError(error) {
  const code = String(error?.code || '');
  if (code === 'MISSING_API_KEY') return t('errMissingApiKey', { provider: providerName(error?.provider) });
  if (code === 'MISSING_MODEL') return t('errMissingModel', { provider: providerName(error?.provider) });
  const key = ERROR_MESSAGE_KEYS[code];
  return key ? t(key) : t('errUnknown');
}

function sendPrompt(rawPrompt, { mode = QUICK_MODES.ask, selectionOverride = '' } = {}) {
  const text = String(rawPrompt ?? '').trim();
  if (!text || state.active) return;
  ensurePort();

  const prompt = clip(text, LIMITS.promptMaxChars);
  const history = state.history.slice(-30).map((item) => ({ role: item.role, content: item.content }));

  hideWelcome();
  appendUserMessage(prompt);
  const assistant = createAssistantMessage();
  const requestId = `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const active = {
    requestId,
    assistant,
    prompt,
    mode,
    selectionOverride: String(selectionOverride || '').slice(0, 4000),
    stopRequested: false,
    confirmation: null,
  };
  state.active = active;
  setBusy(true);
  scrollToBottom();

  if (!postPort({
    type: PORT_MESSAGES.ask,
    requestId,
    tabId: state.tab?.id ?? null,
    prompt,
    mode,
    history,
    selectionOverride: active.selectionOverride,
  })) {
    finishWithError(active, { code: 'CONNECTION_LOST' });
  }
}

function abortActive() {
  const active = state.active;
  if (!active) return;
  active.stopRequested = true;
  postPort({ type: PORT_MESSAGES.abort, requestId: active.requestId });
}

function startNewChat({ notify = true } = {}) {
  if (state.active) {
    abortActive();
    state.active = null;
    closeConfirmation();
  }
  el.messageList.textContent = '';
  state.messages = [];
  state.history = [];
  showWelcome();
  setBusy(false);
  resetFindInput({ clearPage: true });
  if (notify) showToast(t('newChatToast'));
}

// ---------------------------------------------------------------------------
// Message rendering
// ---------------------------------------------------------------------------

function appendUserMessage(text) {
  const wrap = document.createElement('div');
  wrap.className = 'message message-user';
  const bubble = document.createElement('div');
  bubble.className = 'user-bubble';
  bubble.textContent = text;
  wrap.appendChild(bubble);
  el.messageList.appendChild(wrap);
  state.messages.push({ role: 'user', text });
  scrollToBottom();
}

function createAssistantMessage() {
  const wrap = document.createElement('div');
  wrap.className = 'message message-assistant';

  const avatar = document.createElement('div');
  avatar.className = 'assistant-avatar';
  avatar.innerHTML = ASSISTANT_AVATAR_ICON;

  const content = document.createElement('div');
  content.className = 'message-content';

  const timeline = document.createElement('details');
  timeline.className = 'tool-timeline';
  timeline.hidden = true;
  const timelineSummary = document.createElement('summary');
  const timelineLabel = document.createElement('span');
  timelineSummary.appendChild(timelineLabel);
  const timelineList = document.createElement('ul');
  timelineList.className = 'tool-timeline-list';
  timeline.append(timelineSummary, timelineList);

  const status = document.createElement('div');
  status.className = 'message-status';
  const spinner = document.createElement('span');
  spinner.className = 'spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const statusText = document.createElement('span');
  statusText.textContent = t('statusLoadingPage');
  status.append(spinner, statusText);

  const body = document.createElement('div');
  body.className = 'message-body markdown';
  body.hidden = true;

  const footer = document.createElement('div');
  footer.className = 'message-footer';
  footer.hidden = true;
  const meta = document.createElement('span');
  meta.className = 'message-meta';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'copy-btn';
  copyBtn.innerHTML = COPY_ICON;
  const copyLabel = document.createElement('span');
  copyLabel.textContent = t('copyAnswer');
  copyBtn.appendChild(copyLabel);
  footer.append(meta, copyBtn);

  content.append(timeline, status, body, footer);
  wrap.append(avatar, content);
  el.messageList.appendChild(wrap);

  const assistant = {
    root: wrap,
    content,
    timeline,
    timelineLabel,
    timelineList,
    status,
    spinner,
    statusText,
    body,
    footer,
    meta,
    copyBtn,
    copyLabel,
    toolSteps: new Map(),
    toolCount: 0,
    copyText: '',
  };

  copyBtn.addEventListener('click', async () => {
    if (!assistant.copyText) return;
    const ok = await copyText(assistant.copyText);
    if (!ok) {
      showToast(t('copyFailed'), { error: true });
      return;
    }
    assistant.copyBtn.classList.add('is-copied');
    assistant.copyLabel.textContent = t('answerCopied');
    setTimeout(() => {
      if (!assistant.copyBtn.isConnected) return;
      assistant.copyBtn.classList.remove('is-copied');
      assistant.copyLabel.textContent = t('copyAnswer');
    }, 1600);
  });

  return assistant;
}

function setAssistantStatus(assistant, text, { spinner = true } = {}) {
  assistant.status.hidden = !text;
  assistant.spinner.hidden = !spinner;
  assistant.statusText.textContent = text || '';
}

function toolLabelKey(name) {
  return TOOL_LABEL_KEYS[name] || 'toolGeneric';
}

function toolDetailText(name, args = {}) {
  switch (name) {
    case 'get_page_context':
      return t('toolDetailGetContext', { section: args.section || 'summary' });
    case 'find_on_page':
      return t('toolDetailFind', { query: clip(args.query || '', 80) });
    case 'scroll_page':
      return t('toolDetailScroll', { direction: args.direction || 'down' });
    case 'click_element':
      return t('toolDetailClick', { target: describeTarget(args.ref) });
    case 'type_text':
      return t('toolDetailType', { text: clip(args.text || '', 60), target: describeTarget(args.ref) });
    case 'select_option':
      return t('toolDetailSelect', { option: clip(args.option || '', 60), target: describeTarget(args.ref) });
    case 'press_key':
      return t('toolDetailPress', { key: args.key || '' });
    case 'navigate':
      return t('toolDetailNavigate', { url: clip(args.url || '', 90) });
    default:
      return '';
  }
}

function ensureToolStep(assistant, toolCall) {
  const id = String(toolCall?.id || '');
  let step = assistant.toolSteps.get(id);
  if (step) return step;

  const item = document.createElement('li');
  item.className = 'tool-step is-running';
  const icon = document.createElement('span');
  icon.className = 'tool-state-icon';
  icon.setAttribute('aria-hidden', 'true');
  const main = document.createElement('div');
  main.className = 'tool-step-main';
  const name = document.createElement('div');
  name.className = 'tool-step-name';
  name.textContent = t(toolLabelKey(toolCall?.name));
  const detail = document.createElement('div');
  detail.className = 'tool-step-detail';
  detail.textContent = toolDetailText(toolCall?.name, toolCall?.arguments || {});
  main.append(name, detail);
  const status = document.createElement('span');
  status.className = 'tool-step-status';
  status.textContent = t('toolRunning');
  item.append(icon, main, status);
  assistant.timelineList.appendChild(item);

  step = { item, icon, name, detail, status };
  assistant.toolSteps.set(id, step);
  assistant.toolCount += 1;
  assistant.timeline.hidden = false;
  assistant.timelineLabel.textContent = `${t('toolTimelineTitle')} · ${assistant.toolCount}`;
  return step;
}

function handleStatusEvent(active, event) {
  const assistant = active.assistant;
  const phase = event.phase || 'thinking';
  let text = t('statusThinking');
  if (phase === 'loading_page') {
    text = t('statusLoadingPage');
  } else if (phase === 'continuing' || (Number(event.step) || 0) > 1) {
    text = t('statusContinuing');
  }
  const maxSteps = Number(event.maxSteps) || 0;
  const step = Number(event.step) || 0;
  if (phase !== 'loading_page' && maxSteps > 1 && step > 0) {
    text = `${text} · ${t('statusStep', { step, maxSteps })}`;
  }
  setAssistantStatus(assistant, text, { spinner: true });
}

function handleToolStart(active, event) {
  const toolCall = event.toolCall || {};
  const assistant = active.assistant;
  const step = ensureToolStep(assistant, toolCall);
  step.item.classList.remove('is-done', 'is-failed', 'is-denied');
  step.item.classList.add('is-running');
  step.status.textContent = t('toolRunning');
  step.icon.textContent = '';
  scrollToBottom();
}

function handleToolResult(active, event) {
  const toolCall = event.toolCall || {};
  const assistant = active.assistant;
  const step = ensureToolStep(assistant, toolCall);
  const denied = Boolean(event.result?.denied) || event.result?.error?.code === 'USER_DENIED';
  step.item.classList.remove('is-running', 'is-done', 'is-failed', 'is-denied');
  if (event.ok) {
    step.item.classList.add('is-done');
    step.status.textContent = t('toolDone');
    step.icon.textContent = '✓';
  } else if (denied) {
    step.item.classList.add('is-denied');
    step.status.textContent = t('toolDenied');
    step.icon.textContent = '–';
  } else {
    step.item.classList.add('is-failed');
    step.status.textContent = t('toolFailed');
    step.icon.textContent = '!';
  }
  scrollToBottom();
}

function appendDetail(label, value, { isText = false } = {}) {
  const row = document.createElement('div');
  row.className = 'confirm-detail';
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  if (isText) dd.classList.add('is-text');
  dd.textContent = value;
  row.append(dt, dd);
  el.confirmDetails.appendChild(row);
}

function confirmationSummary(tool, args) {
  switch (tool) {
    case 'click_element':
      return t('confirmClick', { target: describeTarget(args.ref) });
    case 'type_text':
      return t(args.submit ? 'confirmTypeSubmit' : 'confirmType', {
        text: clip(args.text, 120),
        target: describeTarget(args.ref),
      });
    case 'select_option':
      return t('confirmSelect', { option: clip(args.option, 100), target: describeTarget(args.ref) });
    case 'press_key':
      return t('confirmPress', { key: args.key || '' });
    case 'navigate':
      return t('confirmNavigate', { url: clip(args.url, 140) });
    default:
      return t('confirmTitle');
  }
}

function handleConfirmationRequest(active, event) {
  const confirmation = event.confirmation || {};
  const tool = String(confirmation.tool || '');
  const args = confirmation.arguments || {};
  active.confirmation = confirmation;

  el.confirmSummary.textContent = confirmationSummary(tool, args);
  el.confirmDetails.textContent = '';

  if (tool === 'click_element') {
    appendDetail(t('confirmTarget'), describeTarget(args.ref));
  } else if (tool === 'type_text') {
    appendDetail(t('confirmTarget'), describeTarget(args.ref));
    appendDetail(t('confirmText'), String(args.text ?? ''), { isText: true });
    if (args.submit) appendDetail(t('confirmSearchSubmit'), t('confirmSubmitYes'));
  } else if (tool === 'select_option') {
    appendDetail(t('confirmTarget'), describeTarget(args.ref));
    appendDetail(t('confirmOption'), String(args.option ?? ''));
  } else if (tool === 'press_key') {
    appendDetail(t('confirmKey'), String(args.key ?? ''));
    if (args.ref) appendDetail(t('confirmTarget'), describeTarget(args.ref));
  } else if (tool === 'navigate') {
    appendDetail(t('confirmUrl'), String(args.url ?? ''));
  }

  const reason = String(confirmation.reason || '').trim();
  el.confirmReasonRow.hidden = !reason;
  el.confirmReason.textContent = reason;
  el.confirmOverlay.hidden = false;
  el.confirmDenyBtn.focus();
  scrollToBottom();
}

function closeConfirmation() {
  if (el.confirmOverlay) el.confirmOverlay.hidden = true;
  if (state.active) state.active.confirmation = null;
}

function respondConfirmation(approved) {
  const active = state.active;
  const confirmation = active?.confirmation;
  el.confirmOverlay.hidden = true;
  if (!active || !confirmation) return;
  active.confirmation = null;
  const sent = postPort({
    type: PORT_MESSAGES.confirm,
    requestId: active.requestId,
    confirmationId: confirmation.id,
    approved: Boolean(approved),
  });
  if (approved && sent) {
    setAssistantStatus(active.assistant, t('statusContinuing'), { spinner: true });
  }
}

function buildMetaText(meta = {}) {
  const parts = [];
  const providerLabel = meta.providerName || (meta.provider ? providerName(meta.provider) : '');
  if (providerLabel || meta.model) {
    parts.push([providerLabel, meta.model].filter(Boolean).join(' · '));
  }
  if (Number(meta.steps) > 1) parts.push(t('metaSteps', { count: meta.steps }));
  if (Number(meta.toolCalls) > 0) parts.push(t('metaToolCalls', { count: meta.toolCalls }));
  if (Number.isFinite(Number(meta.elapsedMs)) && Number(meta.elapsedMs) > 0) {
    parts.push(t('metaElapsed', { seconds: (Number(meta.elapsedMs) / 1000).toFixed(1) }));
  }
  return parts.join(' · ');
}

function finishDone(active, event) {
  if (state.active !== active) return;
  const assistant = active.assistant;
  const text = String(event.text ?? '').trim();
  closeConfirmation();
  setAssistantStatus(assistant, '', { spinner: false });
  assistant.body.innerHTML = renderMarkdown(text);
  assistant.body.hidden = false;
  assistant.copyText = text;
  assistant.meta.textContent = buildMetaText(event.meta || {});
  assistant.copyLabel.textContent = t('copyAnswer');
  assistant.copyBtn.classList.remove('is-copied');
  assistant.footer.hidden = false;
  assistant.timeline.open = false;

  state.history.push({ role: 'user', content: active.prompt });
  state.history.push({ role: 'assistant', content: text });
  if (state.history.length > 30) state.history = state.history.slice(-30);
  state.messages.push({ role: 'assistant', text });
  state.active = null;
  setBusy(false);
  scrollToBottom();
}

function finishStopped(active) {
  if (state.active !== active) return;
  const assistant = active.assistant;
  closeConfirmation();
  setAssistantStatus(assistant, '', { spinner: false });
  const stopped = document.createElement('div');
  stopped.className = 'assistant-stopped';
  stopped.textContent = t('requestStopped');
  assistant.content.insertBefore(stopped, assistant.footer);
  assistant.timeline.open = false;
  state.active = null;
  setBusy(false);
  scrollToBottom();
}

function finishWithError(active, error) {
  if (state.active !== active) return;
  if (error?.code === 'ABORTED') {
    finishStopped(active);
    return;
  }
  const assistant = active.assistant;
  closeConfirmation();
  setAssistantStatus(assistant, '', { spinner: false });

  const code = String(error?.code || 'UNKNOWN');
  const card = document.createElement('div');
  card.className = 'message-error';
  card.setAttribute('role', 'alert');

  const title = document.createElement('strong');
  title.textContent = t('errTitle');
  const message = document.createElement('p');
  message.textContent = localizedError(error);
  card.append(title, message);

  const actions = document.createElement('div');
  actions.className = 'error-actions';
  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'btn btn-secondary btn-sm';
  retryBtn.textContent = t('commonRetry');
  retryBtn.addEventListener('click', () => {
    if (state.active) return;
    retryBtn.disabled = true;
    sendPrompt(active.prompt, { mode: active.mode, selectionOverride: active.selectionOverride });
  });
  actions.appendChild(retryBtn);

  if (CONFIG_ERROR_CODES.has(code)) {
    const openSettingsBtn = document.createElement('button');
    openSettingsBtn.type = 'button';
    openSettingsBtn.className = 'btn btn-primary btn-sm';
    openSettingsBtn.textContent = t('errConfigHint');
    openSettingsBtn.addEventListener('click', openOptionsPage);
    actions.appendChild(openSettingsBtn);
  }
  card.appendChild(actions);

  const detailLines = [];
  if (code) detailLines.push(code);
  if (Number(error?.status) > 0) detailLines.push(`HTTP ${error.status}`);
  if (error?.details) detailLines.push(String(error.details));
  else if (error?.message && localizedError(error) === t('errUnknown')) detailLines.push(String(error.message));
  if (detailLines.length) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = t('errDetails');
    const codeBlock = document.createElement('code');
    codeBlock.textContent = detailLines.join('\n');
    details.append(summary, codeBlock);
    card.appendChild(details);
  }

  assistant.content.insertBefore(card, assistant.footer);
  assistant.timeline.open = false;
  state.messages.push({ role: 'assistant', error: code });
  state.active = null;
  setBusy(false);
  scrollToBottom();
}

// ---------------------------------------------------------------------------
// In-page find
// ---------------------------------------------------------------------------

async function sendContentMessage(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    if (!RECEIVER_GONE_RE.test(String(error?.message || error))) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: [...CONTENT_FILES] });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

function updateFindButtons() {
  const find = state.find;
  const enabled = Boolean(find && find.count > 1 && !find.error);
  el.findPrevBtn.disabled = !enabled;
  el.findNextBtn.disabled = !enabled;
}

function renderFindCount() {
  if (!el.findCount) return;
  const query = el.findInput.value.trim();
  const find = state.find;
  if (!query) {
    el.findCount.textContent = '';
  } else if (!find || find.error) {
    el.findCount.textContent = t('findError');
  } else if (find.count === 0) {
    el.findCount.textContent = t('findNoMatches');
  } else {
    const total = `${find.count}${find.truncated ? '+' : ''}`;
    el.findCount.textContent = t('findCount', { current: find.index || 1, total });
  }
  updateFindButtons();
}

function resetFindInput({ clearPage = false } = {}) {
  const hadFind = Boolean(state.find);
  state.find = null;
  state.findSeq += 1;
  if (el.findInput) {
    el.findInput.value = '';
    el.findInput.disabled = Boolean(state.pageContext?.restricted) || !state.tab;
  }
  if (el.findCount) el.findCount.textContent = '';
  updateFindButtons();
  if (clearPage && hadFind && state.tab?.id != null) {
    void sendContentMessage(state.tab.id, { type: RUNTIME_MESSAGES.contentFindClear }).catch(() => {});
  }
}

async function runFind(query) {
  const needle = query.trim();
  if (!needle) {
    state.find = null;
    state.findSeq += 1;
    renderFindCount();
    if (state.tab?.id != null) {
      void sendContentMessage(state.tab.id, { type: RUNTIME_MESSAGES.contentFindClear }).catch(() => {});
    }
    return;
  }
  const tab = state.tab;
  if (!tab || tab.id == null || state.pageContext?.restricted) {
    state.find = null;
    renderFindCount();
    return;
  }

  const seq = ++state.findSeq;
  try {
    const response = await sendContentMessage(tab.id, {
      type: RUNTIME_MESSAGES.contentFind,
      query: needle,
      options: { highlight: true, maxResults: 8 },
    });
    if (seq !== state.findSeq) return;
    if (!response?.ok) throw new Error(response?.error?.message || 'find failed');
    state.find = {
      query: needle,
      count: Number(response.count) || 0,
      truncated: Boolean(response.countTruncated),
      index: Number(response.count) > 0 ? 1 : 0,
    };
  } catch {
    if (seq !== state.findSeq) return;
    state.find = { query: needle, count: 0, truncated: false, index: 0, error: true };
  }
  renderFindCount();
}

async function stepFind(direction) {
  const find = state.find;
  const tab = state.tab;
  if (!find || find.error || find.count < 2 || !tab || tab.id == null) return;
  try {
    const response = await sendContentMessage(tab.id, {
      type: RUNTIME_MESSAGES.contentFindStep,
      direction,
    });
    if (!response?.ok) return;
    if (state.find === find) {
      find.index = (Number(response.index) || 0) + 1;
      renderFindCount();
    }
  } catch {
    // Finding is a best-effort helper; keep the last count.
  }
}

// ---------------------------------------------------------------------------
// Pending intents from commands, context menus, omnibox and popup
// ---------------------------------------------------------------------------

async function clearStoredIntent(id) {
  try {
    const stored = await chrome.storage.session.get(STORAGE_KEYS.pendingIntent);
    const current = stored?.[STORAGE_KEYS.pendingIntent];
    if (current && (!id || current.id === id)) {
      await chrome.storage.session.remove(STORAGE_KEYS.pendingIntent);
    }
  } catch {
    // Session storage may be unavailable in some browser builds.
  }
}

function queueIntent(intent) {
  if (!intent || typeof intent !== 'object') return;
  state.intentQueue = state.intentQueue.then(() => handleIntent(intent)).catch(() => {});
}


async function handleIntent(intent) {
  if (!intent || typeof intent !== 'object') return;
  const id = String(intent.id || '');
  // The broadcast and the stored copy can both arrive in the same session;
  // the dedupe set keeps it to a single run, and clearing the stored copy
  // stops it from replaying on the next cold start.
  if (id) {
    if (state.handledIntentIds.has(id)) {
      void clearStoredIntent(id);
      return;
    }
    if (intent.ts && Date.now() - Number(intent.ts) > INTENT_TTL_MS) {
      void clearStoredIntent(id);
      return;
    }
    if (state.handledIntentIds.size > 80) state.handledIntentIds.clear();
    state.handledIntentIds.add(id);
  }
  void clearStoredIntent(id);

  if (state.active) return;

  const mode = String(intent.mode || QUICK_MODES.ask);
  const selection = String(intent.selection || '').trim();

  if (mode === 'explainSelection') {
    let selected = selection;
    if (!selected) {
      await refreshPageContext({ silent: true });
      selected = String(state.pageContext?.selection || '').trim();
    }
    if (!selected) {
      el.promptInput.focus();
      return;
    }
    sendPrompt(t('explainSelectionPrompt'), { mode, selectionOverride: selected });
    return;
  }

  if (mode === QUICK_MODES.translateSelection) {
    let selected = selection;
    if (!selected) {
      await refreshPageContext({ silent: true });
      selected = String(state.pageContext?.selection || '').trim();
    }
    if (selected) {
      sendPrompt(getQuickPrompt(QUICK_MODES.translateSelection, t), { mode, selectionOverride: selected });
    } else {
      const fallbackPrompt = getQuickPrompt(QUICK_MODES.translate, t);
      if (fallbackPrompt) sendPrompt(fallbackPrompt, { mode: QUICK_MODES.translate });
    }
    return;
  }

  if (mode === QUICK_MODES.ask) {
    const prompt = String(intent.prompt || '').trim();
    if (prompt) sendPrompt(prompt, { mode: QUICK_MODES.ask });
    else el.promptInput.focus();
    return;
  }

  if ([QUICK_MODES.where, QUICK_MODES.whatToDo, QUICK_MODES.translate, QUICK_MODES.summarize].includes(mode)) {
    const prompt = getQuickPrompt(mode, t);
    if (prompt) sendPrompt(prompt, { mode });
    return;
  }

  const rawPrompt = String(intent.prompt || '').trim();
  if (rawPrompt) sendPrompt(rawPrompt, { mode: QUICK_MODES.ask });
}

async function consumeStoredIntent() {
  try {
    const stored = await chrome.storage.session.get(STORAGE_KEYS.pendingIntent);
    const intent = stored?.[STORAGE_KEYS.pendingIntent];
    if (intent) queueIntent(intent);
  } catch {
    // No stored intent.
  }
}

// ---------------------------------------------------------------------------
// Events and boot
// ---------------------------------------------------------------------------

function openOptionsPage() {
  try {
    const result = chrome.runtime.openOptionsPage();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    void chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
  }
}

function autoResizePrompt() {
  const input = el.promptInput;
  input.style.height = 'auto';
  input.style.height = `${Math.min(132, Math.max(24, input.scrollHeight))}px`;
}

function bindEvents() {
  el.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.active) return;
    const text = el.promptInput.value.trim();
    if (!text) {
      el.promptInput.focus();
      return;
    }
    el.promptInput.value = '';
    autoResizePrompt();
    el.sendBtn.disabled = true;
    sendPrompt(text, { mode: QUICK_MODES.ask });
  });

  el.promptInput.addEventListener('input', () => {
    autoResizePrompt();
    if (!state.busy) el.sendBtn.disabled = !el.promptInput.value.trim();
  });

  el.promptInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!state.active) el.composer.requestSubmit();
    }
  });

  el.promptInput.addEventListener('focus', () => {
    if (state.active || state.pageContext?.restricted) return;
    schedulePageRefresh(120);
  });

  el.stopBtn.addEventListener('click', () => {
    if (!state.active) return;
    el.stopBtn.disabled = true;
    closeConfirmation();
    abortActive();
    setAssistantStatus(state.active.assistant, t('requestStopped'), { spinner: false });
  });

  el.newChatBtn.addEventListener('click', () => startNewChat({ notify: true }));
  el.settingsBtn.addEventListener('click', openOptionsPage);
  el.providerBadge.addEventListener('click', openOptionsPage);
  el.refreshPageBtn.addEventListener('click', () => {
    void refreshPageContext({ silent: false });
  });

  el.quickActions.addEventListener('click', (event) => {
    const card = event.target.closest('.quick-card');
    if (!card || state.active) return;
    const mode = card.dataset.mode;
    const prompt = getQuickPrompt(mode, t);
    if (prompt) sendPrompt(prompt, { mode });
  });

  let findTimer = null;
  el.findInput.addEventListener('input', () => {
    clearTimeout(findTimer);
    const query = el.findInput.value;
    findTimer = setTimeout(() => {
      void runFind(query);
    }, 260);
  });
  el.findInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(findTimer);
      void runFind(el.findInput.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      resetFindInput({ clearPage: true });
    }
  });
  el.findPrevBtn.addEventListener('click', () => {
    void stepFind(-1);
  });
  el.findNextBtn.addEventListener('click', () => {
    void stepFind(1);
  });

  el.confirmApproveBtn.addEventListener('click', () => respondConfirmation(true));
  el.confirmDenyBtn.addEventListener('click', () => respondConfirmation(false));

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el.confirmOverlay.hidden) {
      event.preventDefault();
      respondConfirmation(false);
    }
  });

  chrome.tabs.onActivated.addListener(() => {
    schedulePageRefresh(150);
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab?.active) return;
    if (state.tab?.id != null && tabId !== state.tab.id) return;
    if (changeInfo.status === 'complete' || changeInfo.title || changeInfo.url) {
      schedulePageRefresh(300);
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (state.tab?.id === tabId) schedulePageRefresh(100);
  });
  chrome.windows.onFocusChanged.addListener((windowId) => {
    if (windowId !== chrome.windows.WINDOW_ID_NONE) schedulePageRefresh(350);
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === RUNTIME_MESSAGES.panelIntent) {
      queueIntent(message.intent);
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEYS.settings]) return;
    void getSettings().then(applySettings);
  });
}

async function boot() {
  cacheElements();
  bindEvents();
  await applySettings(await getSettings());
  ensurePort();
  setBusy(false);
  renderPageContext(null);
  await refreshPageContext({ silent: false });
  await consumeStoredIntent();
}

void boot();
