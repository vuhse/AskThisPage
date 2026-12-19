/**
 * Shared constants used by the service worker, extension pages and tests.
 * Keep this module free of browser API calls at import time.
 */

export const APP_NAME = 'AskThisPage';
export const APP_VERSION = '0.1.0';

export const PORT_NAME = 'ask-panel';

export const STORAGE_KEYS = Object.freeze({
  settings: 'atp.settings.v1',
  pendingIntent: 'atp.pendingIntent.v1',
});

export const RUNTIME_MESSAGES = Object.freeze({
  pageGetContext: 'atp:page:getContext',
  providerTest: 'atp:provider:test',
  panelIntent: 'atp:panel:intent',
  contentPing: 'atp:content:ping',
  contentGetContext: 'atp:content:getContext',
  contentFind: 'atp:content:find',
  contentFindStep: 'atp:content:findStep',
  contentFindClear: 'atp:content:findClear',
  contentAction: 'atp:content:action',
});

export const PORT_MESSAGES = Object.freeze({
  ask: 'ask',
  abort: 'abort',
  confirm: 'confirm',
  event: 'event',
});

export const EVENT_TYPES = Object.freeze({
  status: 'status',
  toolStart: 'tool_start',
  toolResult: 'tool_result',
  confirmationRequest: 'confirmation_request',
  done: 'done',
  error: 'error',
});

export const QUICK_MODES = Object.freeze({
  ask: 'ask',
  where: 'where',
  whatToDo: 'whatToDo',
  translate: 'translate',
  summarize: 'summarize',
  translateSelection: 'translateSelection',
});

export const LIMITS = Object.freeze({
  maxSteps: Object.freeze({ min: 1, max: 16, default: 8 }),
  maxContextChars: Object.freeze({ min: 2000, max: 40000, default: 14000 }),
  historyLimit: Object.freeze({ min: 2, max: 30, default: 12 }),
  promptMaxChars: 8000,
  answerPreviewChars: 600,
});

export const DEFAULT_TARGET_LANGUAGES = Object.freeze(['ru', 'en']);

/** Content-script actions that can be executed on the active tab. */
export const CONTENT_ACTION_TOOLS = Object.freeze([
  'scroll_page',
  'click_element',
  'type_text',
  'select_option',
  'press_key',
]);

/** Only these keys are accepted by the press_key tool. */
export const ALLOWED_KEYS = Object.freeze([
  'Enter',
  'Escape',
  'Tab',
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
]);

export const ACTION_SETTLE_MS = 650;
export const NAVIGATION_TIMEOUT_MS = 12000;
export const REQUEST_TIMEOUT_MS = 120000;

export const INTENT_TTL_MS = 2 * 60 * 1000;
