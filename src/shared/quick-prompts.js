/**
 * Ready-to-send prompts behind the quick action buttons in the popup and
 * side panel. Keeping them in one place guarantees identical behaviour.
 */

import { QUICK_MODES } from './constants.js';

const PROMPT_KEYS = Object.freeze({
  [QUICK_MODES.where]: 'quickWherePrompt',
  [QUICK_MODES.whatToDo]: 'quickWhatPrompt',
  [QUICK_MODES.translate]: 'quickTranslatePrompt',
  [QUICK_MODES.summarize]: 'quickSummarizePrompt',
  [QUICK_MODES.translateSelection]: 'translateSelectionPrompt',
});

const ACTION_DEFINITIONS = Object.freeze([
  {
    mode: QUICK_MODES.where,
    icon: 'compass',
    titleKey: 'quickWhereTitle',
    descriptionKey: 'quickWhereDesc',
  },
  {
    mode: QUICK_MODES.whatToDo,
    icon: 'route',
    titleKey: 'quickWhatTitle',
    descriptionKey: 'quickWhatDesc',
  },
  {
    mode: QUICK_MODES.translate,
    icon: 'languages',
    titleKey: 'quickTranslateTitle',
    descriptionKey: 'quickTranslateDesc',
  },
  {
    mode: QUICK_MODES.summarize,
    icon: 'sparkles',
    titleKey: 'quickSummarizeTitle',
    descriptionKey: 'quickSummarizeDesc',
  },
]);

/** Prompt text for one quick mode, localized through the supplied translator. */
export function getQuickPrompt(mode, t) {
  const key = PROMPT_KEYS[mode];
  return key && typeof t === 'function' ? t(key) : '';
}

/** Localized quick actions for cards, popup buttons and welcome suggestions. */
export function getQuickActions(t) {
  return ACTION_DEFINITIONS.map((definition) => ({
    mode: definition.mode,
    icon: definition.icon,
    title: t(definition.titleKey),
    description: t(definition.descriptionKey),
    prompt: getQuickPrompt(definition.mode, t),
  }));
}
