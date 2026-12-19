/**
 * Anthropic Messages API adapter (Claude).
 * Converts the unified conversation format into Anthropic content blocks.
 */

import { extractProviderErrorText, ProviderError } from './errors.js';
import { postJson } from './http.js';
import {
  addUsage,
  emitThinking,
  joinUrl,
  normalizeMaxSteps,
  runToolCall,
  stringifyToolResult,
  truncateText,
} from './utils.js';

const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_MAX_TOKENS = 8192;

/** Convert unified messages into Anthropic's alternating role + block format. */
export function buildAnthropicMessages(messages = []) {
  const result = [];
  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = result[result.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
    } else {
      result.push({ role, content: [...blocks] });
    }
  };

  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'user') {
      const text = String(message.content ?? '');
      if (text) push('user', [{ type: 'text', text }]);
    } else if (message.role === 'assistant') {
      const blocks = [];
      if (message.content) blocks.push({ type: 'text', text: String(message.content) });
      if (Array.isArray(message.toolCalls)) {
        for (const call of message.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: call.arguments && typeof call.arguments === 'object' ? call.arguments : {},
          });
        }
      }
      push('assistant', blocks);
    } else if (message.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: message.toolCallId || message.tool_call_id || '',
        content: stringifyToolResult(message.content),
      };
      if (message.isError === true) block.is_error = true;
      push('user', [block]);
    }
  }
  return result;
}

export function buildAnthropicRequestBody({ model, system, messages, tools, includeTools = true }) {
  const body = {
    model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    messages: buildAnthropicMessages(messages),
  };
  if (system) body.system = String(system);
  if (includeTools && Array.isArray(tools) && tools.length) {
    body.tools = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
    body.tool_choice = { type: 'auto' };
  }
  return body;
}

export function parseAnthropicResponse(json, { provider = 'anthropic' } = {}) {
  if (!json || !Array.isArray(json.content)) {
    const details = extractProviderErrorText('', json);
    throw new ProviderError(details || 'The API response contains no content blocks', {
      code: 'INVALID_RESPONSE',
      provider,
      details: truncateText(details, 400),
    });
  }

  let text = '';
  const toolCalls = [];
  for (const block of json.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      text += block.text;
    } else if (block.type === 'tool_use' && block.name) {
      toolCalls.push({
        id: block.id || `toolu_${toolCalls.length}`,
        name: block.name,
        arguments: block.input && typeof block.input === 'object' ? block.input : {},
      });
    }
  }

  if (json.stop_reason === 'refusal' && !text && !toolCalls.length) {
    throw new ProviderError('The model refused to answer', { code: 'BLOCKED', provider });
  }

  const usage = json.usage
    ? {
        inputTokens: Number(json.usage.input_tokens) || 0,
        outputTokens: Number(json.usage.output_tokens) || 0,
      }
    : null;

  return {
    text,
    toolCalls,
    finishReason: json.stop_reason || '',
    usage,
  };
}

function anthropicMessagesUrl(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (/\/v1$/i.test(base)) return joinUrl(base, '/messages');
  return joinUrl(base, '/v1/messages');
}

export async function runAnthropicTurn({
  provider = 'anthropic',
  apiKey = '',
  model,
  baseUrl,
  system = '',
  messages = [],
  tools = [],
  executeTool,
  maxSteps = 8,
  signal,
  fetchImpl,
  onEvent,
  timeoutMs,
}) {
  const safeMaxSteps = normalizeMaxSteps(maxSteps);
  const conversation = Array.isArray(messages) ? messages.map((message) => ({ ...message })) : [];
  const url = anthropicMessagesUrl(baseUrl);
  const headers = {
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_VERSION,
    // Required by Anthropic when requests do not go through a backend proxy.
    'anthropic-dangerous-direct-browser-access': 'true',
  };

  let totalUsage = null;
  let lastText = '';
  let lastFinishReason = '';

  for (let step = 0; step < safeMaxSteps; step += 1) {
    emitThinking(onEvent, step, safeMaxSteps);
    const includeTools = Array.isArray(tools) && tools.length > 0 && step < safeMaxSteps - 1;
    const body = buildAnthropicRequestBody({ model, system, messages: conversation, tools, includeTools });
    const { json } = await postJson(url, {
      headers,
      body,
      signal,
      timeoutMs,
      provider,
      fetchImpl,
    });
    const parsed = parseAnthropicResponse(json, { provider });
    totalUsage = addUsage(totalUsage, parsed.usage?.inputTokens, parsed.usage?.outputTokens);
    lastText = parsed.text;
    lastFinishReason = parsed.finishReason;

    if (!parsed.toolCalls.length || !includeTools) {
      return { text: parsed.text, steps: step + 1, usage: totalUsage, finishReason: lastFinishReason };
    }

    conversation.push({ role: 'assistant', content: parsed.text, toolCalls: parsed.toolCalls });
    for (const toolCall of parsed.toolCalls) {
      if (typeof executeTool !== 'function') {
        throw new ProviderError('Tool execution is not available', { code: 'TOOL_ERROR', provider });
      }
      const { content, isError } = await runToolCall(executeTool, toolCall);
      conversation.push({
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content,
        isError,
      });
    }
  }

  return { text: lastText, steps: safeMaxSteps, usage: totalUsage, finishReason: lastFinishReason };
}
