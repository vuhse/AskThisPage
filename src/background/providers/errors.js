/**
 * Provider error taxonomy. The UI maps `code` to localized messages, while
 * `details` keeps a short technical excerpt for troubleshooting.
 */

import { truncateText } from './utils.js';

export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {{code?: string, status?: number, provider?: string, details?: string, retryable?: boolean, cause?: unknown}} [options]
   */
  constructor(message, options = {}) {
    super(String(message || 'Provider error'), options.cause ? { cause: options.cause } : undefined);
    this.name = 'ProviderError';
    this.code = options.code || 'UNKNOWN';
    this.status = Number(options.status) || 0;
    this.provider = options.provider || '';
    this.details = truncateText(options.details ?? '', 600);
    this.retryable = Boolean(options.retryable);
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      status: this.status,
      provider: this.provider,
      details: this.details,
      retryable: this.retryable,
    };
  }
}

export function classifyHttpStatus(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return 'AUTH';
  if (code === 402) return 'QUOTA';
  if (code === 429) return 'RATE_LIMIT';
  if (code === 404) return 'MODEL_NOT_FOUND';
  if (code === 408 || code === 504) return 'TIMEOUT';
  if (code === 413) return 'CONTEXT_LENGTH';
  if (code >= 500) return 'SERVER';
  return 'BAD_REQUEST';
}

/** Extract a concise human-readable error message from an API response. */
export function extractProviderErrorText(bodyText, json) {
  let message = '';
  if (json && typeof json === 'object') {
    const error = json.error;
    if (typeof error === 'string') {
      message = error;
    } else if (error && typeof error === 'object') {
      message = error.message || error.status || error.type || error.code || '';
    }
    if (!message) message = json.message || json.detail || json.title || '';
  }
  if (!message && typeof bodyText === 'string') message = bodyText;
  return truncateText(String(message).replace(/\s+/g, ' ').trim(), 500);
}

/** Map an HTTP error response to a ProviderError with a stable code. */
export function createHttpError({ status, bodyText = '', json = null, provider = '' }) {
  const httpStatus = Number(status) || 0;
  const details = extractProviderErrorText(bodyText, json);
  const lower = details.toLowerCase();
  let code = classifyHttpStatus(httpStatus);

  if (
    (code === 'RATE_LIMIT' || code === 'BAD_REQUEST' || code === 'AUTH') &&
    /(quota|billing|insufficient[_\s]?(quota|balance|funds)|balance|credit|exceeded your current quota)/i.test(lower)
  ) {
    code = 'QUOTA';
  }
  if (
    ['BAD_REQUEST', 'MODEL_NOT_FOUND', 'CONTEXT_LENGTH'].includes(code) &&
    /(context[_\s-]?length|context window|too many tokens|maximum context|token limit|prompt is too long|input is too long|too large|exceeds the maximum)/i.test(lower)
  ) {
    code = 'CONTEXT_LENGTH';
  }
  if (
    ['BAD_REQUEST', 'AUTH', 'CONTENT_FILTER'].includes(code) &&
    /(safety|content[_\s-]?policy|content[_\s-]?filter|blocked|moderation|harmful|refus)/i.test(lower)
  ) {
    code = 'BLOCKED';
  }
  if (httpStatus === 404 && !/(model|deployment|engine|not found)/i.test(lower)) {
    // A wrong base URL is a more likely cause than a missing model.
    code = 'BAD_REQUEST';
  }

  const retryable = ['RATE_LIMIT', 'TIMEOUT', 'SERVER'].includes(code);
  return new ProviderError(details || `HTTP ${httpStatus}`, {
    code,
    status: httpStatus,
    provider,
    details,
    retryable,
  });
}

/** Normalize exceptions thrown by fetch() into ProviderError. */
export function createNetworkError(error, provider = '', { timedOut = false, aborted = false } = {}) {
  if (aborted) {
    return new ProviderError('Request aborted by user', { code: 'ABORTED', provider, cause: error });
  }
  if (timedOut || error?.name === 'TimeoutError') {
    return new ProviderError('Request timed out', { code: 'TIMEOUT', provider, retryable: true, cause: error });
  }
  return new ProviderError('Network request failed', {
    code: 'NETWORK',
    provider,
    details: truncateText(String(error?.message || error || ''), 300),
    retryable: true,
    cause: error,
  });
}
