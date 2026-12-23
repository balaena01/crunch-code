// Shared by harnesses and the MCP host. Keep this module independent of settings and CLI initialization.
import { redactSecretFields, SECRET_FIELD_NAME } from './secret-fields.js';

export const CU_MCP_SERVER = 'crunch-mouse';

function cleanFields(value, sensitive, depth = 0) {
  if (depth > 16) return '[REDACTED]';
  if (typeof value === 'string') return redactSecretFields(value);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => cleanFields(item, sensitive, depth + 1));
  const privateInput = sensitive || value.sensitive === true;
  const clean = { ...value };
  for (const [key, item] of Object.entries(value)) {
    if ((privateInput && (['text', 'key', 'value'].includes(key) || (key === 'condition' && typeof item === 'string'))) ||
        (SECRET_FIELD_NAME.test(key) && item != null && typeof item !== 'boolean' && item !== '')) {
      clean[key] = '[REDACTED]';
    } else clean[key] = cleanFields(item, privateInput, depth + 1);
  }
  return clean;
}

export function sanitizeToolCallArgs(name, args, { sensitiveWindow = false } = {}) {
  // Propagate privacy through wait_until.condition.text and lazy ACP wrappers even before the name arrives.
  const redactAll = args?.sensitive === true || sensitiveWindow;
  const clean = cleanFields(args || {}, redactAll);
  // Early ACP notifications may omit the tool name. Mask every supplied input field.
  if (redactAll) {
    if (name === 'type_text' || clean.text !== undefined) clean.text = '[REDACTED]';
    if (name === 'press_key' || clean.key !== undefined) clean.key = '[REDACTED]';
    if ((name === 'invoke_element' && clean.action === 'set_value') || clean.value !== undefined) clean.value = '[REDACTED]';
  }
  return clean;
}

export function shownEquipmentArgs(mouse, eq, args) {
  if (eq?.id !== CU_MCP_SERVER) return args;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return {}; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  return mouse?.sanitize?.(eq.tool, args) ?? sanitizeToolCallArgs(eq.tool, args);
}
