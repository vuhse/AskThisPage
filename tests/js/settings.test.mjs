import test from 'node:test';
import assert from 'node:assert/strict';

import { LIMITS, STORAGE_KEYS } from '../../src/shared/constants.js';
import { PROVIDER_IDS, PROVIDERS, getProviderConfig } from '../../src/shared/providers.js';
import {
  DEFAULT_SETTINGS,
  cloneSettings,
  exportSettings,
  getDefaultSettings,
  getSettings,
  importSettings,
  maskApiKey,
  mergeSettings,
  normalizeSettings,
  patchSettings,
  resetSettings,
  saveSettings,
  validateProviderConfig,
  isProviderConfigured,
} from '../../src/shared/settings.js';

function createMemoryArea(initial = {}, { failGet = false } = {}) {
  const store = { ...initial };
  return {
    store,
    async get(key) {
      if (failGet) throw new Error('storage unavailable');
      if (key === undefined || key === null) return { ...store };
      if (typeof key === 'string') return key in store ? { [key]: store[key] } : {};
      return {};
    },
    async set(values) {
      Object.assign(store, values);
    },
  };
}

test('default settings cover every provider with safe defaults', () => {
  assert.equal(DEFAULT_SETTINGS.version, 1);
  assert.equal(DEFAULT_SETTINGS.provider, 'gemini');
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS.providers), [...PROVIDER_IDS]);
  for (const id of PROVIDER_IDS) {
    const entry = DEFAULT_SETTINGS.providers[id];
    const meta = PROVIDERS[id];
    assert.equal(entry.apiKey, '');
    assert.equal(entry.model, meta.defaultModel);
    assert.equal(entry.baseUrl, meta.defaultBaseUrl.replace(/\/+$/, ''));
  }
  assert.deepEqual(DEFAULT_SETTINGS.behavior, {
    confirmActions: true,
    maxSteps: LIMITS.maxSteps.default,
    maxContextChars: LIMITS.maxContextChars.default,
    historyLimit: LIMITS.historyLimit.default,
    answerLanguage: 'auto',
  });
  assert.deepEqual(DEFAULT_SETTINGS.ui, { locale: 'auto', theme: 'system' });
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS.behavior));
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS.providers.gemini));
});

test('normalizeSettings never throws on malformed input', () => {
  for (const raw of [null, undefined, 'garbage', 42, [], true, { providers: 'nope', behavior: 5, ui: [] }]) {
    const normalized = normalizeSettings(raw);
    assert.deepEqual(normalized, getDefaultSettings());
  }
});

test('normalizeSettings clamps numbers, enums and booleans', () => {
  const normalized = normalizeSettings({
    provider: 'unknown-provider',
    providers: {
      gemini: { apiKey: '  secret-key  ', model: '   ', baseUrl: 'https://example.test///' },
      custom: { apiKey: 123, model: '  ', baseUrl: '' },
    },
    behavior: {
      confirmActions: 'yes',
      maxSteps: 999,
      maxContextChars: 1,
      historyLimit: 0.2,
      answerLanguage: 'de',
    },
    ui: { locale: 'fr', theme: 'neon' },
  });
  assert.equal(normalized.provider, 'gemini');
  assert.equal(normalized.providers.gemini.apiKey, 'secret-key');
  assert.equal(normalized.providers.gemini.model, PROVIDERS.gemini.defaultModel);
  assert.equal(normalized.providers.gemini.baseUrl, 'https://example.test');
  assert.equal(normalized.providers.custom.apiKey, '');
  assert.equal(normalized.providers.custom.model, '');
  assert.equal(normalized.behavior.confirmActions, true);
  assert.equal(normalized.behavior.maxSteps, LIMITS.maxSteps.max);
  assert.equal(normalized.behavior.maxContextChars, LIMITS.maxContextChars.min);
  assert.equal(normalized.behavior.historyLimit, LIMITS.historyLimit.min);
  assert.equal(normalized.behavior.answerLanguage, 'auto');
  assert.equal(normalized.ui.locale, 'auto');
  assert.equal(normalized.ui.theme, 'system');
});

test('normalizeSettings keeps valid explicit values', () => {
  const normalized = normalizeSettings({
    provider: 'deepseek',
    providers: { deepseek: { apiKey: 'sk-test', model: 'deepseek-reasoner' } },
    behavior: {
      confirmActions: false,
      maxSteps: 3,
      maxContextChars: 8000,
      historyLimit: 5,
      answerLanguage: 'en',
    },
    ui: { locale: 'en', theme: 'dark' },
  });
  assert.equal(normalized.provider, 'deepseek');
  assert.equal(normalized.providers.deepseek.model, 'deepseek-reasoner');
  assert.equal(normalized.behavior.confirmActions, false);
  assert.equal(normalized.behavior.maxSteps, 3);
  assert.equal(normalized.behavior.maxContextChars, 8000);
  assert.equal(normalized.behavior.historyLimit, 5);
  assert.equal(normalized.behavior.answerLanguage, 'en');
  assert.deepEqual(normalized.ui, { locale: 'en', theme: 'dark' });
});

