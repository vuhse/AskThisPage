import test from 'node:test';
import assert from 'node:assert/strict';

import { ALLOWED_KEYS } from '../../src/shared/constants.js';
import {
  ALL_TOOL_NAMES,
  CONFIRMATION_TOOLS,
  READ_ONLY_TOOLS,
  isConfirmationTool,
  isKnownTool,
  sanitizeArguments,
  toolRequiresConfirmation,
} from '../../src/background/action-policy.js';
import {
  getToolDefinition,
  getToolDefinitions,
  validateToolArguments,
} from '../../src/background/tools.js';

test('all eight tools are declared with schemas', () => {
  const definitions = getToolDefinitions();
  assert.equal(definitions.length, 8);
  assert.deepEqual(definitions.map((tool) => tool.name), [...ALL_TOOL_NAMES]);
  assert.deepEqual([...READ_ONLY_TOOLS], ['get_page_context', 'find_on_page', 'scroll_page']);
  assert.deepEqual([...CONFIRMATION_TOOLS], ['click_element', 'type_text', 'select_option', 'press_key', 'navigate']);
  for (const tool of definitions) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 20);
    assert.equal(tool.parameters.type, 'object');
    assert.equal(tool.parameters.properties && typeof tool.parameters.properties, 'object');
    assert.ok(Array.isArray(tool.parameters.required));
    for (const name of tool.parameters.required) {
      assert.ok(name in tool.parameters.properties, `${tool.name} requires declared property ${name}`);
    }
    assert.equal(getToolDefinition(tool.name), tool);
  }
  assert.equal(getToolDefinition('nope'), null);
  assert.equal(new Set(ALL_TOOL_NAMES).size, ALL_TOOL_NAMES.length);
  assert.equal(ALL_TOOL_NAMES.some((name) => READ_ONLY_TOOLS.includes(name) && CONFIRMATION_TOOLS.includes(name)), false);
});

test('tool policy separates read-only and confirmation tools', () => {
  for (const name of ALL_TOOL_NAMES) assert.equal(isKnownTool(name), true);
  assert.equal(isKnownTool('delete_everything'), false);
  for (const name of READ_ONLY_TOOLS) assert.equal(isConfirmationTool(name), false);
  for (const name of CONFIRMATION_TOOLS) assert.equal(isConfirmationTool(name), true);
  assert.equal(isConfirmationTool('nope'), false);

  for (const name of READ_ONLY_TOOLS) {
    assert.equal(toolRequiresConfirmation(name, { behavior: { confirmActions: true } }), false);
    assert.equal(toolRequiresConfirmation(name, { behavior: { confirmActions: false } }), false);
  }
  for (const name of CONFIRMATION_TOOLS) {
    assert.equal(toolRequiresConfirmation(name, { behavior: { confirmActions: true } }), true);
    assert.equal(toolRequiresConfirmation(name, { behavior: {} }), true);
    assert.equal(toolRequiresConfirmation(name, {}), true);
    assert.equal(toolRequiresConfirmation(name, undefined), true);
    assert.equal(toolRequiresConfirmation(name, { behavior: { confirmActions: false } }), false);
  }
  assert.equal(toolRequiresConfirmation('unknown', { behavior: { confirmActions: true } }), false);
});

test('sanitizeArguments keeps display-safe copies of tool arguments', () => {
  const long = 'x'.repeat(50);
  const sanitized = sanitizeArguments({
    text: long,
    count: 3,
    flag: true,
    nothing: null,
    list: Array.from({ length: 15 }, (_, index) => index),
    nested: { a: 'y'.repeat(30), b: 2 },
    skippedFn: () => 1,
    skippedUndefined: undefined,
  }, 10);
  assert.equal(sanitized.text, 'xxxxxxxxx…');
  assert.equal(sanitized.count, 3);
  assert.equal(sanitized.flag, true);
  assert.equal(sanitized.nothing, null);
  assert.equal(sanitized.list.length, 10);
  assert.deepEqual(sanitized.nested, { a: 'yyyyyyyyy…', b: 2 });
  assert.equal('skippedFn' in sanitized, false);
  assert.equal('skippedUndefined' in sanitized, false);
  assert.deepEqual(sanitizeArguments(null), {});
  assert.deepEqual(sanitizeArguments('text'), {});
  assert.deepEqual(sanitizeArguments([1, 2]), { 0: 1, 1: 2 });
  assert.deepEqual(sanitizeArguments({}), {});
});

