/**
 * Tool definitions exposed to the model + strict local argument validation.
 * Schemas use a subset of JSON Schema supported by OpenAI, Anthropic and Gemini.
 */

import { ALLOWED_KEYS, LIMITS } from '../shared/constants.js';
import { isHttpUrl } from '../shared/providers.js';
import { ALL_TOOL_NAMES } from './action-policy.js';

const REASON_PROPERTY = Object.freeze({
  type: 'string',
  description: 'Short explanation shown to the user in the confirmation dialog.',
  maxLength: 300,
});

const TOOL_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'get_page_context',
    description:
      'Read the current page again and return a specific section. Use it to refresh the page after it changed, or to get full text, forms, links, or the current text selection. section="summary" returns metadata, headings, main text, search bars and main controls; "full" adds forms, links, scroll position and more controls; "forms" lists forms with fields, options and submit buttons; "links" lists links; "selection" returns the selected text.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        section: Object.freeze({
          type: 'string',
          enum: Object.freeze(['summary', 'full', 'forms', 'links', 'selection']),
          description: 'Which part of the page to read. Defaults to summary.',
        }),
        max_chars: Object.freeze({
          type: 'integer',
          minimum: 1000,
          maximum: 40000,
          description: 'Maximum number of main-text characters to return (default depends on settings).',
        }),
      }),
      required: Object.freeze([]),
    }),
  }),
  Object.freeze({
    name: 'find_on_page',
    description:
      'Find text on the current page (browser Find-like), highlight all matches and scroll to the first one. Returns the match count and short snippets. Use it to locate an instruction, price, error message or term on the page.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        query: Object.freeze({
          type: 'string',
          description: 'Exact text to find on the page (case-insensitive).',
          minLength: 1,
          maxLength: 200,
        }),
        highlight: Object.freeze({
          type: 'boolean',
          description: 'Highlight matches on the page and scroll to the first one. Defaults to true.',
        }),
      }),
      required: Object.freeze(['query']),
    }),
  }),
  Object.freeze({
    name: 'scroll_page',
    description: 'Scroll the page up, down, to the top or to the bottom to reveal more content.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        direction: Object.freeze({
          type: 'string',
          enum: Object.freeze(['up', 'down', 'top', 'bottom']),
          description: 'Scroll direction.',
        }),
        amount: Object.freeze({
          type: 'integer',
          minimum: 100,
          maximum: 2000,
          description: 'Pixels for up/down scrolling. Defaults to 600.',
        }),
      }),
      required: Object.freeze(['direction']),
    }),
  }),
  Object.freeze({
    name: 'click_element',
    description:
      'Click a visible button, link, checkbox, tab or other control by its ref from the page snapshot. Requires user confirmation. Use the ref of the search button when submitting the page search bar.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        ref: Object.freeze({ type: 'string', description: 'Element ref such as "e12" from the latest page context.' }),
        reason: REASON_PROPERTY,
      }),
      required: Object.freeze(['ref']),
    }),
  }),
  Object.freeze({
    name: 'type_text',
    description:
      'Type text into a visible text input, textarea, contenteditable field or the page search bar (ref from SEARCH BARS or PAGE CONTROLS). Set submit=true to submit the search/form after typing. Requires user confirmation. Password, OTP and payment fields are blocked.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        ref: Object.freeze({ type: 'string', description: 'Ref of the input field from the latest page context.' }),
        text: Object.freeze({ type: 'string', description: 'Text to type.', maxLength: 2000 }),
        clear: Object.freeze({ type: 'boolean', description: 'Replace existing text (true, default) or append to it (false).' }),
        submit: Object.freeze({ type: 'boolean', description: 'Submit the surrounding form or search bar after typing. Defaults to false.' }),
        reason: REASON_PROPERTY,
      }),
      required: Object.freeze(['ref', 'text']),
    }),
  }),
  Object.freeze({
    name: 'select_option',
    description: 'Choose an option in a <select> dropdown by its visible label or value. Requires user confirmation.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        ref: Object.freeze({ type: 'string', description: 'Ref of the <select> element.' }),
        option: Object.freeze({ type: 'string', description: 'Visible option label or value to select.', maxLength: 200 }),
        reason: REASON_PROPERTY,
      }),
      required: Object.freeze(['ref', 'option']),
    }),
  }),
  Object.freeze({
    name: 'press_key',
    description:
      'Press a keyboard key on the focused element or on the element with the given ref. Use Enter to submit a search/form, Escape to close a dialog, Tab to move focus. Requires user confirmation.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        key: Object.freeze({
          type: 'string',
          enum: Object.freeze([...ALLOWED_KEYS]),
          description: 'Key to press.',
        }),
        ref: Object.freeze({ type: 'string', description: 'Optional element ref to focus before pressing the key.' }),
        reason: REASON_PROPERTY,
      }),
      required: Object.freeze(['key']),
    }),
  }),
  Object.freeze({
    name: 'navigate',
    description: 'Open an absolute http(s) URL in the active tab. Requires user confirmation. Prefer click_element for links already visible on the page.',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        url: Object.freeze({ type: 'string', description: 'Absolute http:// or https:// URL.', maxLength: 2000 }),
        reason: REASON_PROPERTY,
      }),
      required: Object.freeze(['url']),
    }),
  }),
]);

