/**
 * Settings model: defaults, normalization, validation, persistence and
 * secret-safe import/export. API keys are stored only in chrome.storage.local.
 */

import {
  DEFAULT_TARGET_LANGUAGES,
  LIMITS,
  STORAGE_KEYS,
} from './constants.js';
import {
  PROVIDER_IDS,
  PROVIDERS,
  getProviderConfig,
  isHttpUrl,
  normalizeBaseUrl,
} from './providers.js';

const UI_LOCALES = ['auto', 'ru', 'en'];
const THEMES = ['system', 'light', 'dark'];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const nested of Object.values(value)) deepFreeze(nested);
  return value;
}

function cleanString(value, fallback = '', maxLength = 500) {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLength);
}

function clampInt(value, { min, max, default: fallback }) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function cleanBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function pickEnum(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function normalizeProviderEntry(id, rawEntry) {
  const meta = PROVIDERS[id];
  const entry = isPlainObject(rawEntry) ? rawEntry : {};
  const model = cleanString(entry.model, meta.defaultModel, 200);
  const baseUrlRaw = cleanString(entry.baseUrl, meta.defaultBaseUrl, 500);
  return {
    apiKey: cleanString(entry.apiKey, '', 500),
    model: model || meta.defaultModel,
    baseUrl: normalizeBaseUrl(baseUrlRaw, meta.defaultBaseUrl),
  };
}

/**
 * Merge arbitrary stored/imported data with defaults and sanitize every field.
 * Never throws, so a corrupted storage entry cannot brick the extension.
 */
export function normalizeSettings(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const providers = {};
  for (const id of PROVIDER_IDS) {
    providers[id] = normalizeProviderEntry(id, source.providers?.[id]);
  }

  const behavior = isPlainObject(source.behavior) ? source.behavior : {};
  const ui = isPlainObject(source.ui) ? source.ui : {};

  return {
    version: 1,
    provider: PROVIDER_IDS.includes(source.provider) ? source.provider : 'gemini',
    providers,
    behavior: {
      confirmActions: cleanBool(behavior.confirmActions, true),
      maxSteps: clampInt(behavior.maxSteps, LIMITS.maxSteps),
      maxContextChars: clampInt(behavior.maxContextChars, LIMITS.maxContextChars),
      historyLimit: clampInt(behavior.historyLimit, LIMITS.historyLimit),
      answerLanguage: pickEnum(behavior.answerLanguage, ['auto', ...DEFAULT_TARGET_LANGUAGES], 'auto'),
    },
    ui: {
      locale: pickEnum(ui.locale, UI_LOCALES, 'auto'),
      theme: pickEnum(ui.theme, THEMES, 'system'),
    },
  };
}

/** Build a fresh, deeply frozen copy of the default settings. */
export function getDefaultSettings() {
  return normalizeSettings({});
}

export const DEFAULT_SETTINGS = deepFreeze(getDefaultSettings());

/** Deep-clone settings so callers can safely mutate a draft copy. */
export function cloneSettings(settings) {
  return normalizeSettings(settings);
}

/** Deep-merge a partial patch over existing settings without dropping keys. */
export function mergeSettings(base, patch) {
  const current = normalizeSettings(base);
  const incoming = isPlainObject(patch) ? patch : {};
  const merged = {
    ...current,
    provider: incoming.provider ?? current.provider,
    providers: { ...current.providers },
    behavior: { ...current.behavior, ...(isPlainObject(incoming.behavior) ? incoming.behavior : {}) },
    ui: { ...current.ui, ...(isPlainObject(incoming.ui) ? incoming.ui : {}) },
  };
  if (isPlainObject(incoming.providers)) {
    for (const id of PROVIDER_IDS) {
      if (isPlainObject(incoming.providers[id])) {
        merged.providers[id] = { ...current.providers[id], ...incoming.providers[id] };
      }
    }
  }
  return normalizeSettings(merged);
}

/**
 * Validate the connection fields of one provider.
 * @returns {{ok: boolean, provider: string, errors: Array<{field: string, code: string}>}}
 */
export function validateProviderConfig(settings, providerId) {
  const normalized = normalizeSettings(settings);
  const id = PROVIDER_IDS.includes(providerId) ? providerId : normalized.provider;
  const config = getProviderConfig(normalized, id);
  const errors = [];

  if (config.keyRequired && !config.apiKey) {
    errors.push({ field: 'apiKey', code: 'MISSING_API_KEY' });
  }
  if (config.modelRequired && !config.model) {
    errors.push({ field: 'model', code: 'MISSING_MODEL' });
  }
  if (config.baseUrlRequired && !config.baseUrl) {
    errors.push({ field: 'baseUrl', code: 'MISSING_BASE_URL' });
  } else if (config.baseUrl && !isHttpUrl(config.baseUrl)) {
    errors.push({ field: 'baseUrl', code: 'INVALID_BASE_URL' });
  }
  return { ok: errors.length === 0, provider: id, errors };
}

export function isProviderConfigured(settings, providerId) {
  return validateProviderConfig(settings, providerId).ok;
}

function resolveStorageArea(area) {
  if (area) return area;
  return globalThis.chrome?.storage?.local ?? null;
}

/** Read and normalize settings from chrome.storage.local (or an injected area). */
export async function getSettings(area) {
  const storageArea = resolveStorageArea(area);
  if (!storageArea) return getDefaultSettings();
  try {
    const stored = await storageArea.get(STORAGE_KEYS.settings);
    return normalizeSettings(stored?.[STORAGE_KEYS.settings]);
  } catch {
    return getDefaultSettings();
  }
}

/** Persist a full settings object after normalization. */
export async function saveSettings(settings, area) {
  const normalized = normalizeSettings(settings);
  const storageArea = resolveStorageArea(area);
  if (storageArea) {
    await storageArea.set({ [STORAGE_KEYS.settings]: normalized });
  }
  return normalized;
}

/** Read, deep-merge a partial patch and persist the result. */
export async function patchSettings(patch, area) {
  const current = await getSettings(area);
  return saveSettings(mergeSettings(current, patch), area);
}

export async function resetSettings(area) {
  return saveSettings(getDefaultSettings(), area);
}

/** Export settings with API keys stripped so files can be shared safely. */
export function exportSettings(settings) {
  const normalized = normalizeSettings(settings);
  for (const id of PROVIDER_IDS) {
    normalized.providers[id].apiKey = '';
  }
  return normalized;
}

/**
 * Import settings from JSON or an object. Blank API keys in the import keep
 * the user's existing keys; non-empty keys override them.
 * @throws {Error} when the payload is not a settings object.
 */
export function importSettings(currentSettings, raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('INVALID_SETTINGS_JSON');
    }
  }
  if (!isPlainObject(parsed)) {
    throw new Error('INVALID_SETTINGS_FORMAT');
  }
  const base = normalizeSettings(currentSettings);
  const incoming = normalizeSettings(parsed);
  for (const id of PROVIDER_IDS) {
    if (!incoming.providers[id].apiKey) {
      incoming.providers[id].apiKey = base.providers[id].apiKey;
    }
  }
  return normalizeSettings(incoming);
}

/** Mask a stored API key for display; never returns the full secret. */
export function maskApiKey(apiKey) {
  const value = typeof apiKey === 'string' ? apiKey : '';
  if (!value) return '';
  if (value.length <= 8) return '•'.repeat(value.length);
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
