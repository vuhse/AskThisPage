import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MESSAGES,
  SUPPORTED_LOCALES,
  applyI18n,
  applyTheme,
  createI18n,
  createTranslator,
  interpolate,
  providerStatusText,
  resolveLocale,
  translate,
} from '../../src/shared/i18n.js';
import { QUICK_MODES } from '../../src/shared/constants.js';
import { getQuickActions, getQuickPrompt } from '../../src/shared/quick-prompts.js';
import { normalizeSettings } from '../../src/shared/settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function placeholderNames(template) {
  return [...String(template).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

test('Russian and English catalogs have identical, non-empty keys', () => {
  assert.deepEqual([...SUPPORTED_LOCALES], ['ru', 'en']);
  const ruKeys = Object.keys(MESSAGES.ru).sort();
  const enKeys = Object.keys(MESSAGES.en).sort();
  assert.deepEqual(ruKeys, enKeys);
  assert.ok(ruKeys.length > 100);
  for (const key of ruKeys) {
    assert.equal(typeof MESSAGES.ru[key], 'string', `ru.${key}`);
    assert.equal(typeof MESSAGES.en[key], 'string', `en.${key}`);
    assert.ok(MESSAGES.ru[key].trim().length > 0, `ru.${key} is empty`);
    assert.ok(MESSAGES.en[key].trim().length > 0, `en.${key} is empty`);
  }
});

test('placeholders match between languages for every key', () => {
  for (const key of Object.keys(MESSAGES.ru)) {
    assert.deepEqual(
      placeholderNames(MESSAGES.ru[key]),
      placeholderNames(MESSAGES.en[key]),
      `placeholder mismatch for ${key}`,
    );
  }
});

test('resolveLocale chooses explicit, browser-matching and fallback locales', () => {
  assert.equal(resolveLocale('ru', 'en-US'), 'ru');
  assert.equal(resolveLocale('en', 'ru-RU'), 'en');
  assert.equal(resolveLocale('auto', 'ru-RU'), 'ru');
  assert.equal(resolveLocale('auto', 'ru'), 'ru');
  assert.equal(resolveLocale('auto', 'en-GB'), 'en');
  assert.equal(resolveLocale('auto', 'EN'), 'en');
  assert.equal(resolveLocale('auto', 'de-DE'), 'ru');
  assert.equal(resolveLocale('auto', ''), 'ru');
  assert.equal(resolveLocale('auto', null), 'ru');
  assert.equal(resolveLocale('fr', 'en-US'), 'en');
  assert.equal(resolveLocale('fr', 'de-DE'), 'ru');
});

test('interpolate fills placeholders and leaves unknown ones intact', () => {
  assert.equal(interpolate('Hello, {name}!', { name: 'Ann' }), 'Hello, Ann!');
  assert.equal(interpolate('{a} + {a} = {b}', { a: 1, b: 2 }), '1 + 1 = 2');
  assert.equal(interpolate('Hi {missing}', {}), 'Hi {missing}');
  assert.equal(interpolate('Hi {empty}', { empty: null }), 'Hi ');
  assert.equal(interpolate('Hi {undef}', { undef: undefined }), 'Hi ');
  assert.equal(interpolate('number {n}', { n: 0 }), 'number 0');
  assert.equal(interpolate('no vars', null), 'no vars');
});

test('translate falls back to English, then to the key', () => {
  assert.equal(translate('en', 'appName'), 'AskThisPage');
  assert.equal(translate('ru', 'appName'), 'AskThisPage');
  assert.equal(translate('fr', 'appName'), MESSAGES.en.appName);
  assert.equal(translate('en', 'definitelyMissingKey'), 'definitelyMissingKey');
  assert.equal(translate('ru', 'findCount', { current: 2, total: 5 }), MESSAGES.ru.findCount.replace('{current}', '2').replace('{total}', '5'));
});

test('createTranslator and createI18n bind the resolved locale', () => {
  const ru = createTranslator('ru');
  assert.equal(ru.locale, 'ru');
  assert.equal(ru.t('findCount', { current: 1, total: 3 }), MESSAGES.ru.findCount.replace('{current}', '1').replace('{total}', '3'));

  assert.equal(createTranslator('fr').locale, 'ru');
  assert.equal(createI18n('en', 'ru-RU').locale, 'en');
  assert.equal(createI18n('auto', 'en-US').locale, 'en');
  assert.equal(createI18n('auto', 'ru-RU').locale, 'ru');
  assert.equal(createI18n('auto', 'de-DE').locale, 'ru');
  assert.equal(createI18n('ru', 'en-US').t('save'), MESSAGES.ru.save);
  assert.equal(createI18n('en', 'ru-RU').t('save'), MESSAGES.en.save);
});

function fakeBoundElement(attribute, value) {
  const attributes = { [attribute]: value };
  return {
    textContent: '',
    title: '',
    attrs: attributes,
    getAttribute(name) {
      return name in attributes ? attributes[name] : null;
    },
    setAttribute(name, next) {
      attributes[name] = next;
    },
  };
}

test('applyI18n populates text and attribute bindings and sets html lang', () => {
  const bindings = {
    '[data-i18n]': [fakeBoundElement('data-i18n', 'appName'), fakeBoundElement('data-i18n', 'save')],
    '[data-i18n-placeholder]': [fakeBoundElement('data-i18n-placeholder', 'askPlaceholder')],
    '[data-i18n-title]': [fakeBoundElement('data-i18n-title', 'settings')],
    '[data-i18n-aria-label]': [fakeBoundElement('data-i18n-aria-label', 'send')],
  };
  const root = {
    documentElement: { lang: 'ru' },
    querySelectorAll(selector) {
      return bindings[selector] || [];
    },
  };
  const translator = createI18n('en', 'ru-RU');
  applyI18n(root, translator);
  assert.equal(root.documentElement.lang, 'en');
  assert.equal(bindings['[data-i18n]'][0].textContent, MESSAGES.en.appName);
  assert.equal(bindings['[data-i18n]'][1].textContent, MESSAGES.en.save);
  assert.equal(bindings['[data-i18n-placeholder]'][0].getAttribute('placeholder'), MESSAGES.en.askPlaceholder);
  assert.equal(bindings['[data-i18n-title]'][0].getAttribute('title'), MESSAGES.en.settings);
  assert.equal(bindings['[data-i18n-aria-label]'][0].getAttribute('aria-label'), MESSAGES.en.send);

  assert.doesNotThrow(() => applyI18n(null, translator));
  assert.doesNotThrow(() => applyI18n({}, translator));
});

test('applyTheme sets a supported theme and ignores missing roots', () => {
  const root = { dataset: { theme: 'system' } };
  applyTheme('dark', root);
  assert.equal(root.dataset.theme, 'dark');
  applyTheme('light', root);
  assert.equal(root.dataset.theme, 'light');
  applyTheme('neon', root);
  assert.equal(root.dataset.theme, 'system');
  assert.doesNotThrow(() => applyTheme('dark', null));
  assert.doesNotThrow(() => applyTheme('dark', undefined));
});

test('providerStatusText reports readiness for hosted and custom providers', () => {
  const t = createI18n('en', 'en-US').t;

  const empty = normalizeSettings({});
  const geminiMissing = providerStatusText(empty, 'gemini', t);
  assert.equal(geminiMissing.configured, false);
  assert.equal(geminiMissing.name, MESSAGES.en.providerGemini);
  assert.ok(geminiMissing.text.includes(MESSAGES.en.providerGemini));
  assert.ok(geminiMissing.model.length > 0);

  const configured = normalizeSettings({
    provider: 'openai',
    providers: { openai: { apiKey: 'sk-test', model: 'gpt-test' } },
  });
  const openai = providerStatusText(configured, 'openai', t);
  assert.equal(openai.configured, true);
  assert.ok(openai.text.includes('OpenAI'));
  assert.ok(openai.text.includes('gpt-test'));

  const customMissing = normalizeSettings({ provider: 'custom' });
  assert.equal(providerStatusText(customMissing, 'custom', t).configured, false);

  const customReady = normalizeSettings({
    provider: 'custom',
    providers: { custom: { baseUrl: 'http://localhost:1234/v1', model: 'local' } },
  });
  assert.equal(providerStatusText(customReady, 'custom', t).configured, true);

  const customNoKey = normalizeSettings({
    provider: 'custom',
    providers: { custom: { apiKey: '', baseUrl: 'http://localhost:1234/v1', model: 'local' } },
  });
  assert.equal(providerStatusText(customNoKey, 'custom', t).configured, true);

  assert.equal(providerStatusText(configured, '', t).name, 'OpenAI');
});

test('quick actions and prompts cover all quick modes with localized strings', () => {
  const t = createI18n('en', 'en-US').t;
  const actions = getQuickActions(t);
  assert.deepEqual(
    actions.map((action) => action.mode),
    [QUICK_MODES.where, QUICK_MODES.whatToDo, QUICK_MODES.translate, QUICK_MODES.summarize],
  );
  assert.deepEqual(actions.map((action) => action.icon), ['compass', 'route', 'languages', 'sparkles']);
  for (const action of actions) {
    assert.ok(action.title.length > 0);
    assert.ok(action.description.length > 0);
    assert.ok(action.prompt.length > 20);
    assert.equal(action.prompt, getQuickPrompt(action.mode, t));
  }
  assert.ok(getQuickPrompt(QUICK_MODES.translateSelection, t).length > 20);
  assert.equal(getQuickPrompt('unknown-mode', t), '');
  assert.equal(getQuickPrompt(QUICK_MODES.where, null), '');
  assert.equal(getQuickPrompt(QUICK_MODES.where, 'not-a-function'), '');

  const ruActions = getQuickActions(createI18n('ru', 'ru-RU').t);
  assert.notEqual(ruActions[0].title, actions[0].title);
});

test('extension locale messages files are valid and mirror each other', () => {
  const load = (locale) =>
    JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', locale, 'messages.json'), 'utf8'));
  const ru = load('ru');
  const en = load('en');
  assert.deepEqual(Object.keys(ru).sort(), Object.keys(en).sort());
  for (const key of Object.keys(ru)) {
    assert.equal(typeof ru[key].message, 'string');
    assert.ok(ru[key].message.trim().length > 0, `ru locale ${key}`);
    assert.equal(typeof en[key].message, 'string');
    assert.ok(en[key].message.trim().length > 0, `en locale ${key}`);
  }
  for (const key of ['extName', 'extDescription', 'actionTitle', 'commandOpenPanel', 'commandTranslateSelection', 'omniboxDefault', 'omniboxSuggestion', 'contextMenuAskSelection', 'contextMenuTranslateSelection', 'contextMenuAskPage']) {
    assert.ok(key in ru, `missing ru locale key ${key}`);
    assert.ok(key in en, `missing en locale key ${key}`);
  }
});