test('validateToolArguments rejects unknown tools and non-object arguments', () => {
  assert.equal(validateToolArguments('nope', {}).ok, false);
  assert.equal(validateToolArguments('nope', {}).error.code, 'UNKNOWN_TOOL');
  const context = validateToolArguments('get_page_context', null);
  assert.equal(context.ok, true);
  assert.deepEqual(context.args, { section: 'summary', maxChars: 14000 });
});

test('get_page_context validates section and max chars', () => {
  assert.deepEqual(validateToolArguments('get_page_context', { section: 'forms', max_chars: 5000 }).args, {
    section: 'forms',
    maxChars: 5000,
  });
  assert.deepEqual(validateToolArguments('get_page_context', { section: 'full', maxChars: 2000 }).args, {
    section: 'full',
    maxChars: 2000,
  });
  assert.deepEqual(validateToolArguments('get_page_context', { max_chars: 1 }).args.maxChars, 1000);
  assert.deepEqual(validateToolArguments('get_page_context', { max_chars: 999999 }).args.maxChars, 40000);
  assert.deepEqual(validateToolArguments('get_page_context', { max_chars: 2500.6 }).args.maxChars, 2501);
  assert.equal(validateToolArguments('get_page_context', { section: 'bogus' }).ok, false);
  assert.equal(validateToolArguments('get_page_context', { section: 42 }).ok, false);
  assert.equal(validateToolArguments('get_page_context', { max_chars: 'many' }).ok, false);
  assert.equal(validateToolArguments('get_page_context', { max_chars: true }).ok, false);
});

test('find_on_page requires a short non-empty query and boolean highlight', () => {
  assert.deepEqual(validateToolArguments('find_on_page', { query: '  price  ' }).args, {
    query: 'price',
    highlight: true,
  });
  assert.deepEqual(validateToolArguments('find_on_page', { query: 'x', highlight: false }).args, {
    query: 'x',
    highlight: false,
  });
  assert.equal(validateToolArguments('find_on_page', {}).ok, false);
  assert.equal(validateToolArguments('find_on_page', { query: '   ' }).ok, false);
  assert.equal(validateToolArguments('find_on_page', { query: 123 }).ok, false);
  assert.equal(validateToolArguments('find_on_page', { query: 'x'.repeat(201) }).ok, false);
  assert.equal(validateToolArguments('find_on_page', { query: 'x', highlight: 'yes' }).ok, false);
});

test('scroll_page validates direction and clamps amount', () => {
  assert.deepEqual(validateToolArguments('scroll_page', {}).args, { direction: 'down', amount: 600 });
  assert.deepEqual(validateToolArguments('scroll_page', { direction: 'top' }).args, { direction: 'top', amount: 600 });
  assert.deepEqual(validateToolArguments('scroll_page', { direction: 'up', amount: 50 }).args, { direction: 'up', amount: 100 });
  assert.deepEqual(validateToolArguments('scroll_page', { direction: 'bottom', amount: 99999 }).args, {
    direction: 'bottom',
    amount: 2000,
  });
  assert.equal(validateToolArguments('scroll_page', { direction: 'left' }).ok, false);
  assert.equal(validateToolArguments('scroll_page', { amount: 'big' }).ok, false);
  assert.equal(validateToolArguments('scroll_page', { amount: true }).ok, false);
});

test('click_element validates ref and reason', () => {
  assert.deepEqual(validateToolArguments('click_element', { ref: ' e12 ', reason: '  Open search  ' }).args, {
    ref: 'e12',
    reason: 'Open search',
  });
  assert.deepEqual(validateToolArguments('click_element', { ref: 'e12' }).args, { ref: 'e12', reason: '' });
  assert.equal(validateToolArguments('click_element', {}).ok, false);
  assert.equal(validateToolArguments('click_element', { ref: '   ' }).ok, false);
  assert.equal(validateToolArguments('click_element', { ref: 12 }).ok, false);
  assert.equal(validateToolArguments('click_element', { ref: 'e'.repeat(41) }).ok, false);
  assert.equal(validateToolArguments('click_element', { ref: 'e1', reason: 5 }).ok, false);
  const longReason = validateToolArguments('click_element', { ref: 'e1', reason: 'r'.repeat(400) });
  assert.equal(longReason.ok, true);
  assert.equal(longReason.args.reason.length, 300);
});

