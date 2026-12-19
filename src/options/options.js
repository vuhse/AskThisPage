/**
 * AskThisPage settings page: provider credentials, assistant behaviour,
 * interface language/theme, connection test and secret-safe backup.
 */

import {
  APP_VERSION,
  RUNTIME_MESSAGES,
} from '../shared/constants.js';
import {
  applyI18n,
  applyTheme,
  createI18n,
  translate,
} from '../shared/i18n.js';
import { PROVIDER_IDS, getProviderMeta } from '../shared/providers.js';
import {
  cloneSettings,
  exportSettings,
  getSettings,
  importSettings,
  normalizeSettings,
  resetSettings,
  saveSettings,
  validateProviderConfig,
} from '../shared/settings.js';

const ERROR_MESSAGE_KEYS = Object.freeze({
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
  ABORTED: 'errAborted',
  UNKNOWN_PROVIDER: 'errUnknown',
});

const FIELD_ELEMENTS = Object.freeze({
  apiKey: { input: 'apiKeyInput', error: 'apiKeyError' },
  model: { input: 'modelInput', error: 'modelError' },
  baseUrl: { input: 'baseUrlInput', error: 'baseUrlError' },
});

const state = {
  saved: null,
  draft: null,
  i18n: null,
  testing: false,
  savedFlashTimer: null,
};

const el = {};

function t(key, vars) {
  return state.i18n ? state.i18n.t(key, vars) : translate('ru', key, vars);
}

function cacheElements() {
  const ids = [
    'saveState',
    'saveBtn',
    'providerCards',
    'apiKeyInput',
    'apiKeyToggle',
    'apiKeyBadge',
    'keyStoredBadge',
    'apiKeyHint',
    'apiKeyError',
    'modelInput',
    'modelList',
    'modelError',
    'baseUrlInput',
    'baseUrlBadge',
    'baseUrlError',
    'keyLink',
    'docsLink',
    'confirmActions',
    'answerLanguage',
    'maxSteps',
    'maxStepsValue',
    'maxContextChars',
    'maxContextCharsValue',
    'historyLimit',
    'historyLimitValue',
    'localeSelect',
    'themeSelect',
    'testConnectionBtn',
    'testSpinner',
    'testBtnLabel',
    'testResult',
    'exportBtn',
    'importBtn',
    'importFile',
    'resetBtn',
    'versionText',
    'toastRegion',
  ];
  for (const id of ids) el[id] = document.getElementById(id);
}

function showToast(message, { error = false } = {}) {
  const toast = document.createElement('div');
  toast.className = `toast${error ? ' is-error' : ''}`;
  toast.textContent = message;
  el.toastRegion.appendChild(toast);
  setTimeout(() => toast.remove(), 2600);
}

// ---------------------------------------------------------------------------
// Localization and theme
// ---------------------------------------------------------------------------

function applyInterface() {
  state.i18n = createI18n(state.draft.ui.locale, navigator.language);
  applyTheme(state.draft.ui.theme);
  applyI18n(document, state.i18n);
  document.title = t('optionsTitle');
  el.versionText.textContent = t('version', { version: APP_VERSION });
}

function providerName(providerId) {
  const id = providerId || state.draft?.provider || state.saved?.provider || 'gemini';
  try {
    const meta = getProviderMeta(id);
    return t(meta.i18nKey);
  } catch {
    return t('providerGemini');
  }
}

function localizedError(error) {
  const code = String(error?.code || '');
  const provider = error?.provider || state.saved?.provider || state.draft?.provider;
  if (code === 'MISSING_API_KEY') return t('errMissingApiKey', { provider: providerName(provider) });
  if (code === 'MISSING_MODEL') return t('errMissingModel', { provider: providerName(provider) });
  const key = ERROR_MESSAGE_KEYS[code];
  return key ? t(key) : t('errUnknown');
}

// ---------------------------------------------------------------------------
// Provider section
// ---------------------------------------------------------------------------

function renderProviderCards() {
  el.providerCards.textContent = '';
  for (const id of PROVIDER_IDS) {
    const meta = getProviderMeta(id);
    const card = document.createElement('label');
    card.className = 'provider-card';
    card.dataset.provider = id;

    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'provider';
    input.value = id;
    input.checked = state.draft.provider === id;

    const mark = document.createElement('span');
    mark.className = 'provider-mark';
    mark.dataset.provider = id;
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = meta.name.charAt(0).toUpperCase();

    const body = document.createElement('span');
    body.className = 'provider-card-body';
    const name = document.createElement('span');
    name.className = 'provider-card-name';
    name.textContent = t(meta.i18nKey);
    const desc = document.createElement('span');
    desc.className = 'provider-card-desc';
    desc.textContent = t(`${meta.i18nKey}Desc`);
    body.append(name, desc);

    card.append(input, mark, body);
    el.providerCards.appendChild(card);
  }
}

