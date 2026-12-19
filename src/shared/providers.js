/**
 * Metadata for every supported AI provider.
 * Modules stay declarative so they can be imported by extension pages,
 * the service worker and Node-based tests alike.
 */

export const PROVIDER_IDS = Object.freeze(['gemini', 'openai', 'anthropic', 'deepseek', 'custom']);

export const PROVIDERS = Object.freeze({
  gemini: Object.freeze({
    id: 'gemini',
    name: 'Google Gemini',
    i18nKey: 'providerGemini',
    kind: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    models: Object.freeze(['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite']),
    keyRequired: true,
    modelRequired: true,
    baseUrlRequired: false,
    keyPlaceholder: 'AIza…',
    keyUrl: 'https://aistudio.google.com/app/apikey',
    docsUrl: 'https://ai.google.dev/gemini-api/docs',
  }),
  openai: Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    i18nKey: 'providerOpenAI',
    kind: 'openai-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    models: Object.freeze(['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'o4-mini']),
    keyRequired: true,
    modelRequired: true,
    baseUrlRequired: false,
    keyPlaceholder: 'sk-…',
    keyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
  }),
  anthropic: Object.freeze({
    id: 'anthropic',
    name: 'Anthropic Claude',
    i18nKey: 'providerAnthropic',
    kind: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5-20250929',
    models: Object.freeze([
      'claude-sonnet-4-5-20250929',
      'claude-haiku-4-5-20251001',
      'claude-opus-4-1-20250805',
    ]),
    keyRequired: true,
    modelRequired: true,
    baseUrlRequired: false,
    keyPlaceholder: 'sk-ant-…',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    docsUrl: 'https://docs.anthropic.com/en/api/messages',
  }),
  deepseek: Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    i18nKey: 'providerDeepSeek',
    kind: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    models: Object.freeze(['deepseek-chat', 'deepseek-reasoner']),
    keyRequired: true,
    modelRequired: true,
    baseUrlRequired: false,
    keyPlaceholder: 'sk-…',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    docsUrl: 'https://api-docs.deepseek.com/',
  }),
  custom: Object.freeze({
    id: 'custom',
    name: 'Custom OpenAI-compatible API',
    i18nKey: 'providerCustom',
    kind: 'openai-compatible',
    defaultBaseUrl: '',
    defaultModel: '',
    models: Object.freeze([]),
    keyRequired: false,
    modelRequired: true,
    baseUrlRequired: true,
    keyPlaceholder: 'sk-… (optional)',
    keyUrl: '',
    docsUrl: '',
  }),
});

export function isValidProviderId(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, id);
}

export function getProviderMeta(id) {
  if (!isValidProviderId(id)) {
    throw new Error(`Unknown provider: ${String(id)}`);
  }
  return PROVIDERS[id];
}

export function listProviders() {
  return PROVIDER_IDS.map((id) => PROVIDERS[id]);
}

/**
 * Resolve effective connection settings for one provider.
 * @param {object} settings Normalized settings object.
 * @param {string} [providerId] Defaults to the active provider.
 */
export function getProviderConfig(settings, providerId = settings?.provider) {
  const meta = getProviderMeta(providerId);
  const stored = settings?.providers?.[providerId] ?? {};
  return {
    id: meta.id,
    provider: meta.id,
    name: meta.name,
    kind: meta.kind,
    apiKey: String(stored.apiKey ?? '').trim(),
    model: String(stored.model ?? meta.defaultModel).trim(),
    baseUrl: String(stored.baseUrl ?? meta.defaultBaseUrl).trim().replace(/\/+$/, ''),
    keyRequired: meta.keyRequired,
    modelRequired: meta.modelRequired,
    baseUrlRequired: meta.baseUrlRequired,
  };
}

export function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeBaseUrl(value, fallback = '') {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  return raw.replace(/\/+$/, '');
}
