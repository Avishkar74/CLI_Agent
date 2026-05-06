// src/core/secureToolExecution.js
// Secure wrapper for agent tool execution with path traversal protection
// Validates all tool calls before execution

import { safeResolveOutputPath } from '../utils/fileSystem.js';
import { validateToolCall } from './toolDispatcher.js';
import { logger } from '../utils/logger.js';

/**
 * Whitelist of allowed tool names that agent can execute
 * All other tool calls are rejected
 */
const ALLOWED_TOOLS = new Set([
  'fetch_webpage',
  'puppeteer_fetch',
  'puppeteer_extract_resources',
  'puppeteer_screenshot',
  'puppeteer_extract_styles',
  'fetch_webpage_full',
  'extract_resources',
  'analyze_css',
  'extract_text_content',
  'download_file',
  'download_assets_batch',
  'write_file',
  'read_file',
  'list_dir',
  'compare_screenshots',
  'extract_css_urls',
  'rewrite_asset_urls',
  'analyze_vision',
  'get_computed_styles',
]);

/**
 * Tool call execution context
 */
class ToolExecutionContext {
  constructor(toolName, params, reasoning = '') {
    this.toolName = toolName;
    this.params = params;
    this.reasoning = reasoning;
    this.executedAt = null;
    this.result = null;
    this.error = null;
    this.duration = 0;
  }

  /**
   * Mark execution complete
   */
  complete(result, durationMs) {
    this.executedAt = new Date();
    this.result = result;
    this.duration = durationMs;
  }

  /**
   * Mark execution failed
   */
  fail(error, durationMs) {
    this.executedAt = new Date();
    this.error = error;
    this.duration = durationMs;
  }
}

/**
 * Validate tool call is allowed and parameters are safe
 *
 * @param {object} toolCall - Tool call {tool_name, params, reasoning}
 * @returns {object} {valid: boolean, errors: string[]}
 */
