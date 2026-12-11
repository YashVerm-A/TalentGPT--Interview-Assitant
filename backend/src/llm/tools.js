/**
 * Tool schema conversion helpers.
 *
 * The registry exposes Anthropic-style `{ name, description, input_schema }`.
 * Every provider adapter converts from that single shape, so adding a provider
 * never requires touching the nine tool definitions.
 */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Remove JSON Schema features some providers reject. */
export function sanitizeJsonSchema(schema) {
  if (Array.isArray(schema)) return schema.map(sanitizeJsonSchema);
  if (!isPlainObject(schema)) return schema;

  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (['additionalProperties', '$schema', '$defs', 'definitions'].includes(key)) continue;
    if (key === 'default') continue;
    if (key === 'properties' && isPlainObject(value)) {
      out.properties = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, sanitizeJsonSchema(child)])
      );
    } else if (key === 'items') {
      out.items = sanitizeJsonSchema(value);
    } else if (['anyOf', 'oneOf', 'allOf'].includes(key) && Array.isArray(value)) {
      out[key] = value.map(sanitizeJsonSchema);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function toOpenAiTools(tools = []) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: sanitizeJsonSchema(tool.input_schema || tool.inputSchema || { type: 'object', properties: {} })
    }
  }));
}

export function toGeminiTools(tools = []) {
  if (!tools.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: sanitizeJsonSchema(
          tool.input_schema || tool.inputSchema || { type: 'object', properties: {} }
        )
      }))
    }
  ];
}

export function toAnthropicTools(tools = []) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema || tool.inputSchema || { type: 'object', properties: {} }
  }));
}

/** Safely parse a JSON string; returns `undefined` on malformed input. */
export function parseJsonObject(raw) {
  if (isPlainObject(raw)) return raw;
  if (raw === undefined || raw === null || raw === '') return {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
