/**
 * Tool permission policy: which tools only read, which mutate the page and
 * therefore need explicit user confirmation before running.
 */

export const READ_ONLY_TOOLS = Object.freeze([
  'get_page_context',
  'find_on_page',
  'scroll_page',
]);

export const CONFIRMATION_TOOLS = Object.freeze([
  'click_element',
  'type_text',
  'select_option',
  'press_key',
  'navigate',
]);

export const ALL_TOOL_NAMES = Object.freeze([...READ_ONLY_TOOLS, ...CONFIRMATION_TOOLS]);

export function isKnownTool(name) {
  return ALL_TOOL_NAMES.includes(name);
}

export function isConfirmationTool(name) {
  return CONFIRMATION_TOOLS.includes(name);
}

/**
 * Mutating tools ask for confirmation unless the user explicitly disabled it
 * in settings. `confirmActions` defaults to true.
 */
export function toolRequiresConfirmation(toolName, settings) {
  if (!isConfirmationTool(toolName)) return false;
  return settings?.behavior?.confirmActions !== false;
}

/** Build a compact, display-safe copy of tool arguments for UI events. */
export function sanitizeArguments(args, maxStringLength = 400) {
  if (!args || typeof args !== 'object') return {};
  const result = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string') {
      result[key] = value.length > maxStringLength ? `${value.slice(0, maxStringLength - 1)}…` : value;
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      result[key] = value;
    } else if (Array.isArray(value)) {
      result[key] = value.slice(0, 10);
    } else if (value && typeof value === 'object') {
      result[key] = sanitizeArguments(value, maxStringLength);
    }
  }
  return result;
}