function updateApiKeyToggleLabel() {
  const hidden = el.apiKeyInput.type === 'password';
  const label = t(hidden ? 'showKey' : 'hideKey');
  el.apiKeyToggle.textContent = label;
  el.apiKeyToggle.setAttribute('aria-label', label);
  el.apiKeyToggle.title = label;
}

function updateKeyFieldUi() {
  const id = state.draft.provider;
  const meta = getProviderMeta(id);
  const entry = state.draft.providers[id];
  const savedKey = state.saved.providers[id]?.apiKey || '';
  const draftKey = entry.apiKey || '';
  const modified = draftKey !== savedKey;

  const desired = modified ? draftKey : '';
  if (el.apiKeyInput.value !== desired) el.apiKeyInput.value = desired;
  el.apiKeyInput.placeholder =
    savedKey && !modified ? t('apiKeyStoredPlaceholder') : meta.keyPlaceholder || t('apiKeyPlaceholder');
  el.keyStoredBadge.hidden = !savedKey;

  if (savedKey && !modified) {
    el.apiKeyHint.textContent = t('apiKeyStoredHint');
  } else if (id === 'custom' && !savedKey) {
    el.apiKeyHint.textContent = t('customKeyHint');
  } else {
    el.apiKeyHint.textContent = t('apiKeyNewHint');
  }
  updateApiKeyToggleLabel();
}