test('type_text validates text, clear, submit and reason', () => {
  assert.deepEqual(validateToolArguments('type_text', { ref: 'e3', text: 'hello' }).args, {
    ref: 'e3',
    text: 'hello',
    clear: true,
    submit: false,
    reason: '',
  });
  assert.deepEqual(
    validateToolArguments('type_text', { ref: 'e3', text: '', clear: false, submit: true, reason: 'Search' }).args,
    { ref: 'e3', text: '', clear: false, submit: true, reason: 'Search' },
  );
  assert.equal(validateToolArguments('type_text', { ref: 'e3' }).ok, false);
  assert.equal(validateToolArguments('type_text', { ref: 'e3', text: 5 }).ok, false);
  assert.equal(validateToolArguments('type_text', { ref: 'e3', text: 'x'.repeat(2001) }).ok, false);
  assert.equal(validateToolArguments('type_text', { ref: 'e3', text: 'x', clear: 'no' }).ok, false);
  assert.equal(validateToolArguments('type_text', { ref: 'e3', text: 'x', submit: 1 }).ok, false);
  assert.equal(validateToolArguments('type_text', { text: 'x' }).ok, false);
});

test('select_option validates ref and option', () => {
  assert.deepEqual(validateToolArguments('select_option', { ref: 'e7', option: '  Blue  ', reason: 'Pick size' }).args, {
    ref: 'e7',
    option: 'Blue',
    reason: 'Pick size',
  });
  assert.equal(validateToolArguments('select_option', { ref: 'e7' }).ok, false);
  assert.equal(validateToolArguments('select_option', { ref: 'e7', option: '  ' }).ok, false);
  assert.equal(validateToolArguments('select_option', { ref: 'e7', option: 'x'.repeat(201) }).ok, false);
  assert.equal(validateToolArguments('select_option', { option: 'Blue' }).ok, false);
});

test('press_key allows only the safe key list and optional ref', () => {
  assert.deepEqual(validateToolArguments('press_key', { key: 'Enter' }).args, { key: 'Enter', reason: '' });
  assert.deepEqual(validateToolArguments('press_key', { key: 'Escape', ref: 'e2', reason: 'Close' }).args, {
    key: 'Escape',
    ref: 'e2',
    reason: 'Close',
  });
  for (const key of ALLOWED_KEYS) {
    assert.equal(validateToolArguments('press_key', { key }).ok, true);
  }
  for (const key of ['F5', 'Delete', 'a', 'Control', '', undefined]) {
    assert.equal(validateToolArguments('press_key', { key }).ok, false);
  }
  assert.equal(validateToolArguments('press_key', { key: 'Enter', ref: '   ' }).ok, false);
  assert.equal(validateToolArguments('press_key', { key: 'Enter', reason: 3 }).ok, false);
});

test('navigate accepts only absolute http(s) URLs', () => {
  assert.deepEqual(validateToolArguments('navigate', { url: ' https://example.com/path ', reason: 'Open' }).args, {
    url: 'https://example.com/path',
    reason: 'Open',
  });
  assert.equal(validateToolArguments('navigate', { url: 'http://example.com' }).ok, true);
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///C:/x', 'ftp://example.com', '/relative', '', 'not a url']) {
    assert.equal(validateToolArguments('navigate', { url }).ok, false, `expected ${url} to be rejected`);
  }
  assert.equal(validateToolArguments('navigate', {}).ok, false);
  assert.equal(validateToolArguments('navigate', { url: 'https://example.com', reason: 1 }).ok, false);
  assert.equal(validateToolArguments('navigate', { url: `https://example.com/${'a'.repeat(2000)}` }).ok, false);
});
