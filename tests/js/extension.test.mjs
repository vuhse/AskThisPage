import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTENT_FILES } from '../../src/background/tab-context.js';
import { MESSAGES } from '../../src/shared/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function pngDimensions(relativePath) {
  const buffer = fs.readFileSync(path.join(ROOT, relativePath));
  assert.deepEqual(
    [...buffer.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `${relativePath} must be a PNG`,
  );
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR');
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25],
  };
}

function walk(dir, extension) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full, extension));
    else if (entry.name.endsWith(extension)) files.push(full);
  }
  return files;
}

function extractReferencedIds(js) {
  const ids = new Set();
  for (const match of js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) ids.add(match[1]);
  for (const match of js.matchAll(/querySelector(?:All)?\(\s*['"]#([A-Za-z0-9_-]+)['"]\s*\)/g)) ids.add(match[1]);
  for (const match of js.matchAll(/(?:const ids = \[|for \(const id of \[)([\s\S]*?)\]/g)) {
    for (const value of match[1].matchAll(/['"]([A-Za-z0-9_-]+)['"]/g)) ids.add(value[1]);
  }
  const block = /function cacheElements\(\)\s*\{([\s\S]*?)\n\}/.exec(js)?.[1] || '';
  for (const value of block.matchAll(/\bid\s*=\s*['"]([A-Za-z0-9_-]+)['"]/g)) ids.add(value[1]);
  return ids;
}

test('manifest declares a valid MV3 extension and every referenced file exists', () => {
  const manifest = readJson('manifest.json');
  const pkg = readJson('package.json');
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDescription__');
  assert.equal(manifest.default_locale, 'ru');
  assert.ok(Number.parseInt(manifest.minimum_chrome_version, 10) >= 116);

  assert.equal(manifest.background.type, 'module');
  assert.ok(fs.existsSync(path.join(ROOT, manifest.background.service_worker)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.action.default_popup)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.side_panel.default_path)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.options_ui.page)));
  assert.equal(manifest.options_ui.open_in_tab, true);

  assert.deepEqual(
    [...manifest.permissions].sort(),
    ['activeTab', 'contextMenus', 'omnibox', 'scripting', 'sidePanel', 'storage', 'tabs'].sort(),
  );
  assert.deepEqual(manifest.host_permissions, ['<all_urls>']);
  assert.equal(manifest.content_scripts.length, 1);
  const contentScript = manifest.content_scripts[0];
  assert.deepEqual(contentScript.matches, ['<all_urls>']);
  assert.deepEqual(contentScript.js, [...CONTENT_FILES]);
  assert.equal(contentScript.run_at, 'document_idle');
  assert.equal(contentScript.all_frames, false);
  for (const file of contentScript.js) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `missing content script ${file}`);
  }

  const csp = manifest.content_security_policy.extension_pages;
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("object-src 'self'"));
  assert.ok(!/unsafe-inline|unsafe-eval|https?:/.test(csp));
});

test('manifest icons and action icons exist with the declared PNG dimensions', () => {
  const manifest = readJson('manifest.json');
  const checkIcons = (icons) => {
    for (const [size, relativePath] of Object.entries(icons)) {
      const dimensions = pngDimensions(relativePath);
      assert.equal(dimensions.width, Number(size), `${relativePath} width`);
      assert.equal(dimensions.height, Number(size), `${relativePath} height`);
      assert.equal(dimensions.bitDepth, 8);
      assert.equal(dimensions.colorType, 6);
    }
  };
  checkIcons(manifest.icons);
  checkIcons(manifest.action.default_icon);
  assert.deepEqual(Object.keys(manifest.action.default_icon), Object.keys(manifest.icons));
  assert.ok(fs.existsSync(path.join(ROOT, 'icons', 'icon.svg')));
});

test('manifest message placeholders exist in both extension locales', () => {
  const manifestSource = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  const workerSource = fs.readFileSync(path.join(ROOT, 'src', 'background', 'service-worker.js'), 'utf8');
  const keys = new Set();
  for (const source of [manifestSource, workerSource]) {
    for (const match of source.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) keys.add(match[1]);
    for (const match of source.matchAll(/i18nMessage\(\s*'([A-Za-z0-9_]+)'/g)) keys.add(match[1]);
  }
  for (const required of [
    'extName',
    'extDescription',
    'actionTitle',
    'commandOpenPanel',
    'commandTranslateSelection',
    'contextMenuAskSelection',
    'contextMenuTranslateSelection',
    'contextMenuAskPage',
    'omniboxDefault',
    'omniboxSuggestion',
  ]) {
    keys.add(required);
  }
  const ru = readJson('_locales/ru/messages.json');
  const en = readJson('_locales/en/messages.json');
  assert.deepEqual(Object.keys(ru).sort(), Object.keys(en).sort());
  for (const key of keys) {
    assert.ok(key in ru, `ru locale is missing ${key}`);
    assert.ok(key in en, `en locale is missing ${key}`);
    assert.ok(typeof ru[key].message === 'string' && ru[key].message.trim());
    assert.ok(typeof en[key].message === 'string' && en[key].message.trim());
  }
  assert.ok(ru.extName.message.startsWith('AskThisPage'));
  assert.ok(en.extName.message.startsWith('AskThisPage'));
});

test('manifest commands are complete and use valid locale placeholders', () => {
  const manifest = readJson('manifest.json');
  const commands = manifest.commands;
  assert.deepEqual(Object.keys(commands).sort(), ['open-panel', 'translate-selection']);
  for (const command of Object.values(commands)) {
    assert.match(command.description, /^__MSG_[A-Za-z0-9_]+__$/);
    assert.ok(command.suggested_key.default.includes('+'));
    assert.ok(command.suggested_key.mac.includes('+'));
  }
  assert.equal(manifest.omnibox.keyword, 'ask');
});

test('extension HTML pages avoid inline scripts and resolve local assets', () => {
  const manifest = readJson('manifest.json');
  const pages = [
    manifest.action.default_popup,
    manifest.side_panel.default_path,
    manifest.options_ui.page,
  ];
  for (const relativeHtml of pages) {
    const htmlPath = path.join(ROOT, relativeHtml);
    const html = fs.readFileSync(htmlPath, 'utf8');
    const dir = path.dirname(htmlPath);

    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length >= 1, `${relativeHtml} should load a module script`);
    for (const [, attrs, body] of scripts) {
      assert.match(attrs, /\bsrc="[^"]+"/, `${relativeHtml} has an inline script`);
      assert.equal(body.trim(), '', `${relativeHtml} has inline script content`);
      const src = /\bsrc="([^"]+)"/.exec(attrs)[1];
      assert.ok(fs.existsSync(path.resolve(dir, src)), `${relativeHtml} script missing: ${src}`);
    }
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${relativeHtml} has inline event handlers`);

    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${relativeHtml} contains duplicate ids`);

    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const reference = match[1];
      if (/^(?:https?:|mailto:|data:|#)/i.test(reference)) continue;
      const clean = decodeURIComponent(reference.split(/[?#]/)[0]);
      const target = path.resolve(dir, clean);
      assert.ok(fs.existsSync(target), `${relativeHtml} references missing asset: ${reference}`);
    }
  }
});

test('UI scripts can resolve every cached element id in their HTML', () => {
  const pairs = [
    ['src/panel/panel.js', 'src/panel/panel.html'],
    ['src/popup/popup.js', 'src/popup/popup.html'],
    ['src/options/options.js', 'src/options/options.html'],
  ];
  for (const [jsPath, htmlPath] of pairs) {
    const js = fs.readFileSync(path.join(ROOT, jsPath), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, htmlPath), 'utf8');
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
    const referenced = extractReferencedIds(js);
    assert.ok(referenced.size > 10, `${jsPath} should expose cached element ids`);
    for (const id of referenced) {
      assert.ok(htmlIds.has(id), `${jsPath} references #${id} missing from ${htmlPath}`);
    }
  }
});

test('all data-i18n attributes and literal t() keys exist in Russian and English catalogs', () => {
  const htmlFiles = [
    'src/panel/panel.html',
    'src/popup/popup.html',
    'src/options/options.html',
  ];
  for (const relativePath of htmlFiles) {
    const html = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
    for (const match of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
      const key = match[1];
      assert.ok(key in MESSAGES.ru, `${relativePath} ru missing ${key}`);
      assert.ok(key in MESSAGES.en, `${relativePath} en missing ${key}`);
    }
  }

  const jsFiles = [
    'src/panel/panel.js',
    'src/popup/popup.js',
    'src/options/options.js',
    'src/shared/quick-prompts.js',
  ];
  for (const relativePath of jsFiles) {
    const source = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
    for (const match of source.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
      const key = match[1];
      assert.ok(key in MESSAGES.ru, `${relativePath} ru missing ${key}`);
      assert.ok(key in MESSAGES.en, `${relativePath} en missing ${key}`);
    }
  }
});

test('all relative imports in extension sources resolve and no dynamic code eval is used', () => {
  const jsFiles = walk(path.join(ROOT, 'src'), '.js');
  assert.ok(jsFiles.length >= 20);
  for (const file of jsFiles) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), match[1]);
      assert.ok(fs.existsSync(target), `${path.relative(ROOT, file)} imports missing ${match[1]}`);
    }
    assert.equal(/\beval\s*\(/.test(source), false, `${path.relative(ROOT, file)} uses eval`);
    assert.equal(/\bnew\s+Function\s*\(/.test(source), false, `${path.relative(ROOT, file)} uses new Function`);
  }
});

test('shared catalog keys used by quick prompts and provider metadata cover every mode', () => {
  const requiredProviderKeys = [
    'providerGemini',
    'providerOpenAI',
    'providerAnthropic',
    'providerDeepSeek',
    'providerCustom',
    'providerGeminiDesc',
    'providerOpenAIDesc',
    'providerAnthropicDesc',
    'providerDeepSeekDesc',
    'providerCustomDesc',
  ];
  const requiredQuickKeys = [
    'quickWhereTitle',
    'quickWhereDesc',
    'quickWhatTitle',
    'quickWhatDesc',
    'quickTranslateTitle',
    'quickTranslateDesc',
    'quickSummarizeTitle',
    'quickSummarizeDesc',
    'quickWherePrompt',
    'quickWhatPrompt',
    'quickTranslatePrompt',
    'quickSummarizePrompt',
  ];
  for (const key of [...requiredProviderKeys, ...requiredQuickKeys]) {
    assert.ok(key in MESSAGES.ru, `ru missing ${key}`);
    assert.ok(key in MESSAGES.en, `en missing ${key}`);
  }
});
