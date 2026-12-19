/**
 * DOM helpers shared by the page reader and page actions.
 *
 * Content scripts run in an isolated world, but share the page DOM. This file
 * is a classic script (no ES imports) loaded before extractor.js/actions.js.
 */
(function initDomUtils(global) {
  'use strict';

  const ATP = (global.__AskThisPage ||= {});
  if (ATP.dom) return;

  const SKIP_TEXT_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED',
    'AUDIO', 'VIDEO', 'MAP', 'AREA', 'META', 'LINK', 'HEAD', 'TITLE',
  ]);

  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT',
    'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY',
    'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
  ]);

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="searchbox"]',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  const BLOCK_CLONE_REMOVE = [
    'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed',
    'nav', 'footer', 'aside', '[role="navigation"]', '[role="contentinfo"]', '[role="complementary"]',
    '[role="banner"]', '[aria-hidden="true"]', '[hidden]',
  ].join(',');

  const SENSITIVE_AUTOCOMPLETE = new Set([
    'current-password', 'new-password', 'one-time-code',
    'cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name', 'cc-number', 'cc-exp',
    'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-type',
  ]);

  function makeError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function normalizeWhitespace(value) {
    return String(value ?? '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function collapseSpaces(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function truncate(value, maxLength = 200, suffix = '…') {
    const text = String(value ?? '');
    if (text.length <= maxLength) return text;
    if (maxLength <= suffix.length) return text.slice(0, maxLength);
    return text.slice(0, maxLength - suffix.length).trimEnd() + suffix;
  }

  function isElement(value) {
    return Boolean(value) && value.nodeType === 1 && typeof value.getBoundingClientRect === 'function';
  }

  function isVisible(element) {
    if (!isElement(element)) return false;
    if (element.hidden) return false;
    if (element.getAttribute('aria-hidden') === 'true') return false;
    if (element.closest('[hidden], [aria-hidden="true"]')) return false;

    const view = element.ownerDocument?.defaultView || global;
    const style = view.getComputedStyle(element);
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
    if (Number.parseFloat(style.opacity) === 0) return false;

    // A closed <details> hides everything except its <summary>.
    const closedDetails = element.closest('details:not([open])');
    if (closedDetails && !element.closest('summary')) return false;

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;

    // Elements far outside the document flow can report a zero-size box.
    if (typeof element.getClientRects === 'function' && element.getClientRects().length === 0) {
      return false;
    }
    return true;
  }

  function isDisabled(element) {
    if (!isElement(element)) return true;
    if (element.disabled === true) return true;
    if (element.getAttribute('aria-disabled') === 'true') return true;
    if (typeof element.matches === 'function' && element.matches(':disabled')) return true;
    return false;
  }

  function getAssociatedLabels(element) {
    if (!element) return [];
    if (element.labels && element.labels.length) return Array.from(element.labels);
    const labels = [];
    const id = element.getAttribute?.('id');
    if (id) {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"');
      for (const label of element.ownerDocument.querySelectorAll(`label[for="${escaped}"]`)) {
        labels.push(label);
      }
    }
    const wrapping = element.closest?.('label');
    if (wrapping && !labels.includes(wrapping)) labels.unshift(wrapping);
    return labels;
  }

  function getAccessibleName(element, options = {}) {
    if (!isElement(element)) return '';
    const { includeValue = true, maxLength = 160 } = options;
    const doc = element.ownerDocument;

    const ariaLabel = collapseSpaces(element.getAttribute('aria-label'));
    if (ariaLabel) return truncate(ariaLabel, maxLength);

    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => doc.getElementById(id))
        .filter(Boolean)
        .map((node) => collapseSpaces(node.textContent));
      const joined = collapseSpaces(parts.join(' '));
      if (joined) return truncate(joined, maxLength);
    }

    const labels = getAssociatedLabels(element);
    if (labels.length) {
      const labelText = collapseSpaces(
        labels
          .map((label) => {
            // Avoid include the control's own value in the label text.
            const clone = label.cloneNode(true);
            clone.querySelectorAll('input, select, textarea, button').forEach((node) => node.remove());
            return clone.textContent;
          })
          .join(' '),
      );
      if (labelText) return truncate(labelText, maxLength);
    }

    const tag = element.tagName;
    const type = String(element.getAttribute('type') || '').toLowerCase();
    if (tag === 'INPUT' && ['submit', 'button', 'reset'].includes(type) && includeValue) {
      const value = collapseSpaces(element.value);
      if (value) return truncate(value, maxLength);
    }

    const placeholder = collapseSpaces(element.getAttribute('placeholder'));
    if (placeholder) return truncate(placeholder, maxLength);

    const title = collapseSpaces(element.getAttribute('title'));
    if (title) return truncate(title, maxLength);

    const alt = collapseSpaces(element.getAttribute('alt'));
    if (alt) return truncate(alt, maxLength);

    if (includeValue) {
      const text = collapseSpaces(element.innerText || element.textContent || '');
      if (text) return truncate(text, maxLength);
    }

    const name = collapseSpaces(element.getAttribute('name'));
    if (name) return truncate(name, maxLength);

    const id = collapseSpaces(element.getAttribute('id'));
    if (id) return truncate(id, maxLength);

    return truncate(tag.toLowerCase(), maxLength);
  }

  function getElementRole(element) {
    if (!isElement(element)) return '';
    const explicit = collapseSpaces(element.getAttribute('role'));
    if (explicit) return explicit.toLowerCase();
    const tag = element.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = String(element.getAttribute('type') || 'text').toLowerCase();
      if (type === 'search') return 'searchbox';
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      return 'textbox';
    }
    if (element.isContentEditable) return 'textbox';
    return tag;
  }

  function getInputType(element) {
    if (!isElement(element)) return '';
    if (element.tagName === 'INPUT') return String(element.getAttribute('type') || 'text').toLowerCase();
    return '';
  }

  function getAutocompleteTokens(element) {
    return String(element?.getAttribute?.('autocomplete') || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  /** Password, OTP and payment card fields must never be filled by the AI. */
  function isSensitiveElement(element) {
    if (!isElement(element)) return false;
    if (element.tagName === 'INPUT' && getInputType(element) === 'password') return true;
    const tokens = getAutocompleteTokens(element);
    if (tokens.some((token) => SENSITIVE_AUTOCOMPLETE.has(token) || token.startsWith('cc-'))) return true;
    const haystack = [
      element.getAttribute('name'),
      element.getAttribute('id'),
      element.getAttribute('aria-label'),
      element.getAttribute('placeholder'),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return /(?:^|[\s_.-])(password|passwd|pwd|passcode|cvv|cvc|cardnumber|card-number|iban|пароль|карт[аы]|cvv)(?:$|[\s_.-])/.test(haystack);
  }

  function isSearchInput(element) {
    if (!isElement(element)) return false;
    const tag = element.tagName;
    if (!['INPUT', 'TEXTAREA'].includes(tag)) return false;
    const type = getInputType(element);
    if (['hidden', 'password', 'email', 'tel', 'number', 'file', 'checkbox', 'radio', 'submit', 'button'].includes(type)) {
      return false;
    }
    if (type === 'search') return true;
    const role = String(element.getAttribute('role') || '').toLowerCase();
    if (role === 'searchbox') return true;

    const form = element.form || element.closest('form');
    if (form) {
      const formRole = String(form.getAttribute('role') || '').toLowerCase();
      if (formRole === 'search') return true;
      const action = String(form.getAttribute('action') || '').toLowerCase();
      if (/(?:^|[/.?&=_-])(search|find|query|results?)(?:$|[/.?&=_-])/.test(action)) return true;
    }

    const descriptor = [
      element.getAttribute('name'),
      element.getAttribute('id'),
      element.getAttribute('class'),
      element.getAttribute('placeholder'),
      element.getAttribute('aria-label'),
      element.getAttribute('title'),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return /(?:^|[\s_.-])(search|searchbox|query|q|find|lookup|поиск|найти|искать|запрос)(?:$|[\s_.-])/.test(descriptor);
  }

  function isEditableElement(element) {
    if (!isElement(element)) return false;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)) return !isDisabled(element) && !element.readOnly;
    return element.isContentEditable === true;
  }

  function getHref(element) {
    if (!isElement(element)) return '';
    const raw = element.getAttribute('href');
    if (!raw) return '';
    try {
      const resolved = new URL(raw, element.ownerDocument.baseURI).href;
      return truncate(resolved, 400);
    } catch {
      return truncate(raw, 400);
    }
  }

  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
  }

  function getCssPath(element) {
    if (!isElement(element)) return '';
    const parts = [];
    let node = element;
    let depth = 0;
    while (node && node.nodeType === 1 && node !== node.ownerDocument.documentElement && depth < 5) {
      let part = node.tagName.toLowerCase();
      const id = node.getAttribute('id');
      if (id) {
        part += `#${cssEscape(id)}`;
        parts.unshift(part);
        break;
      }
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
      depth += 1;
    }
    return parts.join(' > ');
  }

  /**
   * Collector for Element -> ref mappings. Refs stay stable for the lifetime
   * of the page so the model can refer to an element across several tool calls.
   */
  const refByElement = new WeakMap();
  const elementByRef = new Map();
  let nextRefNumber = 1;

  function getOrCreateRef(element) {
    if (!isElement(element)) return '';
    const existing = refByElement.get(element);
    if (existing) return existing;
    const ref = `e${nextRefNumber}`;
    nextRefNumber += 1;
    refByElement.set(element, ref);
    elementByRef.set(ref, element);
    return ref;
  }

  function resolveRef(ref) {
    const value = String(ref ?? '').trim();
    if (!value) return null;
    const element = elementByRef.get(value);
    if (!element) return null;
    if (!element.isConnected) {
      elementByRef.delete(value);
      return null;
    }
    return element;
  }

  function pruneRegistry(limit = 600) {
    if (elementByRef.size <= limit) return;
    for (const [ref, element] of elementByRef) {
      if (!element.isConnected) elementByRef.delete(ref);
    }
  }

  function describeElement(element) {
    if (!isElement(element)) return 'element';
    const tag = element.tagName.toLowerCase();
    const name = getAccessibleName(element, { maxLength: 80 });
    const role = getElementRole(element);
    return truncate(`${role || tag} «${name}»`, 120);
  }

  function getSelectedText() {
    const selection = global.getSelection?.();
    const text = selection ? selection.toString() : '';
    return truncate(collapseSpaces(text), 4000);
  }

  ATP.dom = {
    SKIP_TEXT_TAGS,
    BLOCK_TAGS,
    BLOCK_CLONE_REMOVE,
    INTERACTIVE_SELECTOR,
    makeError,
    normalizeWhitespace,
    collapseSpaces,
    truncate,
    isElement,
    isVisible,
    isDisabled,
    getAssociatedLabels,
    getAccessibleName,
    getElementRole,
    getInputType,
    getAutocompleteTokens,
    isSensitiveElement,
    isSearchInput,
    isEditableElement,
    getHref,
    getCssPath,
    getOrCreateRef,
    resolveRef,
    pruneRegistry,
    describeElement,
    getSelectedText,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