const BY_NAME = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

export function getToolDefinitions() {
  return TOOL_DEFINITIONS;
}

export function getToolDefinition(name) {
  return BY_NAME.get(name) || null;
}

function invalid(message) {
  return { ok: false, error: { code: 'INVALID_ARGUMENT', message } };
}

function cleanString(value, { required = false, maxLength = 500, minLength = 0 } = {}) {
  if (value === undefined || value === null) {
    return required ? { error: 'is required' } : { value: undefined };
  }
  if (typeof value !== 'string') return { error: 'must be a string' };
  const trimmed = value.trim();
  if (required && !trimmed) return { error: 'must not be empty' };
  if (trimmed.length < minLength) return { error: `must be at least ${minLength} characters` };
  if (value.length > maxLength) return { error: `must be at most ${maxLength} characters` };
  return { value: trimmed };
}

function cleanReason(value) {
  if (value === undefined || value === null) return { value: '' };
  if (typeof value !== 'string') return { error: 'must be a string' };
  return { value: value.trim().slice(0, 300) };
}

function cleanBoolean(value, fallback) {
  if (value === undefined || value === null) return { value: fallback };
  if (typeof value !== 'boolean') return { error: 'must be a boolean' };
  return { value };
}

function cleanInteger(value, { min, max, fallback }) {
  if (value === undefined || value === null) return { value: fallback };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { error: 'must be a number' };
  const rounded = Math.round(value);
  return { value: Math.min(max, Math.max(min, rounded)) };
}

function cleanRef(value) {
  return cleanString(value, { required: true, maxLength: 40 });
}

/**
 * Validate and normalize tool arguments before confirmation or execution.
 * @returns {{ok: true, args: object} | {ok: false, error: {code: string, message: string}}}
 */
