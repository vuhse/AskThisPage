/**
 * Page actions executed inside the active tab after user confirmation.
 * Loaded as a classic content script after dom-utils.js and extractor.js.
 */
(function initActions(global) {
  'use strict';

  const ATP = (global.__AskThisPage ||= {});
  if (ATP.actions) return;
  const D = ATP.dom;
  if (!D) throw new Error('AskThisPage dom-utils must be loaded before actions');

  const ALLOWED_KEYS = new Set([
    'Enter', 'Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Backspace',
  ]);
  const KEY_CODES = {
    Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace',
    ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
  };
  const ALLOWED_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'number', '']);
  const SUBMIT_BUTTON_LABEL_RE = /^(search|find|go|submit|ok|поиск|найти|искать|запрос|перейти|ок)$/i;

  function requireRef(ref) {
    const element = D.resolveRef(ref);
    if (!element) {
      throw D.makeError('NOT_FOUND', `Element ref "${String(ref ?? '')}" was not found. Refresh the page context.`);
    }
    if (!D.isVisible(element)) {
      throw D.makeError('NOT_VISIBLE', 'The target element is not visible.');
    }
    return element;
  }

  function scrollIntoViewSafe(element) {
    try {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    } catch {
      try {
        element.scrollIntoView();
      } catch {
        // Ignore scroll failures; the action can still proceed.
      }
    }
  }

  function setNativeValue(element, value) {
    const tag = element.tagName;
    let prototype = null;
    if (tag === 'INPUT') prototype = global.HTMLInputElement?.prototype;
    else if (tag === 'TEXTAREA') prototype = global.HTMLTextAreaElement?.prototype;
    const setter = prototype ? Object.getOwnPropertyDescriptor(prototype, 'value')?.set : null;
    if (setter) setter.call(element, value);
    else element.value = value;
  }

  function dispatchInputEvents(element, text) {
    try {
      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertText',
        data: text,
      }));
    } catch {
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function findNearbySubmitButton(element) {
    const form = element.form || element.closest('form');
    let candidates = [];
    if (form) {
      candidates = Array.from(form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])'));
    } else {
      let container = element.parentElement;
      for (let depth = 0; depth < 3 && container && !candidates.length; depth += 1) {
        candidates = Array.from(container.querySelectorAll('button, input[type="submit"], [role="button"]'));
        container = container.parentElement;
      }
    }
    for (const candidate of candidates) {
      if (!D.isVisible(candidate) || D.isDisabled(candidate)) continue;
      const type = D.getInputType(candidate);
      if (type === 'reset' || type === 'button') continue;
      if (candidate.getAttribute('type') === 'submit') return candidate;
      if (candidate.tagName === 'BUTTON' && !candidate.getAttribute('type')) return candidate;
      if (candidate.tagName === 'INPUT' && type === 'submit') return candidate;
      const label = D.getAccessibleName(candidate, { maxLength: 80 });
      if (SUBMIT_BUTTON_LABEL_RE.test(label)) return candidate;
    }
    return null;
  }

  /**
   * Submit the form around an input, preferring requestSubmit so constraint
   * validation and submit events behave like a real user submission.
   */
  function submitFromElement(element) {
    const form = element.form || element.closest('form');
    if (form) {
      const submitter = findNearbySubmitButton(element);
      try {
        if (typeof form.requestSubmit === 'function') {
          if (submitter && (submitter.tagName === 'BUTTON' || submitter.tagName === 'INPUT')) {
            form.requestSubmit(submitter);
          } else {
            form.requestSubmit();
          }
          return { submitted: true, method: 'form' };
        }
        if (typeof form.submit === 'function') {
          form.submit();
          return { submitted: true, method: 'form' };
        }
      } catch {
        // Fall through to keyboard/button activation below.
      }
    }
    const button = findNearbySubmitButton(element);
    if (button) {
      button.click();
      return { submitted: true, method: 'button' };
    }
    dispatchKey(element, 'Enter');
    return { submitted: false, method: 'synthetic-enter' };
  }

  function dispatchKey(element, key) {
    const code = KEY_CODES[key] || key;
    const options = { key, code, bubbles: true, cancelable: true, composed: true };
    const down = new KeyboardEvent('keydown', options);
    element.dispatchEvent(down);
    if (key === 'Enter') {
      element.dispatchEvent(new KeyboardEvent('keypress', options));
    }
    element.dispatchEvent(new KeyboardEvent('keyup', options));
    return !down.defaultPrevented;
  }

  function clickElement(args = {}) {
    const target = requireRef(args.ref);
    if (D.isDisabled(target)) {
      throw D.makeError('DISABLED', 'The target element is disabled.');
    }
    scrollIntoViewSafe(target);
    const description = D.describeElement(target);
    const href = target.tagName === 'A' ? D.getHref(target) : '';
    if (typeof target.click === 'function') {
      target.click();
    } else {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: global }));
    }
    return {
      ok: true,
      action: 'click_element',
      target: description,
      href: href || undefined,
      note: 'Clicked. The page may be updating or navigating.',
    };
  }

  function typeText(args = {}) {
    const target = requireRef(args.ref);
    if (D.isSensitiveElement(target)) {
      throw D.makeError('SENSITIVE_FIELD', 'Typing into password, OTP and payment fields is blocked.');
    }
    if (D.isDisabled(target)) {
      throw D.makeError('DISABLED', 'The target field is disabled.');
    }
    const text = String(args.text ?? '');
    if (text.length > 4000) {
      throw D.makeError('INVALID_ARGUMENT', 'Text is too long (maximum 4000 characters).');
    }
    const clear = args.clear !== false;
    scrollIntoViewSafe(target);

    const tag = target.tagName;
    const isContentEditable = target.isContentEditable === true;
    if (tag === 'INPUT') {
      const type = D.getInputType(target);
      if (!ALLOWED_INPUT_TYPES.has(type)) {
        throw D.makeError('NOT_EDITABLE', `Input type "${type}" is not supported for typing.`);
      }
      if (target.readOnly) throw D.makeError('NOT_EDITABLE', 'The input is read-only.');
      const nextValue = clear ? text : `${target.value || ''}${text}`;
      target.focus({ preventScroll: true });
      setNativeValue(target, nextValue);
      dispatchInputEvents(target, text);
    } else if (tag === 'TEXTAREA') {
      if (target.readOnly) throw D.makeError('NOT_EDITABLE', 'The textarea is read-only.');
      const nextValue = clear ? text : `${target.value || ''}${text}`;
      target.focus({ preventScroll: true });
      setNativeValue(target, nextValue);
      dispatchInputEvents(target, text);
    } else if (isContentEditable) {
      target.focus({ preventScroll: true });
      const nextValue = clear ? text : `${target.textContent || ''}${text}`;
      target.textContent = nextValue;
      dispatchInputEvents(target, text);
    } else {
      throw D.makeError('NOT_EDITABLE', 'The target element does not accept text input.');
    }

    let submitted = false;
    let submitMethod = null;
    if (args.submit === true) {
      // Plain Enter in a search box should submit; textareas get a newline instead.
      const submitResult = submitFromElement(target);
      submitted = submitResult.submitted;
      submitMethod = submitResult.method;
    }

    return {
      ok: true,
      action: 'type_text',
      target: D.describeElement(target),
      fieldType: tag === 'INPUT' ? D.getInputType(target) || 'text' : tag.toLowerCase(),
      textLength: text.length,
      submitted,
      submitMethod,
      note: submitted ? 'Text entered and form submitted. The page may be updating.' : 'Text entered.',
    };
  }

  function selectOption(args = {}) {
    const target = requireRef(args.ref);
    if (target.tagName !== 'SELECT') {
      throw D.makeError('NOT_SELECT', 'The target element is not a <select> control.');
    }
    if (D.isSensitiveElement(target)) {
      throw D.makeError('SENSITIVE_FIELD', 'Changing payment or verification selects is blocked.');
    }
    if (D.isDisabled(target)) {
      throw D.makeError('DISABLED', 'The select control is disabled.');
    }
    const wanted = D.collapseSpaces(args.option ?? '');
    if (!wanted) throw D.makeError('INVALID_ARGUMENT', 'Option must not be empty.');
    const options = Array.from(target.options || []);
    const lower = wanted.toLowerCase();
    let chosen = options.find((option) => option.value === wanted)
      || options.find((option) => D.collapseSpaces(option.label || option.textContent || '').toLowerCase() === lower)
      || options.find((option) => D.collapseSpaces(option.label || option.textContent || '').toLowerCase().includes(lower));
    if (!chosen) {
      throw D.makeError('OPTION_NOT_FOUND', `Option "${wanted}" was not found in the select control.`);
    }
    scrollIntoViewSafe(target);
    target.focus({ preventScroll: true });
    target.value = chosen.value;
    if (target.selectedIndex < 0) target.selectedIndex = options.indexOf(chosen);
    target.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      action: 'select_option',
      target: D.describeElement(target),
      option: D.truncate(D.collapseSpaces(chosen.label || chosen.textContent || chosen.value), 120),
    };
  }

  function pressKey(args = {}) {
    const key = String(args.key ?? '');
    if (!ALLOWED_KEYS.has(key)) {
      throw D.makeError('INVALID_KEY', `Key "${key}" is not allowed.`);
    }
    const target = args.ref ? requireRef(args.ref) : (document.activeElement || document.body);
    if (!target) throw D.makeError('NOT_FOUND', 'No focused element to send the key to.');
    if (D.isDisabled(target)) throw D.makeError('DISABLED', 'The target element is disabled.');
    scrollIntoViewSafe(target);
    if (typeof target.focus === 'function') target.focus({ preventScroll: true });
    dispatchKey(target, key);

    let submitted = false;
    let submitMethod = null;
    if (key === 'Enter' && target.tagName !== 'TEXTAREA') {
      const form = target.form || target.closest?.('form');
      if (form) {
        const result = submitFromElement(target);
        submitted = result.submitted;
        submitMethod = result.method;
      } else {
        const button = findNearbySubmitButton(target);
        if (button) {
          button.click();
          submitted = true;
          submitMethod = 'button';
        }
      }
    }
    return {
      ok: true,
      action: 'press_key',
      key,
      target: D.describeElement(target),
      submitted,
      submitMethod,
    };
  }

  function scrollPage(args = {}) {
    const direction = String(args.direction ?? 'down');
    const rawAmount = Number(args.amount);
    const amount = Number.isFinite(rawAmount) ? Math.min(2000, Math.max(100, Math.round(rawAmount))) : 600;
    const pageHeight = Math.max(
      document.documentElement?.scrollHeight || 0,
      document.body?.scrollHeight || 0,
      global.innerHeight || 0,
    );
    const viewport = global.innerHeight || 0;
    const before = Math.round(global.scrollY || 0);
    let targetY = before;

    if (direction === 'top') targetY = 0;
    else if (direction === 'bottom') targetY = Math.max(0, pageHeight - viewport);
    else if (direction === 'up') targetY = Math.max(0, before - amount);
    else targetY = Math.min(Math.max(0, pageHeight - viewport), before + amount);

    try {
      global.scrollTo({ top: targetY, behavior: 'smooth' });
    } catch {
      global.scrollTo(0, targetY);
    }
    return {
      ok: true,
      action: 'scroll_page',
      direction,
      previousY: before,
      targetY: Math.round(targetY),
      pageHeight,
      viewportHeight: viewport,
      atTop: targetY <= 0,
      atBottom: targetY + viewport >= pageHeight - 2,
    };
  }

  function run(tool, args = {}) {
    const safeArgs = args && typeof args === 'object' ? args : {};
    switch (tool) {
      case 'click_element': return clickElement(safeArgs);
      case 'type_text': return typeText(safeArgs);
      case 'select_option': return selectOption(safeArgs);
      case 'press_key': return pressKey(safeArgs);
      case 'scroll_page': return scrollPage(safeArgs);
      default:
        throw D.makeError('UNKNOWN_TOOL', `Unknown page action: ${String(tool)}`);
    }
  }

  ATP.actions = {
    run,
    clickElement,
    typeText,
    selectOption,
    pressKey,
    scrollPage,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
