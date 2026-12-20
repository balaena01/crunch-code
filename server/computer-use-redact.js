// Shared by harnesses and the MCP host. Keep this module independent of settings and CLI initialization.
export const CU_MCP_SERVER = 'crunch-mouse';

export function sanitizeToolCallArgs(name, args, { sensitiveWindow = false } = {}) {
  const clean = { ...(args || {}) };
  const redactAll = clean.sensitive === true || sensitiveWindow;
  // Early ACP notifications may omit the tool name. Mask every supplied input field.
  if (redactAll) {
    if (name === 'type_text' || clean.text !== undefined) clean.text = '[REDACTED]';
    if (name === 'press_key' || clean.key !== undefined) clean.key = '[REDACTED]';
    if ((name === 'invoke_element' && clean.action === 'set_value') || clean.value !== undefined) clean.value = '[REDACTED]';
  }
  if (Array.isArray(clean.actions)) {
    // Mask fields directly for both op and type steps, including unknown operations.
    clean.actions = clean.actions.map((step) => {
      if (!step || typeof step !== 'object') return step;
      if (redactAll || step.sensitive === true) {
        return {
          ...step,
          ...(step.text !== undefined ? { text: '[REDACTED]' } : {}),
          ...(step.key !== undefined ? { key: '[REDACTED]' } : {}),
          ...(step.value !== undefined ? { value: '[REDACTED]' } : {}),
        };
      }
      return step;
    });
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
