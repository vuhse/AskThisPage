import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addUsage,
  emitThinking,
  isToolErrorResult,
  joinUrl,
  normalizeHistory,
  normalizeMaxSteps,
  parseToolArguments,
  runToolCall,
  stringifyToolResult,
  truncateText,
  MAX_TOOL_RESULT_CHARS,
} from '../../src/background/providers/utils.js';
import {
  ProviderError,
  classifyHttpStatus,
  createHttpError,
  createNetworkError,
  extractProviderErrorText,
} from '../../src/background/providers/errors.js';
import { postJson } from '../../src/background/providers/http.js';
import {
  buildOpenAIMessages,
  buildOpenAIRequestBody,
  parseOpenAIResponse,
  runOpenAICompatibleTurn,
} from '../../src/background/providers/openai.js';
import {
  buildAnthropicMessages,
  buildAnthropicRequestBody,
  parseAnthropicResponse,
  runAnthropicTurn,
} from '../../src/background/providers/anthropic.js';
import {
  buildGeminiContents,
  buildGeminiRequestBody,
  parseGeminiResponse,
  runGeminiTurn,
} from '../../src/background/providers/gemini.js';
import {
  runProviderTurn,
  testProviderConnection,
  validateConnectionConfig,
} from '../../src/background/providers/index.js';

function fakeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

function fakeFetchSequence(responses, calls = []) {
  return async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(url, init);
    return next;
  };
}