test('cloneSettings returns an independent normalized copy', () => {
  const original = normalizeSettings({ provider: 'openai', providers: { openai: { apiKey: 'k' } } });
  const clone = cloneSettings(original);
  assert.notEqual(clone, original);
  assert.notEqual(clone.providers, original.providers);
  clone.providers.openai.apiKey = 'changed';
  clone.behavior.maxSteps = 2;
  assert.equal(original.providers.openai.apiKey, 'k');
  assert.equal(original.behavior.maxSteps, LIMITS.maxSteps.default);
});

test('mergeSettings deep-merges partial patches and keeps existing keys', () => {
  const base = normalizeSettings({
    provider: 'openai',
    providers: {
      openai: { apiKey: 'openai-key', model: 'gpt-4.1' },
      anthropic: { apiKey: 'anthropic-key' },
    },
    behavior: { maxSteps: 4, confirmActions: false },
    ui: { theme: 'dark' },
  });
  const merged = mergeSettings(base, {
    provider: 'anthropic',
    providers: { openai: { model: 'gpt-4.1-mini' } },
    behavior: { maxSteps: 6 },
    ui: { locale: 'en' },
  });
  assert.equal(merged.provider, 'anthropic');
  assert.equal(merged.providers.openai.apiKey, 'openai-key');
  assert.equal(merged.providers.openai.model, 'gpt-4.1-mini');
  assert.equal(merged.providers.anthropic.apiKey, 'anthropic-key');
  assert.equal(merged.behavior.maxSteps, 6);
  assert.equal(merged.behavior.confirmActions, false);
  assert.deepEqual(merged.ui, { locale: 'en', theme: 'dark' });
});

test('validateProviderConfig enforces provider requirements', () => {
  const empty = normalizeSettings({});
  const geminiMissing = validateProviderConfig(empty, 'gemini');
  assert.equal(geminiMissing.ok, false);
  assert.deepEqual(geminiMissing.errors, [{ field: 'apiKey', code: 'MISSING_API_KEY' }]);

  const customMissing = validateProviderConfig(empty, 'custom');
  assert.equal(customMissing.ok, false);
  assert.deepEqual(
    customMissing.errors.map((item) => item.code).sort(),
    ['MISSING_BASE_URL', 'MISSING_MODEL'],
  );

  const customValid = validateProviderConfig(
    normalizeSettings({ providers: { custom: { baseUrl: 'http://localhost:8080/v1', model: 'local-model' } } }),
    'custom',
  );
  assert.equal(customValid.ok, true);
  assert.deepEqual(customValid.errors, []);

  const badUrl = validateProviderConfig(
    normalizeSettings({
      providers: { custom: { baseUrl: 'ftp://example.test', model: 'local-model' } },
    }),
    'custom',
  );
  assert.equal(badUrl.ok, false);
  assert.deepEqual(badUrl.errors, [{ field: 'baseUrl', code: 'INVALID_BASE_URL' }]);

  const javascriptUrl = validateProviderConfig(
    normalizeSettings({
      providers: { openai: { apiKey: 'k', baseUrl: 'javascript:alert(1)' } },
    }),
    'openai',
  );
  assert.equal(javascriptUrl.ok, false);
  assert.equal(javascriptUrl.errors[0].code, 'INVALID_BASE_URL');

  const valid = normalizeSettings({ provider: 'openai', providers: { openai: { apiKey: 'sk-test' } } });
  assert.equal(isProviderConfigured(valid, 'openai'), true);
  assert.equal(isProviderConfigured(valid, 'gemini'), false);
  const fallbackProvider = validateProviderConfig(valid, 'not-a-provider');
  assert.equal(fallbackProvider.provider, 'openai');
  assert.equal(fallbackProvider.ok, true);
});

test('getProviderConfig resolves defaults and trims credentials', () => {
  const settings = normalizeSettings({
    provider: 'deepseek',
    providers: { deepseek: { apiKey: '  sk-abc  ', model: ' deepseek-reasoner ', baseUrl: 'https://api.deepseek.com///' } },
  });
  const config = getProviderConfig(settings);
  assert.equal(config.provider, 'deepseek');
  assert.equal(config.kind, 'openai-compatible');
  assert.equal(config.apiKey, 'sk-abc');
  assert.equal(config.model, 'deepseek-reasoner');
  assert.equal(config.baseUrl, 'https://api.deepseek.com');
  assert.equal(config.keyRequired, true);
  assert.equal(config.modelRequired, true);
  assert.equal(config.baseUrlRequired, false);
});

