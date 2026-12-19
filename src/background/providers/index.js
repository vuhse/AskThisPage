/**
 * Provider facade: validates connection config, picks the right adapter and
 * exposes a connection test for the options page.
 */

import { isHttpUrl } from '../../shared/providers.js';
import { runAnthropicTurn } from './anthropic.js';
import { ProviderError } from './errors.js';
import { runGeminiTurn } from './gemini.js';
import { runOpenAICompatibleTurn } from './openai.js';

const ADAPTERS = Object.freeze({
  'openai-compatible': runOpenAICompatibleTurn,
  anthropic: runAnthropicTurn,
  gemini: runGeminiTurn,
});

const KIND_BY_PROVIDER = Object.freeze({
  gemini: 'gemini',
  openai: 'openai-compatible',
  anthropic: 'anthropic',
  deepseek: 'openai-compatible',
  custom: 'openai-compatible',
});

function fail(code, message, provider) {
  return new ProviderError(message, { code, provider });
}

/** Check that a resolved provider config is usable before making a request. */
export function validateConnectionConfig(config) {
  const provider = config?.provider || config?.id || '';
  const kind = config?.kind || KIND_BY_PROVIDER[provider];
  const keyRequired = config?.keyRequired !== false;
  const modelRequired = config?.modelRequired !== false;
  const baseUrlRequired = config?.baseUrlRequired === true;
  const apiKey = String(config?.apiKey ?? '').trim();
  const model = String(config?.model ?? '').trim();
  const baseUrl = String(config?.baseUrl ?? '').trim().replace(/\/+$/, '');

  if (!ADAPTERS[kind]) throw fail('UNKNOWN_PROVIDER', `Unsupported provider kind: ${String(kind)}`, provider);
  if (keyRequired && !apiKey) throw fail('MISSING_API_KEY', `Missing API key for ${provider || 'provider'}`, provider);
  if (modelRequired && !model) throw fail('MISSING_MODEL', `Missing model for ${provider || 'provider'}`, provider);
  if (baseUrlRequired && !baseUrl) throw fail('MISSING_BASE_URL', 'Missing API base URL', provider);
  if (baseUrl && !isHttpUrl(baseUrl)) {
    throw fail('INVALID_BASE_URL', 'The API base URL must start with http:// or https://', provider);
  }

  return {
    provider,
    kind,
    apiKey,
    model,
    baseUrl,
    keyRequired,
    modelRequired,
    baseUrlRequired,
  };
}

/**
 * Run one assistant turn against the configured provider.
 * @param {object} params
 * @param {object} params.config Resolved provider config (see getProviderConfig).
 */
export async function runProviderTurn(params = {}) {
  const config = validateConnectionConfig(params.config);
  const adapter = ADAPTERS[config.kind];
  return adapter({
    provider: config.provider || config.kind,
    apiKey: config.apiKey,
    model: config.model,
    baseUrl: config.baseUrl,
    system: params.system || '',
    messages: params.messages || [],
    tools: params.tools || [],
    executeTool: params.executeTool,
    maxSteps: params.maxSteps,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
    onEvent: params.onEvent,
    timeoutMs: params.timeoutMs,
  });
}

/**
 * Send a tiny prompt to verify the API key, model and base URL.
 * @returns {Promise<{ok: true, text: string, provider: string, model: string, latencyMs: number, steps: number}>}
 */
export async function testProviderConnection({ config, fetchImpl, timeoutMs, now = () => Date.now() } = {}) {
  const startedAt = now();
  const result = await runProviderTurn({
    config,
    system: 'You are a connection test. Reply with the single word OK.',
    messages: [{ role: 'user', content: 'ping' }],
    tools: [],
    maxSteps: 1,
    fetchImpl,
    timeoutMs,
  });
  return {
    ok: true,
    text: String(result.text || '').trim(),
    provider: config?.provider || config?.id || '',
    model: config?.model || '',
    latencyMs: Math.max(0, now() - startedAt),
    steps: result.steps,
  };
}

export { ProviderError };