export function validateToolCallSecurity(toolCall) {
  const errors = [];

  try {
    // 1. Validate structure
    validateToolCall(toolCall);
  } catch (error) {
    errors.push(`Invalid tool call structure: ${error.message}`);
    return { valid: false, errors };
  }

  const { tool_name, params } = toolCall;

  // 2. Check tool is whitelisted
  if (!ALLOWED_TOOLS.has(tool_name)) {
    errors.push(
      `Tool not whitelisted: ${tool_name}. Allowed tools: ${Array.from(ALLOWED_TOOLS).join(', ')}`
    );
    return { valid: false, errors };
  }

  // 3. Validate parameters based on tool
  if (tool_name === 'write_file' || tool_name === 'read_file') {
    if (!params.path || typeof params.path !== 'string') {
      errors.push(`${tool_name} requires 'path' parameter`);
    } else {
      // Validate path doesn't escape output directory
      try {
        safeResolveOutputPath(params.path);
      } catch (pathError) {
        errors.push(`Path traversal attempt blocked: ${pathError.message}`);
      }
    }

    if (tool_name === 'write_file') {
      if (!params.content || typeof params.content !== 'string') {
        errors.push('write_file requires string content parameter');
      }
      // Check content size is reasonable (e.g., max 10MB)
      if (params.content.length > 10 * 1024 * 1024) {
        errors.push('write_file content exceeds max size (10MB)');
      }
    }
  }

  // 4. Validate URL parameters
  if (
    tool_name === 'fetch_webpage' ||
    tool_name === 'puppeteer_fetch' ||
    tool_name === 'puppeteer_screenshot'
  ) {
    if (!params.url || typeof params.url !== 'string') {
      errors.push(`${tool_name} requires 'url' parameter`);
    } else {
      // Basic URL validation
      try {
        new URL(params.url);
      } catch (e) {
        errors.push(`Invalid URL: ${params.url}`);
      }

      // Reject file:// and data: URLs for security
      if (params.url.startsWith('file://') || params.url.startsWith('data:')) {
        errors.push(`Unsafe URL protocol: ${params.url}`);
      }
    }
  }

  // 5. Validate numeric parameters
  if (tool_name === 'compare_screenshots') {
    if (params.threshold !== undefined && (typeof params.threshold !== 'number' || params.threshold < 0 || params.threshold > 1)) {
      errors.push('compare_screenshots threshold must be between 0 and 1');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Execute a validated tool call
 * Routes to the appropriate tool module
 *
 * @param {object} toolCall - Tool call object
 * @param {object} toolModules - Map of tool name to module with execute function
 * @returns {Promise<ToolExecutionContext>} Execution result
 */
export async function executeSecureToolCall(toolCall, toolModules) {
  const context = new ToolExecutionContext(
    toolCall.tool_name,
    toolCall.params,
    toolCall.reasoning
  );

  const startTime = Date.now();

  try {
    // 1. Validate security
    const securityCheck = validateToolCallSecurity(toolCall);
    if (!securityCheck.valid) {
      throw new Error(`Security validation failed: ${securityCheck.errors.join('; ')}`);
    }

    // 2. Get tool module
    const toolModule = toolModules[toolCall.tool_name];
    if (!toolModule) {
      throw new Error(`Tool module not found: ${toolCall.tool_name}`);
    }

    if (typeof toolModule !== 'function') {
      throw new Error(
        `Tool module is not callable: ${toolCall.tool_name}. Expected function, got ${typeof toolModule}`
      );
    }

    // 3. Execute tool with timeout
    logger.info(`⚙️ Executing tool: ${toolCall.tool_name}`);
    logger.debug(`Parameters: ${JSON.stringify(toolCall.params)}`);

    const timeout = 120000; // 2 minutes default timeout
    const result = await Promise.race([
      toolModule(toolCall.params),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Tool execution timeout after ${timeout}ms`)), timeout)
      ),
    ]);

    context.complete(result, Date.now() - startTime);
    logger.info(
      `✓ Tool completed: ${toolCall.tool_name} (${context.duration}ms)`
    );

    return context;
  } catch (error) {
    context.fail(error, Date.now() - startTime);
    logger.error(
      `✗ Tool failed: ${toolCall.tool_name}: ${error.message} (${context.duration}ms)`
    );
    throw error;
  }
}

/**
 * Batch execute multiple tool calls
 * Stops on first error unless continueOnError is true
 *
 * @param {Array<object>} toolCalls - Array of tool calls
 * @param {object} toolModules - Map of tool name to module
 * @param {boolean} continueOnError - Continue even if a tool fails
 * @returns {Promise<Array<ToolExecutionContext>>} Execution results
 */
export async function executeSecureToolBatch(toolCalls, toolModules, continueOnError = false) {
  const results = [];

  for (const toolCall of toolCalls) {
    try {
      const result = await executeSecureToolCall(toolCall, toolModules);
      results.push(result);
    } catch (error) {
      if (!continueOnError) {
        throw error;
      }
      // Create failed context
      const context = new ToolExecutionContext(
        toolCall.tool_name,
        toolCall.params,
        toolCall.reasoning
      );
      context.fail(error, 0);
      results.push(context);
    }
  }

  return results;
}

/**
 * Create a safe tool module map for agent execution
 * Only includes tools that should be available to the agent
 *
 * @param {object} toolImplementations - Map of tool_name -> function
 * @returns {object} Filtered tool map
 */
export function createSafeToolModuleMap(toolImplementations) {
  const safeMap = {};

  for (const [toolName, impl] of Object.entries(toolImplementations)) {
    if (ALLOWED_TOOLS.has(toolName) && typeof impl === 'function') {
      safeMap[toolName] = impl;
    }
  }

  logger.info(`Registered ${Object.keys(safeMap).length} secure tool modules`);
  return safeMap;
}

export default {
  validateToolCallSecurity,
  executeSecureToolCall,
  executeSecureToolBatch,
  createSafeToolModuleMap,
  ToolExecutionContext,
  ALLOWED_TOOLS,
};