const SAMPLE_TOOLS = [
  {
    name: 'find_on_page',
    description: 'Find text on the page.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
];

// ---------------------------------------------------------------------------
// utils
// ---------------------------------------------------------------------------

test('truncateText shortens long strings and keeps short ones intact', () => {
  assert.equal(truncateText('hello', 10), 'hello');
  assert.equal(truncateText('hello world', 8), 'hello w…');
  assert.equal(truncateText('hello world', 5), 'hell…');
  assert.equal(truncateText('hello', 2), 'h…');
  assert.equal(truncateText('hello', 1), 'h');
  assert.equal(truncateText(null, 10), '');
  const custom = truncateText('abcdefghij', 8, '...');
  assert.equal(custom, 'abcde...');
  assert.equal(custom.length, 8);
});

test('joinUrl removes duplicate slashes around the joined parts', () => {
  assert.equal(joinUrl('https://api.test/v1/', '/chat/completions'), 'https://api.test/v1/chat/completions');
  assert.equal(joinUrl('https://api.test/v1', 'chat'), 'https://api.test/v1/chat');
  assert.equal(joinUrl('https://api.test/', '/'), 'https://api.test/');
});

test('stringifyToolResult serializes values and truncates oversized results', () => {
  assert.equal(stringifyToolResult({ a: 1 }), '{"a":1}');
  assert.equal(stringifyToolResult('text'), 'text');
  assert.equal(stringifyToolResult(null), 'null');
  const big = stringifyToolResult('x'.repeat(MAX_TOOL_RESULT_CHARS + 100));
  assert.ok(big.length <= MAX_TOOL_RESULT_CHARS);
  assert.ok(big.endsWith('…[truncated]'));
  const circular = {};
  circular.self = circular;
  const fallback = stringifyToolResult(circular);
  assert.ok(fallback.includes('[object Object]'));
});

test('parseToolArguments accepts objects, JSON strings and falls back safely', () => {
  assert.deepEqual(parseToolArguments({ query: 'x' }), { query: 'x' });
  assert.deepEqual(parseToolArguments('{"query":"x"}'), { query: 'x' });
  assert.deepEqual(parseToolArguments('[1,2]'), { value: [1, 2] });
  assert.deepEqual(parseToolArguments(''), {});
  assert.deepEqual(parseToolArguments(null), {});
  const broken = parseToolArguments('{oops');
  assert.equal(broken._parse_error, true);
  assert.equal(broken._raw, '{oops');
});

test('isToolErrorResult detects failed tool results', () => {
  assert.equal(isToolErrorResult({ ok: false }), true);
  assert.equal(isToolErrorResult({ error: { code: 'X' } }), true);
  assert.equal(isToolErrorResult({ ok: true }), false);
  assert.equal(isToolErrorResult(null), false);
  assert.equal(isToolErrorResult('text'), false);
});

test('normalizeMaxSteps clamps to the supported range', () => {
  assert.equal(normalizeMaxSteps(3), 3);
  assert.equal(normalizeMaxSteps(0), 1);
  assert.equal(normalizeMaxSteps(999), 16);
  assert.equal(normalizeMaxSteps('4.6'), 5);
  assert.equal(normalizeMaxSteps('nope'), 8);
  assert.equal(normalizeMaxSteps(undefined), 8);
});

test('addUsage accumulates token counts', () => {
  assert.equal(addUsage(null, 0, 0), null);
  const one = addUsage(null, 10, 5);
  assert.deepEqual(one, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  const two = addUsage(one, 3, 2);
  assert.equal(two, one);
  assert.deepEqual(two, { inputTokens: 13, outputTokens: 7, totalTokens: 20 });
});

test('normalizeHistory filters invalid entries and trims to the limit', () => {
  const history = [
    null,
    { role: 'system', content: 'ignored' },
    { role: 'user', content: '  first  ' },
    { role: 'assistant', content: '' },
    { role: 'assistant', content: 'second' },
    { role: 'user', content: 'third' },
    { role: 'user', content: 42 },
    { role: 'user', content: 'fourth' },
  ];
  const limited = normalizeHistory(history, 2);
  assert.deepEqual(limited, [
    { role: 'user', content: 'third' },
    { role: 'user', content: 'fourth' },
  ]);
  assert.deepEqual(normalizeHistory('nope'), []);
  assert.deepEqual(normalizeHistory([{ role: 'user', content: 'x'.repeat(13000) }])[0].content.length, 12000);
  assert.equal(normalizeHistory(history, 1).length, 2);
  assert.equal(normalizeHistory(history, 500).length, 4);
});

test('emitThinking emits thinking and continuing status events', () => {
  const events = [];
  emitThinking((event) => events.push(event), 0, 4);
  emitThinking((event) => events.push(event), 1, 4);
  emitThinking(null, 2, 4);
  assert.deepEqual(events, [
    { type: 'status', phase: 'thinking', step: 1, maxSteps: 4 },
    { type: 'status', phase: 'continuing', step: 2, maxSteps: 4 },
  ]);
});

test('runToolCall normalizes arguments, results and thrown errors', async () => {
  const seen = [];
  const record = async (call) => {
    seen.push(call);
    return { ok: true, count: 2 };
  };
  const ok = await runToolCall(record, { id: 't1', name: 'find_on_page', arguments: { query: 'x' } });
  assert.deepEqual(seen, [{ id: 't1', name: 'find_on_page', arguments: { query: 'x' } }]);
  assert.deepEqual(ok.result, { ok: true, count: 2 });
  assert.equal(ok.content, '{"ok":true,"count":2}');
  assert.equal(ok.isError, false);

  const failed = await runToolCall(
    async (call) => {
      seen.push(call);
      return { ok: false, error: { code: 'NOPE' } };
    },
    { id: 't2', name: 'click_element', arguments: 'not-an-object' },
  );
  assert.equal(failed.isError, true);
  assert.deepEqual(failed.result, { ok: false, error: { code: 'NOPE' } });
  assert.deepEqual(seen[1], { id: 't2', name: 'click_element', arguments: {} });

  const denied = await runToolCall(async () => ({ ok: false, error: { code: 'NOPE' } }), {
    id: 't4',
    name: 'click_element',
    arguments: {},
  });
  assert.equal(denied.isError, true);
  assert.equal(denied.content, '{"ok":false,"error":{"code":"NOPE"}}');

  const thrown = await runToolCall(async () => {
    throw Object.assign(new Error('boom'), { code: 'TOOL_FAIL' });
  }, { id: 't3', name: 'scroll_page', arguments: {} });
  assert.equal(thrown.isError, true);
  assert.deepEqual(thrown.result, { ok: false, error: { code: 'TOOL_FAIL', message: 'boom' } });

  const thrownPlain = await runToolCall(async () => {
    throw new Error('plain');
  }, { id: 't5', name: 'scroll_page', arguments: {} });
  assert.deepEqual(thrownPlain.result, { ok: false, error: { code: 'TOOL_ERROR', message: 'plain' } });
});

// ---------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------

test('classifyHttpStatus maps status codes to stable error codes', () => {
  assert.equal(classifyHttpStatus(401), 'AUTH');
  assert.equal(classifyHttpStatus(403), 'AUTH');
  assert.equal(classifyHttpStatus(402), 'QUOTA');
  assert.equal(classifyHttpStatus(429), 'RATE_LIMIT');
  assert.equal(classifyHttpStatus(404), 'MODEL_NOT_FOUND');
  assert.equal(classifyHttpStatus(408), 'TIMEOUT');
  assert.equal(classifyHttpStatus(504), 'TIMEOUT');
  assert.equal(classifyHttpStatus(413), 'CONTEXT_LENGTH');
  assert.equal(classifyHttpStatus(500), 'SERVER');
  assert.equal(classifyHttpStatus(503), 'SERVER');
  assert.equal(classifyHttpStatus(400), 'BAD_REQUEST');
  assert.equal(classifyHttpStatus(0), 'BAD_REQUEST');
});

test('extractProviderErrorText handles common provider error shapes', () => {
  assert.equal(extractProviderErrorText('', { error: { message: 'Bad key' } }), 'Bad key');
  assert.equal(extractProviderErrorText('', { error: 'Flat error' }), 'Flat error');
  assert.equal(extractProviderErrorText('', { message: 'Top level' }), 'Top level');
  assert.equal(extractProviderErrorText('raw   body\n', null), 'raw body');
  assert.equal(extractProviderErrorText('', { error: { code: 'E' } }), 'E');
});

test('createHttpError refines error codes from the response body', () => {
  const auth = createHttpError({ status: 401, bodyText: '{"error":{"message":"Invalid API key"}}', json: { error: { message: 'Invalid API key' } }, provider: 'openai' });
  assert.equal(auth.code, 'AUTH');
  assert.equal(auth.status, 401);
  assert.equal(auth.provider, 'openai');
  assert.equal(auth.retryable, false);
  assert.equal(auth.details, 'Invalid API key');

  const rate = createHttpError({ status: 429, bodyText: 'slow down', provider: 'openai' });
  assert.equal(rate.code, 'RATE_LIMIT');
  assert.equal(rate.retryable, true);

  const quota = createHttpError({
    status: 429,
    bodyText: 'You exceeded your current quota, please check your billing',
    provider: 'openai',
  });
  assert.equal(quota.code, 'QUOTA');

  const context = createHttpError({
    status: 400,
    bodyText: 'This model maximum context length is 8192 tokens',
    provider: 'openai',
  });
  assert.equal(context.code, 'CONTEXT_LENGTH');

  const blocked = createHttpError({
    status: 400,
    bodyText: 'The response was blocked by content policy',
    provider: 'gemini',
  });
  assert.equal(blocked.code, 'BLOCKED');

  const generic404 = createHttpError({ status: 404, bodyText: 'Cannot POST /v1/chat/completions', provider: 'openai' });
  assert.equal(generic404.code, 'BAD_REQUEST');

  const model404 = createHttpError({ status: 404, bodyText: 'The model gpt-9 does not exist', provider: 'openai' });
  assert.equal(model404.code, 'MODEL_NOT_FOUND');

  const server = createHttpError({ status: 502, bodyText: 'Bad gateway', provider: 'anthropic' });
  assert.equal(server.code, 'SERVER');
  assert.equal(server.retryable, true);
});

test('createNetworkError classifies abort, timeout and network failures', () => {
  const aborted = createNetworkError(new Error('stop'), 'openai', { aborted: true });
  assert.equal(aborted.code, 'ABORTED');
  assert.equal(aborted.retryable, false);

  const timedOut = createNetworkError(new Error('slow'), 'openai', { timedOut: true });
  assert.equal(timedOut.code, 'TIMEOUT');
  assert.equal(timedOut.retryable, true);

  const namedTimeout = createNetworkError({ name: 'TimeoutError', message: 'x' }, 'gemini');
  assert.equal(namedTimeout.code, 'TIMEOUT');

  const network = createNetworkError(new TypeError('Failed to fetch'), 'deepseek');
  assert.equal(network.code, 'NETWORK');
  assert.equal(network.details, 'Failed to fetch');
  assert.equal(network.retryable, true);
});

test('ProviderError serializes its fields and truncates details', () => {
  const error = new ProviderError('boom', {
    code: 'SERVER',
    status: 500,
    provider: 'openai',
    details: 'd'.repeat(1000),
    retryable: true,
  });
  assert.equal(error.name, 'ProviderError');
  assert.equal(error.code, 'SERVER');
  assert.equal(error.details.length, 600);
  const json = error.toJSON();
  assert.deepEqual(Object.keys(json).sort(), ['code', 'details', 'message', 'name', 'provider', 'retryable', 'status']);
  assert.equal(json.message, 'boom');
  assert.equal(json.status, 500);
  assert.equal(json.retryable, true);
});

// ---------------------------------------------------------------------------
// http
// ---------------------------------------------------------------------------

test('postJson sends JSON, merges headers and returns parsed response', async () => {
  const calls = [];
  const fetchImpl = fakeFetchSequence([fakeResponse({ choices: [{ message: { content: 'hi' } }] })], calls);
  const result = await postJson('https://api.test/v1/chat', {
    headers: { Authorization: 'Bearer key' },
    body: { model: 'm', messages: [] },
    provider: 'openai',
    fetchImpl,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.test/v1/chat');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer key');
  assert.deepEqual(calls[0].body, { model: 'm', messages: [] });
  assert.deepEqual(result.json, { choices: [{ message: { content: 'hi' } }] });
  assert.equal(result.status, 200);
});

test('postJson maps HTTP failures to ProviderError', async () => {
  const fetchImpl = fakeFetchSequence([
    fakeResponse({ error: { message: 'Invalid API key' } }, 401),
  ]);
  await assert.rejects(
    postJson('https://api.test', { body: {}, provider: 'openai', fetchImpl }),
    (error) => error instanceof ProviderError && error.code === 'AUTH' && error.status === 401 && error.provider === 'openai',
  );
});

test('postJson rejects non-JSON success bodies as INVALID_RESPONSE', async () => {
  const fetchImpl = fakeFetchSequence([fakeResponse('<html>oops</html>', 200)]);
  await assert.rejects(
    postJson('https://api.test', { body: {}, provider: 'openai', fetchImpl }),
    (error) => error.code === 'INVALID_RESPONSE' && error.status === 200,
  );
});

test('postJson requires a usable fetch implementation', async () => {
  await assert.rejects(
    postJson('https://api.test', { body: {}, provider: 'openai', fetchImpl: null }),
    (error) => error.code === 'NETWORK',
  );
});

test('postJson converts network exceptions to NETWORK errors', async () => {
  const fetchImpl = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    postJson('https://api.test', { body: {}, provider: 'gemini', fetchImpl }),
    (error) => error.code === 'NETWORK' && error.provider === 'gemini' && error.retryable === true,
  );
});

test('postJson respects external abort signals', async () => {
  let abortedSignalSeen = false;
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      const fail = () => {
        abortedSignalSeen = Boolean(init.signal?.aborted);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      };
      if (init.signal?.aborted) fail();
      else init.signal?.addEventListener('abort', fail, { once: true });
    });

  const controller = new AbortController();
  const promise = postJson('https://api.test', { body: {}, provider: 'openai', signal: controller.signal, fetchImpl });
  controller.abort();
  await assert.rejects(promise, (error) => error.code === 'ABORTED' && error.provider === 'openai');
  assert.equal(abortedSignalSeen, true);

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    postJson('https://api.test', { body: {}, provider: 'openai', signal: preAborted.signal, fetchImpl }),
    (error) => error.code === 'ABORTED',
  );
});