export function validateToolArguments(toolName, rawArgs) {
  if (!ALL_TOOL_NAMES.includes(toolName)) {
    return { ok: false, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool: ${toolName}` } };
  }
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

  if (toolName === 'get_page_context') {
    const section = args.section === undefined ? 'summary' : args.section;
    if (!['summary', 'full', 'forms', 'links', 'selection'].includes(section)) {
      return invalid('section must be one of: summary, full, forms, links, selection');
    }
    const maxChars = cleanInteger(args.max_chars ?? args.maxChars, {
      min: 1000,
      max: 40000,
      fallback: LIMITS.maxContextChars.default,
    });
    if (maxChars.error) return invalid(`max_chars ${maxChars.error}`);
    return { ok: true, args: { section, maxChars: maxChars.value } };
  }

  if (toolName === 'find_on_page') {
    const query = cleanString(args.query, { required: true, maxLength: 200, minLength: 1 });
    if (query.error) return invalid(`query ${query.error}`);
    const highlight = cleanBoolean(args.highlight, true);
    if (highlight.error) return invalid(`highlight ${highlight.error}`);
    return { ok: true, args: { query: query.value, highlight: highlight.value } };
  }

  if (toolName === 'scroll_page') {
    const direction = args.direction === undefined ? 'down' : args.direction;
    if (!['up', 'down', 'top', 'bottom'].includes(direction)) {
      return invalid('direction must be one of: up, down, top, bottom');
    }
    const amount = cleanInteger(args.amount, { min: 100, max: 2000, fallback: 600 });
    if (amount.error) return invalid(`amount ${amount.error}`);
    return { ok: true, args: { direction, amount: amount.value } };
  }

  if (toolName === 'click_element') {
    const ref = cleanRef(args.ref);
    if (ref.error) return invalid(`ref ${ref.error}`);
    const reason = cleanReason(args.reason);
    if (reason.error) return invalid(`reason ${reason.error}`);
    return { ok: true, args: { ref: ref.value, reason: reason.value } };
  }

  if (toolName === 'type_text') {
    const ref = cleanRef(args.ref);
    if (ref.error) return invalid(`ref ${ref.error}`);
    if (typeof args.text !== 'string') return invalid('text must be a string');
    if (args.text.length > 2000) return invalid('text must be at most 2000 characters');
    const clear = cleanBoolean(args.clear, true);
    if (clear.error) return invalid(`clear ${clear.error}`);
    const submit = cleanBoolean(args.submit, false);
    if (submit.error) return invalid(`submit ${submit.error}`);
    const reason = cleanReason(args.reason);
    if (reason.error) return invalid(`reason ${reason.error}`);
    return {
      ok: true,
      args: {
        ref: ref.value,
        text: args.text,
        clear: clear.value,
        submit: submit.value,
        reason: reason.value,
      },
    };
  }

  if (toolName === 'select_option') {
    const ref = cleanRef(args.ref);
    if (ref.error) return invalid(`ref ${ref.error}`);
    const option = cleanString(args.option, { required: true, maxLength: 200, minLength: 1 });
    if (option.error) return invalid(`option ${option.error}`);
    const reason = cleanReason(args.reason);
    if (reason.error) return invalid(`reason ${reason.error}`);
    return { ok: true, args: { ref: ref.value, option: option.value, reason: reason.value } };
  }

  if (toolName === 'press_key') {
    if (!ALLOWED_KEYS.includes(args.key)) {
      return invalid(`key must be one of: ${ALLOWED_KEYS.join(', ')}`);
    }
    let refValue;
    if (args.ref !== undefined && args.ref !== null) {
      const ref = cleanRef(args.ref);
      if (ref.error) return invalid(`ref ${ref.error}`);
      refValue = ref.value;
    }
    const reason = cleanReason(args.reason);
    if (reason.error) return invalid(`reason ${reason.error}`);
    return { ok: true, args: { key: args.key, ...(refValue ? { ref: refValue } : {}), reason: reason.value } };
  }

  if (toolName === 'navigate') {
    const rawUrl = cleanString(args.url, { required: true, maxLength: 2000, minLength: 1 });
    if (rawUrl.error) return invalid(`url ${rawUrl.error}`);
    if (!isHttpUrl(rawUrl.value)) return invalid('url must be an absolute http:// or https:// URL');
    const reason = cleanReason(args.reason);
    if (reason.error) return invalid(`reason ${reason.error}`);
    return { ok: true, args: { url: rawUrl.value, reason: reason.value } };
  }

  return invalid('Unsupported tool');
}