function renderProviderFields() {
  const id = state.draft.provider;
  const meta = getProviderMeta(id);
  const entry = state.draft.providers[id];

  clearValidation();
  updateKeyFieldUi();

  el.modelInput.value = entry.model ?? '';
  el.modelInput.placeholder = t('modelPlaceholder');
  el.modelList.textContent = '';
  for (const model of meta.models || []) {
    const option = document.createElement('option');
    option.value = model;
    el.modelList.appendChild(option);
  }

  el.baseUrlInput.value = entry.baseUrl ?? '';
  el.baseUrlInput.placeholder = t('baseUrlPlaceholder');

  el.apiKeyBadge.textContent = meta.keyRequired ? t('commonRequired') : t('commonOptional');
  el.baseUrlBadge.textContent = meta.baseUrlRequired ? t('commonRequired') : t('commonOptional');

  if (meta.keyUrl) {
    el.keyLink.href = meta.keyUrl;
    el.keyLink.hidden = false;
  } else {
    el.keyLink.removeAttribute('href');
    el.keyLink.hidden = true;
  }
  if (meta.docsUrl) {
    el.docsLink.href = meta.docsUrl;
    el.docsLink.hidden = false;
  } else {
    el.docsLink.removeAttribute('href');
    el.docsLink.hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Behaviour and interface inputs
// ---------------------------------------------------------------------------

function syncBehaviorInputs() {
  const behavior = state.draft.behavior;
  el.confirmActions.checked = behavior.confirmActions;
  el.answerLanguage.value = behavior.answerLanguage;
  el.maxSteps.value = String(behavior.maxSteps);
  el.maxStepsValue.textContent = String(behavior.maxSteps);
  el.maxContextChars.value = String(behavior.maxContextChars);
  el.maxContextCharsValue.textContent = String(behavior.maxContextChars);
  el.historyLimit.value = String(behavior.historyLimit);
  el.historyLimitValue.textContent = String(behavior.historyLimit);
}

function syncInterfaceInputs() {
  el.localeSelect.value = state.draft.ui.locale;
  el.themeSelect.value = state.draft.ui.theme;
}

function bindRange(input, output, key) {
  input.addEventListener('input', () => {
    const value = Number(input.value);
    if (!Number.isFinite(value)) return;
    state.draft.behavior[key] = Math.round(value);
    output.textContent = String(state.draft.behavior[key]);
    updateDirtyState();
  });
}

// ---------------------------------------------------------------------------
// Validation, dirty state and saving
// ---------------------------------------------------------------------------

function clearValidation() {
  for (const binding of Object.values(FIELD_ELEMENTS)) {
    const input = el[binding.input];
    const errorEl = el[binding.error];
    if (input) input.classList.remove('is-invalid');
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
  }
}

function validationMessage(code, providerId) {
  switch (code) {
    case 'MISSING_API_KEY':
      return t('errMissingApiKey', { provider: providerName(providerId) });
    case 'MISSING_MODEL':
      return t('errMissingModel', { provider: providerName(providerId) });
    case 'MISSING_BASE_URL':
      return t('errMissingBaseUrl');
    case 'INVALID_BASE_URL':
      return t('errInvalidBaseUrl');
    default:
      return t('errUnknown');
  }
}

function renderValidation(validation) {
  clearValidation();
  for (const item of validation.errors || []) {
    const binding = FIELD_ELEMENTS[item.field];
    if (!binding) continue;
    const input = el[binding.input];
    const errorEl = el[binding.error];
    input.classList.add('is-invalid');
    errorEl.textContent = validationMessage(item.code, validation.provider);
    errorEl.hidden = false;
  }
}

function hasUnsavedChanges() {
  return JSON.stringify(state.draft) !== JSON.stringify(state.saved);
}

function updateDirtyState() {
  if (state.savedFlashTimer) {
    clearTimeout(state.savedFlashTimer);
    state.savedFlashTimer = null;
  }
  const dirty = hasUnsavedChanges();
  el.saveState.hidden = !dirty;
  el.saveState.classList.remove('is-saved');
  el.saveState.textContent = dirty ? t('unsaved') : '';
}

function flashSaved() {
  if (state.savedFlashTimer) clearTimeout(state.savedFlashTimer);
  el.saveState.hidden = false;
  el.saveState.classList.add('is-saved');
  el.saveState.textContent = t('saved');
  state.savedFlashTimer = setTimeout(() => {
    state.savedFlashTimer = null;
    updateDirtyState();
  }, 2200);
}

function renderForm() {
  renderProviderCards();
  renderProviderFields();
  syncBehaviorInputs();
  syncInterfaceInputs();
  updateDirtyState();
}

async function handleSave({ silent = false } = {}) {
  const normalized = normalizeSettings(state.draft);
  const validation = validateProviderConfig(normalized, normalized.provider);
  if (!validation.ok) {
    renderValidation(validation);
    showToast(t('invalidSettings'), { error: true });
    return false;
  }
  clearValidation();
  try {
    const saved = await saveSettings(normalized);
    state.saved = saved;
    state.draft = cloneSettings(saved);
    renderForm();
    if (!silent) {
      flashSaved();
      showToast(t('saved'));
    }
    return true;
  } catch {
    showToast(t('errUnknown'), { error: true });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Connection test
// ---------------------------------------------------------------------------

function renderTestResult(kind, text) {
  el.testResult.className = `test-result is-${kind}`;
  el.testResult.textContent = text;
  el.testResult.hidden = false;
}

function hideTestResult() {
  el.testResult.hidden = true;
  el.testResult.textContent = '';
  el.testResult.className = 'test-result';
}

async function handleTestConnection() {
  if (state.testing) return;
  state.testing = true;
  el.testConnectionBtn.disabled = true;
  el.testSpinner.hidden = false;
  el.testBtnLabel.textContent = t('testing');
  hideTestResult();

  try {
    const saved = await handleSave({ silent: true });
    if (!saved) {
      renderTestResult('error', t('invalidSettings'));
      return;
    }
    const response = await chrome.runtime.sendMessage({
      type: RUNTIME_MESSAGES.providerTest,
      settings: state.saved,
    });
    if (!response?.ok) {
      throw Object.assign(new Error(response?.error?.message || 'Connection test failed'), response?.error || {});
    }
    const result = response.result || {};
    if (!result.ok) throw new Error('Connection test failed');
    const model = result.model || state.saved.providers[state.saved.provider]?.model || '';
    if (!String(result.text || '').trim()) {
      renderTestResult('warning', t('testNoText'));
    } else {
      renderTestResult(
        'success',
        t('testSuccess', { model, ms: Math.max(0, Math.round(Number(result.latencyMs) || 0)) }),
      );
    }
  } catch (error) {
    renderTestResult('error', t('testFailure', { message: localizedError(error) }));
  } finally {
    state.testing = false;
    el.testConnectionBtn.disabled = false;
    el.testSpinner.hidden = true;
    el.testBtnLabel.textContent = t('testConnection');
  }
}

// ---------------------------------------------------------------------------
// Backup: export, import, reset
// ---------------------------------------------------------------------------

function handleExport() {
  try {
    const data = exportSettings(normalizeSettings(state.draft));
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'askthispage-settings.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(t('exportSuccess'));
  } catch {
    showToast(t('errUnknown'), { error: true });
  }
}

async function handleImportFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const imported = importSettings(state.saved, text);
    state.draft = cloneSettings(imported);
    applyInterface();
    renderForm();
    hideTestResult();
    showToast(t('importSuccess'));
  } catch {
    showToast(t('importFailure'), { error: true });
  } finally {
    el.importFile.value = '';
  }
}

async function handleReset() {
  if (!window.confirm(t('resetConfirm'))) return;
  try {
    const saved = await resetSettings();
    state.saved = saved;
    state.draft = cloneSettings(saved);
    applyInterface();
    renderForm();
    hideTestResult();
    flashSaved();
    showToast(t('saved'));
  } catch {
    showToast(t('errUnknown'), { error: true });
  }
}

// ---------------------------------------------------------------------------
// Events and boot
// ---------------------------------------------------------------------------

function bindEvents() {
  el.saveBtn.addEventListener('click', () => {
    void handleSave();
  });

  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSave();
    }
  });

  el.providerCards.addEventListener('change', (event) => {
    const input = event.target.closest('input[name="provider"]');
    if (!input) return;
    if (state.draft.provider === input.value) return;
    state.draft.provider = input.value;
    el.apiKeyInput.type = 'password';
    renderProviderFields();
    hideTestResult();
    updateDirtyState();
  });

  el.apiKeyToggle.addEventListener('click', () => {
    const nextType = el.apiKeyInput.type === 'password' ? 'text' : 'password';
    el.apiKeyInput.type = nextType;
    updateApiKeyToggleLabel();
    el.apiKeyInput.focus();
  });

  el.apiKeyInput.addEventListener('input', () => {
    const id = state.draft.provider;
    const savedKey = state.saved.providers[id]?.apiKey || '';
    const value = el.apiKeyInput.value;
    state.draft.providers[id].apiKey = value.trim() === '' ? savedKey : value;
    clearValidation();
    updateKeyFieldUi();
    updateDirtyState();
  });

  el.modelInput.addEventListener('input', () => {
    state.draft.providers[state.draft.provider].model = el.modelInput.value;
    clearValidation();
    updateDirtyState();
  });

  el.baseUrlInput.addEventListener('input', () => {
    state.draft.providers[state.draft.provider].baseUrl = el.baseUrlInput.value;
    clearValidation();
    updateDirtyState();
  });

  el.confirmActions.addEventListener('change', () => {
    state.draft.behavior.confirmActions = el.confirmActions.checked;
    updateDirtyState();
  });

  el.answerLanguage.addEventListener('change', () => {
    state.draft.behavior.answerLanguage = el.answerLanguage.value;
    updateDirtyState();
  });

  bindRange(el.maxSteps, el.maxStepsValue, 'maxSteps');
  bindRange(el.maxContextChars, el.maxContextCharsValue, 'maxContextChars');
  bindRange(el.historyLimit, el.historyLimitValue, 'historyLimit');

  el.localeSelect.addEventListener('change', () => {
    state.draft.ui.locale = el.localeSelect.value;
    applyInterface();
    renderProviderCards();
    renderProviderFields();
    el.testBtnLabel.textContent = state.testing ? t('testing') : t('testConnection');
    hideTestResult();
    updateDirtyState();
  });

  el.themeSelect.addEventListener('change', () => {
    state.draft.ui.theme = el.themeSelect.value;
    applyTheme(state.draft.ui.theme);
    updateDirtyState();
  });

  el.testConnectionBtn.addEventListener('click', () => {
    void handleTestConnection();
  });

  el.exportBtn.addEventListener('click', handleExport);

  el.importBtn.addEventListener('click', () => {
    el.importFile.value = '';
    el.importFile.click();
  });

  el.importFile.addEventListener('change', () => {
    const file = el.importFile.files && el.importFile.files[0];
    void handleImportFile(file);
  });

  el.resetBtn.addEventListener('click', () => {
    void handleReset();
  });
}

async function boot() {
  cacheElements();
  bindEvents();
  const saved = await getSettings();
  state.saved = saved;
  state.draft = cloneSettings(saved);
  applyInterface();
  renderForm();
}

void boot();