test('exportSettings strips API keys without mutating the source settings', () => {
  const settings = normalizeSettings({
    provider: 'openai',
    providers: {
      openai: { apiKey: 'openai-secret-key' },
      anthropic: { apiKey: 'anthropic-secret-key' },
      custom: { apiKey: 'custom-secret', baseUrl: 'https://proxy.test/v1', model: 'm' },
    },
  });
  const exported = exportSettings(settings);
  for (const id of PROVIDER_IDS) assert.equal(exported.providers[id].apiKey, '');
  assert.equal(exported.provider, 'openai');
  assert.equal(exported.providers.custom.baseUrl, 'https://proxy.test/v1');
  assert.equal(exported.providers.custom.model, 'm');
  assert.equal(settings.providers.openai.apiKey, 'openai-secret-key');
  assert.ok(!JSON.stringify(exported).includes('secret-key'));
});

test('importSettings keeps existing keys for blank entries and overrides non-empty ones', () => {
  const current = normalizeSettings({
    providers: {
      openai: { apiKey: 'existing-openai-key', model: 'gpt-4.1' },
      anthropic: { apiKey: 'existing-anthropic-key' },
    },
  });
  const exported = exportSettings(current);
  exported.providers.openai.model = 'gpt-4.1-mini';
  exported.providers.custom = { apiKey: 'new-custom-key', baseUrl: 'https://proxy.test/v1', model: 'm1' };
  exported.ui = { locale: 'en', theme: 'light' };

  const imported = importSettings(current, JSON.stringify(exported));
  assert.equal(imported.providers.openai.apiKey, 'existing-openai-key');
  assert.equal(imported.providers.openai.model, 'gpt-4.1-mini');
  assert.equal(imported.providers.anthropic.apiKey, 'existing-anthropic-key');
  assert.equal(imported.providers.custom.apiKey, 'new-custom-key');
  assert.equal(imported.providers.custom.baseUrl, 'https://proxy.test/v1');
  assert.deepEqual(imported.ui, { locale: 'en', theme: 'light' });
});

test('importSettings validates payloads', () => {
  const current = normalizeSettings({ providers: { gemini: { apiKey: 'keep-me' } } });
  assert.throws(() => importSettings(current, '{not json'), /INVALID_SETTINGS_JSON/);
  assert.throws(() => importSettings(current, 'null'), /INVALID_SETTINGS_FORMAT/);
  assert.throws(() => importSettings(current, '[]'), /INVALID_SETTINGS_FORMAT/);
  assert.throws(() => importSettings(current, '"text"'), /INVALID_SETTINGS_FORMAT/);

  const partial = importSettings(current, { provider: 'anthropic', ui: { theme: 'dark' } });
  assert.equal(partial.provider, 'anthropic');
  assert.equal(partial.providers.gemini.apiKey, 'keep-me');
  assert.equal(partial.providers.anthropic.apiKey, '');
  assert.equal(partial.ui.theme, 'dark');
});

test('maskApiKey never exposes the full secret', () => {
  assert.equal(maskApiKey(''), '');
  assert.equal(maskApiKey(undefined), '');
  assert.equal(maskApiKey('short'), '•••••');
  assert.equal(maskApiKey('12345678'), '••••••••');
  const masked = maskApiKey('sk-1234567890abcdef');
  assert.equal(masked, 'sk-1…cdef');
  assert.ok(!masked.includes('1234567890'));
});

test('storage helpers persist normalized settings through an injected area', async () => {
  const area = createMemoryArea();
  const initial = await getSettings(area);
  assert.deepEqual(initial, getDefaultSettings());

  const saved = await saveSettings(
    { provider: 'anthropic', providers: { anthropic: { apiKey: ' key ', model: 'claude-test' } } },
    area,
  );
  assert.equal(saved.provider, 'anthropic');
  assert.equal(saved.providers.anthropic.apiKey, 'key');
  assert.deepEqual(area.store[STORAGE_KEYS.settings], saved);

  const patched = await patchSettings({ behavior: { maxSteps: 5 }, ui: { theme: 'dark' } }, area);
  assert.equal(patched.behavior.maxSteps, 5);
  assert.equal(patched.ui.theme, 'dark');
  assert.equal(patched.providers.anthropic.apiKey, 'key');

  const scopedArea = createMemoryArea();
  await saveSettings(patched, scopedArea);
  const loaded = await getSettings(scopedArea);
  assert.deepEqual(loaded, patched);

  const reset = await resetSettings(area);
  assert.deepEqual(reset, getDefaultSettings());
  assert.deepEqual(await getSettings(area), getDefaultSettings());
});

test('getSettings falls back to defaults when storage is corrupted or fails', async () => {
  const corrupted = createMemoryArea({ [STORAGE_KEYS.settings]: 'not-an-object' });
  assert.deepEqual(await getSettings(corrupted), getDefaultSettings());

  const failing = createMemoryArea({}, { failGet: true });
  assert.deepEqual(await getSettings(failing), getDefaultSettings());

  const missing = createMemoryArea();
  assert.deepEqual(await getSettings(missing), getDefaultSettings());
});
