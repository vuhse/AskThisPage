/**
 * Google Gemini generateContent adapter.
 * Converts unified messages into Gemini contents/parts and functionDeclarations.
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

const SAFETY_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);

function parseToolResultForGemini(content) {
  if (content && typeof content === 'object') return content;
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through to wrapping the raw string.
    }
  }
  return { result: stringifyToolResult(content) };
}

/** Convert unified messages into Gemini `contents` (user/model roles). */
export function buildGeminiContents(messages = []) {
  const contents = [];
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };

  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'user') {
      const text = String(message.content ?? '');
      if (text) push('user', [{ text }]);
    } else if (message.role === 'assistant') {
      const parts = [];
      if (message.content) parts.push({ text: String(message.content) });
      if (Array.isArray(message.toolCalls)) {
        for (const call of message.toolCalls) {
          parts.push({
            functionCall: {
              name: call.name,
              args: call.arguments && typeof call.arguments === 'object' ? call.arguments : {},
            },
          });
        }
      }
      push('model', parts);
    } else if (message.role === 'tool') {
      push('user', [
        {
          functionResponse: {
            name: message.name || message.toolName || 'tool',
            response: { result: parseToolResultForGemini(message.content) },
          },
        },
      ]);
    }
  }
  return contents;
}

export function buildGeminiRequestBody({ system, messages, tools, includeTools = true }) {
  const body = { contents: buildGeminiContents(messages) };
  if (system) body.systemInstruction = { parts: [{ text: String(system) }] };
  if (includeTools && Array.isArray(tools) && tools.length) {
    body.tools = [
      {
        functionDeclarations: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })),
      },
    ];
  }
  return body;
}

export function parseGeminiResponse(json, { provider = 'gemini', step = 0 } = {}) {
  if (json?.promptFeedback?.blockReason) {
    throw new ProviderError(`Prompt blocked: ${json.promptFeedback.blockReason}`, {
      code: 'BLOCKED',
      provider,
      details: String(json.promptFeedback.blockReason),
    });
  }

  const candidate = json?.candidates?.[0];
  if (!candidate || !candidate.content) {
    const details = extractProviderErrorText('', json);
    throw new ProviderError(details || 'The API response contains no candidates', {
      code: 'INVALID_RESPONSE',
      provider,
      details: truncateText(details, 400),
    });
  }

  const parts = Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
  let text = '';
  const toolCalls = [];
  parts.forEach((part, index) => {
    if (!part || typeof part !== 'object') return;
    if (typeof part.text === 'string' && part.thought !== true) text += part.text;
    if (part.functionCall && typeof part.functionCall.name === 'string' && part.functionCall.name) {
      toolCalls.push({
        id: `gemini_${step}_${index}`,
        name: part.functionCall.name,
        arguments:
          part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
      });
    }
  });

  const finishReason = candidate.finishReason || '';
  if (SAFETY_FINISH_REASONS.has(finishReason) && !text && !toolCalls.length) {
    throw new ProviderError(`Response blocked: ${finishReason}`, {
      code: 'BLOCKED',
      provider,
      details: finishReason,
    });
  }

  const meta = json.usageMetadata;
  const usage = meta
    ? {
        inputTokens: Number(meta.promptTokenCount) || 0,
        outputTokens: Number(meta.candidatesTokenCount) || 0,
      }
    : null;

  return { text, toolCalls, finishReason, usage };
}

function geminiGenerateUrl(baseUrl, model) {
  const cleanModel = String(model || '').replace(/^models\//, '').replace(/^\/+/, '');
  return joinUrl(baseUrl, `/models/${encodeURIComponent(cleanModel)}:generateContent`);
}

export async function runGeminiTurn({
  provider = 'gemini',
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
  const url = geminiGenerateUrl(baseUrl, model);
  const headers = { 'x-goog-api-key': apiKey };

  let totalUsage = null;
  let lastText = '';
  let lastFinishReason = '';

  for (let step = 0; step < safeMaxSteps; step += 1) {
    emitThinking(onEvent, step, safeMaxSteps);
    const includeTools = Array.isArray(tools) && tools.length > 0 && step < safeMaxSteps - 1;
    const body = buildGeminiRequestBody({ system, messages: conversation, tools, includeTools });
    const { json } = await postJson(url, {
      headers,
      body,
      signal,
      timeoutMs,
      provider,
      fetchImpl,
    });
    const parsed = parseGeminiResponse(json, { provider, step });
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