test('postJson times out slow requests as TIMEOUT', async () => {
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal?.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })),
        { once: true },
      );
    });
  await assert.rejects(
    postJson('https://api.test', { body: {}, provider: 'openai', timeoutMs: 15, fetchImpl }),
    (error) => error.code === 'TIMEOUT' && error.retryable === true,
  );
});

// ---------------------------------------------------------------------------
// OpenAI-compatible adapter
// ---------------------------------------------------------------------------

test('buildOpenAIMessages converts unified messages', () => {
  const messages = buildOpenAIMessages('system prompt', [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'thinking', toolCalls: [{ id: 'call_1', name: 'find_on_page', arguments: { query: 'x' } }] },
    { role: 'tool', toolCallId: 'call_1', content: '{"ok":true}' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'call_2', name: 'scroll_page', arguments: {} }] },
    { role: 'tool', toolCallId: 'call_2', content: { ok: true } },
    { role: 'unknown', content: 'ignored' },
  ]);
  assert.deepEqual(messages, [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'hello' },
    {
      role: 'assistant',
      content: 'thinking',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'find_on_page', arguments: '{"query":"x"}' } }],
    },
    { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'scroll_page', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'call_2', content: '{"ok":true}' },
  ]);
  assert.deepEqual(buildOpenAIMessages('', [{ role: 'user', content: 'x' }]), [{ role: 'user', content: 'x' }]);
});

