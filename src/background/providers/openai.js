/**
 * OpenAI-compatible Chat Completions adapter.
 * Used by OpenAI, DeepSeek and any custom OpenAI-compatible endpoint.
 */

import { extractProviderErrorText, ProviderError } from './errors.js';
import { postJson } from './http.js';
import {
  addUsage,
  emitThinking,
  joinUrl,
  normalizeMaxSteps,
  parseToolArguments,
  runToolCall,
  truncateText,
} from './utils.js';

/** Convert unified messages into OpenAI Chat Completions messages. */
export function buildOpenAIMessages(system, messages = []) {
  const output = [];
  if (system) output.push({ role: 'system', content: String(system) });

  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'user') {
      output.push({ role: 'user', content: String(message.content ?? '') });
    } else if (message.role === 'assistant') {
      const entry = { role: 'assistant', content: message.content ? String(message.content) : null };
      if (Array.isArray(message.toolCalls) && message.toolCalls.length) {
        entry.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments ?? {}),
          },
        }));
      }
      output.push(entry);
    } else if (message.role === 'tool') {
      output.push({
        role: 'tool',
        tool_call_id: message.toolCallId || message.tool_call_id || '',
        content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? null),
      });
    }
  }
  return output;
}

export function buildOpenAIRequestBody({ model, system, messages, tools, includeTools = true }) {
  const body = {
    model,
    messages: buildOpenAIMessages(system, messages),
  };
  if (includeTools && Array.isArray(tools) && tools.length) {
    body.tools = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    body.tool_choice = 'auto';
  }
  return body;
}

export function parseOpenAIResponse(json, { provider = '', step = 0 } = {}) {
  const choice = json?.choices?.[0];
  if (!choice || !choice.message) {
    const details = extractProviderErrorText('', json);
    throw new ProviderError(details || 'The API response contains no choices', {
      code: 'INVALID_RESPONSE',
      provider,
      details: truncateText(details, 400),
    });
  }

  const message = choice.message;
  let text = '';
  if (typeof message.content === 'string') {
    text = message.content;
  } else if (Array.isArray(message.content)) {
    text = message.content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }

  const toolCalls = [];
  if (Array.isArray(message.tool_calls)) {
    message.tool_calls.forEach((call, index) => {
      const name = call?.function?.name || call?.name || '';
      if (!name) return;
      toolCalls.push({
        id: call.id || `call_${step}_${index}`,
        name,
        arguments: parseToolArguments(call?.function?.arguments ?? call?.arguments),
      });
    });
  }

  const usage = json.usage
    ? {
        inputTokens: Number(json.usage.prompt_tokens) || 0,
        outputTokens: Number(json.usage.completion_tokens) || 0,
      }
    : null;

  return {
    text,
    toolCalls,
    finishReason: choice.finish_reason || '',
    usage,
  };
}

/**
 * Run one user turn with an OpenAI-compatible model, executing requested tools
 * and feeding their results back until a final text answer is produced.
 */
export async function runOpenAICompatibleTurn({
  provider = 'openai',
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
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const url = joinUrl(baseUrl, '/chat/completions');

  let totalUsage = null;
  let lastText = '';
  let lastFinishReason = '';

  for (let step = 0; step < safeMaxSteps; step += 1) {
    emitThinking(onEvent, step, safeMaxSteps);
    const includeTools = Array.isArray(tools) && tools.length > 0 && step < safeMaxSteps - 1;
    const body = buildOpenAIRequestBody({ model, system, messages: conversation, tools, includeTools });
    const { json } = await postJson(url, {
      headers,
      body,
      signal,
      timeoutMs,
      provider,
      fetchImpl,
    });
    const parsed = parseOpenAIResponse(json, { provider, step });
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
