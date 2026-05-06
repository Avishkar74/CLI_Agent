// src/core/schemaValidator.js
// JSON schema validation with detailed error reporting
// Validates structured responses from Ollama against expected schemas

/**
 * Validate object against schema
 * Provides detailed error messages for debugging
 *
 * @param {object} obj - Object to validate
 * @param {object} schema - JSON schema to validate against
 * @param {string} schemaName - Name of schema for error messages
 * @returns {object} {valid: boolean, errors: string[], value: object|null}
 */
export function validateSchema(obj, schema, schemaName = 'unknown') {
  const errors = [];

  // Check root type
  if (schema.type) {
    const actualType = Array.isArray(obj) ? 'array' : typeof obj;
    if (actualType !== schema.type) {
      errors.push(
        `Expected type "${schema.type}" but got "${actualType}" for ${schemaName}`
      );
      return { valid: false, errors, value: null };
    }
  }

  // Check required properties
  if (schema.required && typeof obj === 'object' && obj !== null && !Array.isArray(obj)) {
    for (const required of schema.required) {
      if (!(required in obj)) {
        errors.push(`Missing required property "${required}" in ${schemaName}`);
      }
    }
  }

  // Validate properties
  if (schema.properties && typeof obj === 'object' && obj !== null && !Array.isArray(obj)) {
    for (const [key, value] of Object.entries(obj)) {
      const propSchema = schema.properties[key];

      if (propSchema) {
        // Check type
        if (propSchema.type) {
          const actualType = Array.isArray(value) ? 'array' : typeof value;
          if (actualType !== propSchema.type) {
            errors.push(
              `Property "${key}" expected type "${propSchema.type}" but got "${actualType}"`
            );
          }
        }

        // Recursively validate nested objects
        if (propSchema.properties && typeof value === 'object' && value !== null) {
          const nestedValidation = validateSchema(value, propSchema, `${schemaName}.${key}`);
          if (!nestedValidation.valid) {
            errors.push(...nestedValidation.errors);
          }
        }

        // Validate array items
        if (propSchema.items && Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) {
            const itemValidation = validateSchema(
              value[i],
              propSchema.items,
              `${schemaName}.${key}[${i}]`
            );
            if (!itemValidation.valid) {
              errors.push(...itemValidation.errors);
            }
          }
        }
      }
    }
  }

  // Validate array items
  if (schema.items && Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const itemValidation = validateSchema(obj[i], schema.items, `${schemaName}[${i}]`);
      if (!itemValidation.valid) {
        errors.push(...itemValidation.errors);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    value: errors.length === 0 ? obj : null,
  };
}

/**
 * Validate and parse JSON string against schema
 *
 * @param {string} jsonStr - JSON string to parse and validate
 * @param {object} schema - Schema to validate against
 * @param {string} schemaName - Name for error messages
 * @returns {object} {valid: boolean, errors: string[], value: any}
 */
export function validateJsonString(jsonStr, schema, schemaName = 'unknown') {
  try {
    const parsed = JSON.parse(jsonStr);
    return validateSchema(parsed, schema, schemaName);
  } catch (parseError) {
    return {
      valid: false,
      errors: [`JSON parse error: ${parseError.message}`],
      value: null,
    };
  }
}

/**
 * Common schema definitions for reuse
 */
export const COMMON_SCHEMAS = {
  // Generic error response
  error: {
    type: 'object',
    properties: {
      error: { type: 'string' },
      details: { type: 'string' },
      code: { type: 'string' },
    },
    required: ['error'],
  },

  // Tool call response
  toolCall: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      params: { type: 'object' },
      reasoning: { type: 'string' },
    },
    required: ['tool_name', 'params'],
  },

  // Tool calls array
  toolCalls: {
    type: 'object',
    properties: {
      tool_calls: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tool_name: { type: 'string' },
            params: { type: 'object' },
            reasoning: { type: 'string' },
          },
          required: ['tool_name', 'params'],
        },
      },
    },
    required: ['tool_calls'],
  },

  // Analysis response
  analysis: {
    type: 'object',
    properties: {
      summary: { type: 'string' },
      findings: { type: 'array' },
      recommendations: { type: 'array' },
      confidence: { type: 'number' },
    },
    required: ['summary'],
  },
};

/**
 * Create a schema from type definition
 * Helper for building new schemas
 *
 * @param {string} type - 'object', 'array', 'string', 'number', 'boolean'
 * @param {object} properties - For objects, key-value schema definitions
 * @param {Array} required - Required properties for objects
 * @returns {object} Schema object
 */
export function createSchema(type, properties = {}, required = []) {
  const schema = { type };

  if (type === 'object') {
    schema.properties = properties;
    if (required.length > 0) schema.required = required;
  }

  return schema;
}

/**
 * Create an array schema
 *
 * @param {object} itemSchema - Schema for array items
 * @returns {object} Array schema
 */
export function arrayOf(itemSchema) {
  return {
    type: 'array',
    items: itemSchema,
  };
}

/**
 * Create an object schema with required fields
 *
 * @param {object} properties - {key: schema, ...}
 * @param {Array<string>} required - Required keys
 * @returns {object} Object schema
 */
export function objectOf(properties, required = []) {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 && { required }),
  };
}

export default {
  validateSchema,
  validateJsonString,
  COMMON_SCHEMAS,
  createSchema,
  arrayOf,
  objectOf,
};