test('buildOpenAIRequestBody includes tool definitions only when available', () => {
  const withTools = buildOpenAIRequestBody({ model: 'm', system: 's', messages: [], tools: SAMPLE_TOOLS });
  assert.equal(withTools.model, 'm');
  assert.equal(withTools.tool_choice, 'auto');
  assert.deepEqual(withTools.tools, [
    {
      type: 'function',
      function: { name: 'find_on_page', description: 'Find text on the page.', parameters: SAMPLE_TOOLS[0].parameters },
    },
  ]);
  const withoutTools = buildOpenAIRequestBody({ model: 'm', system: 's', messages: [], tools: SAMPLE_TOOLS, includeTools: false });
  assert.equal('tools' in withoutTools, false);
  assert.equal('tool_choice' in withoutTools, false);
  const emptyTools = buildOpenAIRequestBody({ model: 'm', messages: [], tools: [] });
  assert.equal('tools' in emptyTools, false);
});

test('parseOpenAIResponse handles text, content parts, tool calls and usage', () => {
  const parsed = parseOpenAIResponse(
    {
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'Let me check.',
            tool_calls: [
              { id: 'call_a', function: { name: 'find_on_page', arguments: '{"query":"price"}' } },
              { function: { name: 'scroll_page', arguments: {} } },
              { id: 'call_bad', function: { arguments: '{}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 },
    },
    { provider: 'openai', step: 2 },
  );
  assert.equal(parsed.text, 'Let me check.');
  assert.deepEqual(parsed.toolCalls, [
    { id: 'call_a', name: 'find_on_page', arguments: { query: 'price' } },
    { id: 'call_2_1', name: 'scroll_page', arguments: {} },
  ]);
  assert.equal(parsed.finishReason, 'tool_calls');
  assert.deepEqual(parsed.usage, { inputTokens: 11, outputTokens: 7 });

  const parts = parseOpenAIResponse({
    choices: [{ message: { content: [{ text: 'a' }, 'b', { text: 'c' }] }, finish_reason: 'stop' }],
  });
  assert.equal(parts.text, 'abc');
  assert.deepEqual(parts.toolCalls, []);
  assert.equal(parts.usage, null);
});

test('parseOpenAIResponse throws INVALID_RESPONSE without choices', () => {
  assert.throws(
    () => parseOpenAIResponse({ error: { message: 'oops' } }, { provider: 'openai' }),
    (error) => error instanceof ProviderError && error.code === 'INVALID_RESPONSE' && error.provider === 'openai',
  );
});

test('runOpenAICompatibleTurn executes tools and returns the final answer', async () => {
  const calls = [];
  const fetchImpl = fakeFetchSequence(
    [
      fakeResponse({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: '',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'find_on_page', arguments: '{"query":"widget"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
      fakeResponse({
        choices: [{ finish_reason: 'stop', message: { content: 'Found 3 matches.' } }],
        usage: { prompt_tokens: 20, completion_tokens: 5 },
      }),
    ],
    calls,
  );
  const executed = [];
  const events = [];
  const result = await runOpenAICompatibleTurn({
    provider: 'openai',
    apiKey: 'sk-test',
    model: 'gpt-test',
    baseUrl: 'https://api.openai.test/v1/',
    system: 'system',
    messages: [{ role: 'user', content: 'Where is the widget?' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 4,
    fetchImpl,
    onEvent: (event) => events.push(event),
    executeTool: async (call) => {
      executed.push(call);
      return { ok: true, count: 3 };
    },
  });

  assert.deepEqual(result, {
    text: 'Found 3 matches.',
    steps: 2,
    usage: { inputTokens: 30, outputTokens: 7, totalTokens: 37 },
    finishReason: 'stop',
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.openai.test/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test');
  assert.equal(calls[0].body.messages.length, 2);
  assert.equal(calls[0].body.tools.length, 1);
  assert.equal(calls[1].body.messages.length, 4);
  assert.equal(calls[1].body.messages[2].role, 'assistant');
  assert.equal(calls[1].body.messages[2].tool_calls[0].function.name, 'find_on_page');
  assert.deepEqual(calls[1].body.messages[3], {
    role: 'tool',
    tool_call_id: 'call_1',
    content: '{"ok":true,"count":3}',
  });
  assert.deepEqual(executed, [{ id: 'call_1', name: 'find_on_page', arguments: { query: 'widget' } }]);
  assert.deepEqual(events, [
    { type: 'status', phase: 'thinking', step: 1, maxSteps: 4 },
    { type: 'status', phase: 'continuing', step: 2, maxSteps: 4 },
  ]);
});

test('runOpenAICompatibleTurn omits tools on the last allowed step and omits empty auth', async () => {
  const calls = [];
  const fetchImpl = fakeFetchSequence(
    [
      fakeResponse({
        choices: [
          {
            message: {
              content: 'final',
              tool_calls: [{ id: 'ignored', function: { name: 'find_on_page', arguments: '{"query":"x"}' } }],
            },
          },
        ],
      }),
    ],
    calls,
  );
  const result = await runOpenAICompatibleTurn({
    provider: 'deepseek',
    apiKey: '',
    model: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.test',
    messages: [{ role: 'user', content: 'hi' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 1,
    fetchImpl,
    executeTool: async () => {
      throw new Error('should not run');
    },
  });
  assert.equal(result.text, 'final');
  assert.equal(calls[0].body.tools, undefined);
  assert.equal('Authorization' in calls[0].init.headers, false);
});

test('runOpenAICompatibleTurn propagates API errors', async () => {
  const fetchImpl = fakeFetchSequence([fakeResponse({ error: { message: 'Invalid API key' } }, 401)]);
  await assert.rejects(
    runOpenAICompatibleTurn({
      provider: 'openai',
      apiKey: 'bad',
      model: 'm',
      baseUrl: 'https://api.openai.test/v1',
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl,
    }),
    (error) => error.code === 'AUTH' && error.provider === 'openai',
  );
});

// ---------------------------------------------------------------------------
// Anthropic adapter
// ---------------------------------------------------------------------------

test('buildAnthropicMessages merges consecutive roles and maps tool blocks', () => {
  const messages = buildAnthropicMessages([
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'checking', toolCalls: [{ id: 'toolu_1', name: 'find_on_page', arguments: { query: 'x' } }] },
    { role: 'tool', toolCallId: 'toolu_1', content: { ok: true } },
    { role: 'tool', toolCallId: 'toolu_2', content: 'not found', isError: true },
    { role: 'user', content: 'thanks' },
    { role: 'user', content: '' },
  ]);
  assert.deepEqual(messages, [
    { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'checking' },
        { type: 'tool_use', id: 'toolu_1', name: 'find_on_page', input: { query: 'x' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"ok":true}' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'not found', is_error: true },
        { type: 'text', text: 'thanks' },
      ],
    },
  ]);
});

test('buildAnthropicRequestBody includes system, token limit and tools', () => {
  const body = buildAnthropicRequestBody({ model: 'claude-test', system: 'sys', messages: [], tools: SAMPLE_TOOLS });
  assert.equal(body.model, 'claude-test');
  assert.equal(body.system, 'sys');
  assert.equal(body.max_tokens, 8192);
  assert.equal(body.tool_choice.type, 'auto');
  assert.deepEqual(body.tools, [
    { name: 'find_on_page', description: 'Find text on the page.', input_schema: SAMPLE_TOOLS[0].parameters },
  ]);
  const noTools = buildAnthropicRequestBody({ model: 'm', system: '', messages: [], tools: SAMPLE_TOOLS, includeTools: false });
  assert.equal('system' in noTools, false);
  assert.equal('tools' in noTools, false);
});

test('parseAnthropicResponse reads text and tool_use blocks', () => {
  const parsed = parseAnthropicResponse({
    content: [
      { type: 'text', text: 'First ' },
      { type: 'tool_use', id: 'toolu_1', name: 'find_on_page', input: { query: 'x' } },
      { type: 'text', text: 'second' },
      { type: 'tool_use', name: 'scroll_page', input: null },
      { type: 'thinking', thinking: 'ignored' },
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 9, output_tokens: 4 },
  });
  assert.equal(parsed.text, 'First second');
  assert.deepEqual(parsed.toolCalls, [
    { id: 'toolu_1', name: 'find_on_page', arguments: { query: 'x' } },
    { id: 'toolu_1', name: 'scroll_page', arguments: {} },
  ]);
  assert.equal(parsed.finishReason, 'tool_use');
  assert.deepEqual(parsed.usage, { inputTokens: 9, outputTokens: 4 });
});

test('parseAnthropicResponse rejects refusal and malformed responses', () => {
  assert.throws(
    () => parseAnthropicResponse({ content: [], stop_reason: 'refusal' }, { provider: 'anthropic' }),
    (error) => error.code === 'BLOCKED',
  );
  assert.throws(
    () => parseAnthropicResponse({ error: { message: 'bad' } }, { provider: 'anthropic' }),
    (error) => error.code === 'INVALID_RESPONSE',
  );
});

test('runAnthropicTurn builds the endpoint and headers and runs tools', async () => {
  const calls = [];
  const fetchImpl = fakeFetchSequence(
    [
      fakeResponse({
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'find_on_page', input: { query: 'x' } }],
        stop_reason: 'tool_use',
      }),
      fakeResponse({ content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }),
    ],
    calls,
  );
  const result = await runAnthropicTurn({
    provider: 'anthropic',
    apiKey: 'sk-ant-test',
    model: 'claude-test',
    baseUrl: 'https://api.anthropic.test',
    system: 'system',
    messages: [{ role: 'user', content: 'question' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 3,
    fetchImpl,
    executeTool: async () => ({ ok: true }),
  });
  assert.equal(result.text, 'Done.');
  assert.equal(result.steps, 2);
  assert.equal(calls[0].url, 'https://api.anthropic.test/v1/messages');
  assert.equal(calls[0].init.headers['x-api-key'], 'sk-ant-test');
  assert.equal(calls[0].init.headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0].init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(calls[1].body.messages.length, 3);
  assert.equal(calls[1].body.messages[1].content[0].type, 'tool_use');
  assert.equal(calls[1].body.messages[2].content[0].type, 'tool_result');
});

test('runAnthropicTurn avoids duplicating the v1 segment in base URLs', async () => {
  const urls = [];
  const makeFetch = () => async (url) => {
    urls.push(url);
    return fakeResponse({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
  };
  for (const baseUrl of ['https://proxy.test/v1', 'https://proxy.test/v1/']) {
    await runAnthropicTurn({
      provider: 'anthropic',
      apiKey: 'k',
      model: 'm',
      baseUrl,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: makeFetch(),
    });
  }
  await runAnthropicTurn({
    provider: 'anthropic',
    apiKey: 'k',
    model: 'm',
    baseUrl: 'https://api.anthropic.test/',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: makeFetch(),
  });
  assert.deepEqual(urls, [
    'https://proxy.test/v1/messages',
    'https://proxy.test/v1/messages',
    'https://api.anthropic.test/v1/messages',
  ]);
});

// ---------------------------------------------------------------------------
// Gemini adapter
// ---------------------------------------------------------------------------

test('buildGeminiContents maps roles, tools and function responses', () => {
  const contents = buildGeminiContents([
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'checking', toolCalls: [{ id: 'g1', name: 'find_on_page', arguments: { query: 'x' } }] },
    { role: 'tool', name: 'find_on_page', content: '{"ok":true,"count":2}' },
    { role: 'tool', name: 'scroll_page', content: 'plain failure', isError: true },
    { role: 'user', content: 'again' },
  ]);
  assert.deepEqual(contents, [
    { role: 'user', parts: [{ text: 'hello' }] },
    {
      role: 'model',
      parts: [
        { text: 'checking' },
        { functionCall: { name: 'find_on_page', args: { query: 'x' } } },
      ],
    },
    {
      role: 'user',
      parts: [
        { functionResponse: { name: 'find_on_page', response: { result: { ok: true, count: 2 } } } },
        { functionResponse: { name: 'scroll_page', response: { result: { result: 'plain failure' } } } },
        { text: 'again' },
      ],
    },
  ]);
});

test('buildGeminiRequestBody includes system instruction and declarations', () => {
  const body = buildGeminiRequestBody({ system: 'sys', messages: [], tools: SAMPLE_TOOLS });
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'sys' }] });
  assert.deepEqual(body.tools, [
    {
      functionDeclarations: [
        { name: 'find_on_page', description: 'Find text on the page.', parameters: SAMPLE_TOOLS[0].parameters },
      ],
    },
  ]);
  const noTools = buildGeminiRequestBody({ system: '', messages: [], tools: SAMPLE_TOOLS, includeTools: false });
  assert.equal('systemInstruction' in noTools, false);
  assert.equal('tools' in noTools, false);
});

test('parseGeminiResponse skips thought parts and parses function calls', () => {
  const parsed = parseGeminiResponse(
    {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { text: 'internal reasoning', thought: true },
              { text: 'Visible answer' },
              { functionCall: { name: 'find_on_page', args: { query: 'x' } } },
              { functionCall: { name: '' } },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
    },
    { provider: 'gemini', step: 1 },
  );
  assert.equal(parsed.text, 'Visible answer');
  assert.deepEqual(parsed.toolCalls, [{ id: 'gemini_1_2', name: 'find_on_page', arguments: { query: 'x' } }]);
  assert.equal(parsed.finishReason, 'STOP');
  assert.deepEqual(parsed.usage, { inputTokens: 7, outputTokens: 3 });
});

test('parseGeminiResponse maps blocked prompts and safety stops to BLOCKED', () => {
  assert.throws(
    () => parseGeminiResponse({ promptFeedback: { blockReason: 'SAFETY' } }, { provider: 'gemini' }),
    (error) => error.code === 'BLOCKED' && error.details === 'SAFETY',
  );
  assert.throws(
    () =>
      parseGeminiResponse(
        { candidates: [{ finishReason: 'PROHIBITED_CONTENT', content: { parts: [] } }] },
        { provider: 'gemini' },
      ),
    (error) => error.code === 'BLOCKED',
  );
  assert.throws(
    () => parseGeminiResponse({ candidates: [] }, { provider: 'gemini' }),
    (error) => error.code === 'INVALID_RESPONSE',
  );
});

test('runGeminiTurn builds encoded model URLs and loops over function calls', async () => {
  const calls = [];
  const fetchImpl = fakeFetchSequence(
    [
      fakeResponse({
        candidates: [
          {
            content: {
              parts: [{ functionCall: { name: 'find_on_page', args: { query: 'x' } } }],
            },
          },
        ],
      }),
      fakeResponse({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'All set.' }] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 },
      }),
    ],
    calls,
  );
  const result = await runGeminiTurn({
    provider: 'gemini',
    apiKey: 'AIza-test',
    model: 'models/gemini-2.5-pro',
    baseUrl: 'https://generativelanguage.test/v1beta/',
    system: 'system',
    messages: [{ role: 'user', content: 'hi' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 3,
    fetchImpl,
    executeTool: async () => ({ ok: true }),
  });
  assert.equal(result.text, 'All set.');
  assert.equal(result.steps, 2);
  assert.equal(result.usage.totalTokens, 7);
  assert.equal(calls[0].url, 'https://generativelanguage.test/v1beta/models/gemini-2.5-pro:generateContent');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'AIza-test');
  assert.equal(calls[0].body.contents.length, 1);
  assert.equal(calls[1].body.contents.length, 3);
  assert.equal(calls[1].body.contents[2].parts[0].functionResponse.name, 'find_on_page');
});

test('runGeminiTurn encodes unusual model identifiers', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return fakeResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  };
  await runGeminiTurn({
    provider: 'gemini',
    apiKey: 'k',
    model: 'tunedModels/my model',
    baseUrl: 'https://generativelanguage.test/v1beta',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl,
  });
  assert.equal(urls[0], 'https://generativelanguage.test/v1beta/models/tunedModels%2Fmy%20model:generateContent');
});

// ---------------------------------------------------------------------------
// provider facade
// ---------------------------------------------------------------------------

test('validateConnectionConfig rejects missing or invalid connection fields', () => {
  assert.throws(
    () => validateConnectionConfig({ provider: 'openai', kind: 'openai-compatible', apiKey: '', model: 'm', baseUrl: 'https://x' }),
    (error) => error.code === 'MISSING_API_KEY' && error.provider === 'openai',
  );
  assert.throws(
    () => validateConnectionConfig({ provider: 'openai', kind: 'openai-compatible', apiKey: 'k', model: '', baseUrl: 'https://x' }),
    (error) => error.code === 'MISSING_MODEL',
  );
  assert.throws(
    () => validateConnectionConfig({ provider: 'custom', kind: 'openai-compatible', keyRequired: false, baseUrlRequired: true, apiKey: '', model: 'm', baseUrl: '' }),
    (error) => error.code === 'MISSING_BASE_URL',
  );
  assert.throws(
    () => validateConnectionConfig({ provider: 'custom', kind: 'openai-compatible', keyRequired: false, apiKey: '', model: 'm', baseUrl: 'ftp://x' }),
    (error) => error.code === 'INVALID_BASE_URL',
  );
  assert.throws(
    () => validateConnectionConfig({ provider: 'weird', kind: 'nope' }),
    (error) => error.code === 'UNKNOWN_PROVIDER',
  );

  const custom = validateConnectionConfig({
    provider: 'custom',
    kind: 'openai-compatible',
    keyRequired: false,
    modelRequired: true,
    baseUrlRequired: true,
    apiKey: '',
    model: ' local-model ',
    baseUrl: ' http://localhost:11434/v1/ ',
  });
  assert.deepEqual(custom, {
    provider: 'custom',
    kind: 'openai-compatible',
    apiKey: '',
    model: 'local-model',
    baseUrl: 'http://localhost:11434/v1',
    keyRequired: false,
    modelRequired: true,
    baseUrlRequired: true,
  });
});

test('runProviderTurn dispatches to the right adapter for each provider kind', async () => {
  const openaiConfig = {
    provider: 'openai',
    kind: 'openai-compatible',
    apiKey: 'k',
    model: 'm',
    baseUrl: 'https://openai.test/v1',
  };
  const openaiResult = await runProviderTurn({
    config: openaiConfig,
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: fakeFetchSequence([fakeResponse({ choices: [{ message: { content: 'openai ok' } }] })]),
  });
  assert.equal(openaiResult.text, 'openai ok');

  const anthropicConfig = {
    provider: 'anthropic',
    kind: 'anthropic',
    apiKey: 'k',
    model: 'claude-test',
    baseUrl: 'https://anthropic.test',
  };
  const anthropicResult = await runProviderTurn({
    config: anthropicConfig,
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: fakeFetchSequence([fakeResponse({ content: [{ type: 'text', text: 'claude ok' }] })]),
  });
  assert.equal(anthropicResult.text, 'claude ok');

  const geminiConfig = {
    provider: 'gemini',
    kind: 'gemini',
    apiKey: 'k',
    model: 'gemini-test',
    baseUrl: 'https://gemini.test/v1beta',
  };
  const geminiResult = await runProviderTurn({
    config: geminiConfig,
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: fakeFetchSequence([fakeResponse({ candidates: [{ content: { parts: [{ text: 'gemini ok' }] } }] })]),
  });
  assert.equal(geminiResult.text, 'gemini ok');
});

test('testProviderConnection reports text, model and measured latency', async () => {
  const calls = [];
  const fetchImpl = fakeFetchSequence(
    [fakeResponse({ choices: [{ message: { content: '  OK  ' }, finish_reason: 'stop' }] })],
    calls,
  );
  const times = [1000, 1125];
  const result = await testProviderConnection({
    config: {
      provider: 'deepseek',
      kind: 'openai-compatible',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.test',
    },
    fetchImpl,
    now: () => times.shift(),
  });
  assert.deepEqual(result, {
    ok: true,
    text: 'OK',
    provider: 'deepseek',
    model: 'deepseek-chat',
    latencyMs: 125,
    steps: 1,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.test/chat/completions');
  assert.equal(calls[0].body.messages[0].role, 'system');
  assert.deepEqual(calls[0].body.messages[1], { role: 'user', content: 'ping' });
  assert.equal(calls[0].body.tools, undefined);
});

test('testProviderConnection surfaces configuration errors before network calls', async () => {
  const fetchImpl = async () => {
    throw new Error('should not be called');
  };
  await assert.rejects(
    testProviderConnection({
      config: { provider: 'openai', kind: 'openai-compatible', apiKey: '', model: 'm', baseUrl: 'https://api.openai.test' },
      fetchImpl,
    }),
    (error) => error.code === 'MISSING_API_KEY',
  );
});
