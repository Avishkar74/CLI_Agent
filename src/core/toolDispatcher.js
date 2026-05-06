// src/core/toolDispatcher.js
// Structured tool dispatch using Ollama JSON schema instead of regex parsing
// Provides deterministic, validated tool calls with built-in retry logic

import { chatStructured } from '../models/ollamaClient.js';

/**
 * Tool call schema enforced by Ollama
 * All tool calls must match this structure
 */
const TOOL_DISPATCH_SCHEMA = {
  type: 'object',
  properties: {
    tool_calls: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tool_name: {
            type: 'string',
            description: 'Name of the tool to call',
          },
          params: {
            type: 'object',
            description: 'Tool parameters',
          },
          reasoning: {
            type: 'string',
            description: 'Why this tool is being called',
          },
        },
        required: ['tool_name', 'params'],
      },
    },
  },
  required: ['tool_calls'],
};

/**
 * Dispatch a structured tool call request to Ollama
 * Returns validated tool calls or throws on schema violation
 *
 * @param {string} systemPrompt - Agent system prompt with tool definitions
 * @param {string} userPrompt - User request
 * @param {number} maxRetries - Max retries on malformed response
 * @returns {Promise<Array>} Array of validated tool calls [{tool_name, params, reasoning}, ...]
 * @throws {Error} If Ollama fails, schema validation fails after retries, or response is unparseable
 */
export async function dispatchStructuredToolCall(
  systemPrompt,
  userPrompt,
  maxRetries = 3
) {
  let lastError;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      // Call Ollama with schema enforcement
      const response = await chatStructured(
        systemPrompt,
        userPrompt,
        TOOL_DISPATCH_SCHEMA,
        'mistral' // Use Mistral for structured output (supports JSON schema)
      );

      // Validate schema was applied
      if (!response || typeof response !== 'object') {
        throw new Error('Ollama returned non-object response');
      }

      // Extract tool_calls array
      const toolCalls = response.tool_calls;
      if (!Array.isArray(toolCalls)) {
        throw new Error('Response tool_calls is not an array');
      }

      // Validate each tool call has required fields
      for (const call of toolCalls) {
        if (!call.tool_name || typeof call.tool_name !== 'string') {
          throw new Error(`Invalid tool_name in call: ${JSON.stringify(call)}`);
        }
        if (!call.params || typeof call.params !== 'object') {
          throw new Error(`Invalid params in call: ${JSON.stringify(call)}`);
        }
      }

      return toolCalls;
    } catch (error) {
      lastError = error;

      if (attempt < maxRetries) {
        // Retry with clarifying prompt
        const clarification = `
Previous attempt failed: ${error.message}

Please ensure your response is valid JSON matching this format:
{
  "tool_calls": [
    {
      "tool_name": "tool_name_here",
      "params": { ... },
      "reasoning": "why this call is needed"
    }
  ]
}

Try again:`;

        userPrompt = clarification;
      }
    }
  }

  // All retries exhausted
  throw new Error(
    `Tool dispatch failed after ${maxRetries} retries. Last error: ${lastError.message}`
  );
}

/**
 * Validate a tool call against schema
 * Used before executing tool in agent
 *
 * @param {object} toolCall - Tool call object {tool_name, params, reasoning}
 * @returns {boolean} True if valid
 * @throws {Error} If invalid
 */
export function validateToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') {
    throw new Error('Tool call must be an object');
  }

  if (typeof toolCall.tool_name !== 'string' || !toolCall.tool_name.trim()) {
    throw new Error(`Invalid tool_name: ${toolCall.tool_name}`);
  }

  if (!toolCall.params || typeof toolCall.params !== 'object') {
    throw new Error(`Invalid params for ${toolCall.tool_name}: ${toolCall.params}`);
  }

  return true;
}

/**
 * Parse tool call from unstructured text (fallback for emergency cases)
 * ONLY used if structured dispatch completely fails
 * Much simpler and safer than complex regex patterns
 *
 * @param {string} text - Unstructured text potentially containing tool calls
 * @returns {Array} Array of extracted tool calls (may be empty if none found)
 */
export function parseToolCallsEmergencyFallback(text) {
  if (!text || typeof text !== 'string') return [];

  const calls = [];

  // Look for obvious JSON array patterns
  const jsonMatch = text.match(/\[\s*{[\s\S]*}\s*\]/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (Array.isArray(parsed)) {
        // Validate each item has tool_name and params
        for (const item of parsed) {
          if (item.tool_name && item.params) {
            calls.push(item);
          }
        }
      }
    } catch (e) {
      // JSON parse failed, continue
    }
  }

  // Look for individual tool calls in JSON format
  const toolCallPattern = /{[^}]*"tool_name"[^}]*}/g;
  for (const match of text.matchAll(toolCallPattern)) {
    try {
      const parsed = JSON.parse(match[0]);
      if (parsed.tool_name && parsed.params) {
        calls.push(parsed);
      }
    } catch (e) {
      // Skip malformed JSON
    }
  }

  return calls;
}

/**
 * Format tool definitions for agent system prompt
 * Creates clear, parseable tool documentation
 *
 * @param {Array<object>} tools - Array of tool definitions [{name, description, params}, ...]
 * @returns {string} Formatted tool documentation
 */
export function formatToolsForPrompt(tools) {
  if (!Array.isArray(tools) || tools.length === 0) {
    return 'No tools available.';
  }

  let output = 'Available tools (respond with valid JSON matching the schema):\n\n';

  for (const tool of tools) {
    output += `**${tool.name}**\n`;
    output += `Description: ${tool.description}\n`;
    output += `Parameters:\n`;

    if (tool.params && typeof tool.params === 'object') {
      for (const [key, def] of Object.entries(tool.params)) {
        output += `  - ${key} (${def.type}): ${def.description}\n`;
      }
    }

    output += '\n';
  }

  output += '\nRespond with JSON array of tool calls:\n';
  output += JSON.stringify(
    {
      tool_calls: [
        {
          tool_name: 'example_tool',
          params: { param1: 'value1' },
          reasoning: 'Why this tool is needed',
        },
      ],
    },
    null,
    2
  );

  return output;
}

export default {
  dispatchStructuredToolCall,
  validateToolCall,
  parseToolCallsEmergencyFallback,
  formatToolsForPrompt,
  TOOL_DISPATCH_SCHEMA,
};
