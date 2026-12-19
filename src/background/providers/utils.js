/**
 * Small shared helpers for provider adapters. No browser APIs are used here so
 * the adapter logic can be unit-tested with Node's built-in test runner.
 */

export const MAX_TOOL_RESULT_CHARS = 24000;
export const MAX_STEPS = 16;

export function truncateText(value, maxLength = 500, suffix = '…') {
  const text = String(value ?? '');
  if (text.length <= maxLength) return text;
  if (maxLength <= suffix.length) return text.slice(0, maxLength);
  return text.slice(0, maxLength - suffix.length) + suffix;
}

/** Join a base URL and an endpoint path without duplicate slashes. */
export function joinUrl(baseUrl, path) {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const suffix = String(path ?? '').replace(/^\/+/, '');
  return `${base}/${suffix}`;
}

/** Serialize a tool result for inclusion in a model conversation. */
export function stringifyToolResult(result) {
  if (typeof result === 'string') return truncateText(result, MAX_TOOL_RESULT_CHARS, '…[truncated]');
  try {
    const serialized = JSON.stringify(result ?? null);
    if (typeof serialized !== 'string') return String(result);
    return truncateText(serialized, MAX_TOOL_RESULT_CHARS, '…[truncated]');
  } catch {
    return truncateText(String(result), MAX_TOOL_RESULT_CHARS, '…[truncated]');
  }
}

/** Parse tool-call arguments that arrive as a JSON string or an object. */
export function parseToolArguments(rawArguments) {
  if (rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)) {
    return rawArguments;
  }
  if (typeof rawArguments !== 'string' || !rawArguments.trim()) return {};
  try {
    const parsed = JSON.parse(rawArguments);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return { value: parsed };
  } catch {
    return { _raw: truncateText(rawArguments, 500), _parse_error: true };
  }
}

export function isToolErrorResult(result) {
  if (!result || typeof result !== 'object') return false;
  return result.ok === false || Boolean(result.error);
}

export function normalizeMaxSteps(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 8;
  return Math.min(MAX_STEPS, Math.max(1, Math.round(number)));
}

export function addUsage(total, inputTokens, outputTokens) {
  const input = Number(inputTokens) || 0;
  const output = Number(outputTokens) || 0;
  if (!input && !output) return total;
  const next = total || { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  next.inputTokens += input;
  next.outputTokens += output;
  next.totalTokens = next.inputTokens + next.outputTokens;
  return next;
}

/** Normalize simple text history coming from the UI. */
export function normalizeHistory(history, limit = 12) {
  if (!Array.isArray(history)) return [];
  const cleaned = [];
  for (const item of history) {
    if (!item || typeof item !== 'object') continue;
    if (item.role !== 'user' && item.role !== 'assistant') continue;
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    if (!content) continue;
    cleaned.push({ role: item.role, content: truncateText(content, 12000, '…[truncated]') });
  }
  const safeLimit = Math.min(30, Math.max(2, Number(limit) || 12));
  return cleaned.slice(-safeLimit);
}

/** Emit the standard "model is thinking" event before each API call. */
export function emitThinking(onEvent, step, maxSteps) {
  if (typeof onEvent !== 'function') return;
  onEvent({
    type: 'status',
    phase: step === 0 ? 'thinking' : 'continuing',
    step: step + 1,
    maxSteps,
  });
}

/**
 * Shared execution of a tool call requested by a model: call executeTool,
 * normalize the result to a string for the API and return both forms.
 */
export async function runToolCall(executeTool, toolCall) {
  let result;
  try {
    result = await executeTool({
      id: toolCall.id,
      name: toolCall.name,
      arguments: toolCall.arguments && typeof toolCall.arguments === 'object' ? toolCall.arguments : {},
    });
  } catch (error) {
    result = {
      ok: false,
      error: {
        code: error?.code || 'TOOL_ERROR',
        message: String(error?.message || error || 'Tool execution failed'),
      },
    };
  }
  return {
    result,
    content: stringifyToolResult(result),
    isError: isToolErrorResult(result),
  };
}
