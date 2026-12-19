/**
 * JSON-over-HTTP helper used by every provider adapter.
 * Handles external abort signals, request timeouts and HTTP error mapping.
 */

import { REQUEST_TIMEOUT_MS } from '../../shared/constants.js';
import { ProviderError, createHttpError, createNetworkError } from './errors.js';
import { truncateText } from './utils.js';

/**
 * POST a JSON body and return the parsed JSON response.
 * @param {string} url
 * @param {{
 *   headers?: Record<string,string>,
 *   body: unknown,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   provider?: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function postJson(url, options = {}) {
  const {
    headers = {},
    body,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    provider = '',
    fetchImpl = globalThis.fetch,
  } = options;

  if (typeof fetchImpl !== 'function') {
    throw new ProviderError('fetch() is not available in this environment', { code: 'NETWORK', provider });
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  };

  let response;
  let responseText;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    responseText = await response.text();
  } catch (error) {
    cleanup();
    throw createNetworkError(error, provider, {
      timedOut,
      aborted: Boolean(signal?.aborted) && !timedOut,
    });
  }
  cleanup();

  let json = null;
  if (responseText) {
    try {
      json = JSON.parse(responseText);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    throw createHttpError({ status: response.status, bodyText: responseText, json, provider });
  }
  if (json === null || typeof json !== 'object') {
    throw new ProviderError('The API returned an invalid JSON response', {
      code: 'INVALID_RESPONSE',
      status: response.status,
      provider,
      details: truncateText(responseText, 300),
    });
  }

  return { json, status: response.status, text: responseText };
}
