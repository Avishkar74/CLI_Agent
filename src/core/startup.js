// src/core/startup.js
// Startup validation and error boundary
// Ensures all critical dependencies are available before main execution

import { checkOllama } from '../models/ollamaClient.js';
import { BrowserPool } from '../browser/browserPool.js';
import { logger } from '../utils/logger.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

/**
 * Startup health check configuration
 */
const HEALTH_CHECK_CONFIG = {
  ollama: {
    timeout: 10000,
    critical: true,
    description: 'Ollama LLM service',
  },
  browser: {
    timeout: 15000,
    critical: true,
    description: 'Puppeteer browser pool',
  },
};

/**
 * Single health check result
 */
class HealthCheckResult {
  constructor(name, description, critical = true) {
    this.name = name;
    this.description = description;
    this.critical = critical;
    this.status = 'pending'; // pending, ok, warn, error
    this.message = '';
    this.duration = 0;
    this.error = null;
  }

  setOk(message = '') {
    this.status = 'ok';
    this.message = message;
  }

  setWarn(message) {
    this.status = 'warn';
    this.message = message;
  }

  setError(error, message = '') {
    this.status = 'error';
    this.error = error;
    this.message = message || (error?.message || 'Unknown error');
  }
}

/**
 * Run startup health checks
 * Returns early if critical check fails
 *
 * @returns {Promise<object>} {success: boolean, results: [HealthCheckResult, ...]}
 */
export async function runStartupHealthChecks() {
  const results = [];
  const startTime = Date.now();

  logger.info('🔍 Running startup health checks...');

  // Check Ollama connectivity
  const ollamaCheck = new HealthCheckResult(
    'ollama',
    HEALTH_CHECK_CONFIG.ollama.description,
    HEALTH_CHECK_CONFIG.ollama.critical
  );
  results.push(ollamaCheck);

  try {
    const checkStart = Date.now();
    const ollamaStatus = await Promise.race([
      checkOllama(),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('Ollama check timeout')),
          HEALTH_CHECK_CONFIG.ollama.timeout
        )
      ),
    ]);

    ollamaCheck.duration = Date.now() - checkStart;

    if (ollamaStatus) {
      ollamaCheck.setOk(`Connected. Model: ${ollamaStatus.model || 'unknown'}`);
      logger.info(`✓ Ollama OK: ${ollamaCheck.message}`);
    } else {
      ollamaCheck.setError(new Error('Ollama status check returned false'), 'Not connected');
      logger.warn(`✗ Ollama: ${ollamaCheck.message}`);
    }
  } catch (error) {
    ollamaCheck.duration = Date.now() - startTime;
    ollamaCheck.setError(error);
    logger.error(`✗ Ollama health check failed: ${error.message}`);

    if (ollamaCheck.critical) {
      logger.error('🛑 CRITICAL: Ollama is required but not available');
      return {
        success: false,
        results,
        error: 'Ollama service unavailable',
      };
    }
  }

  // Check Browser Pool
  const browserCheck = new HealthCheckResult(
    'browser',
    HEALTH_CHECK_CONFIG.browser.description,
    HEALTH_CHECK_CONFIG.browser.critical
  );
  results.push(browserCheck);

  try {
    const checkStart = Date.now();

    // Try to acquire and immediately release a browser
    const testBrowser = new BrowserPool({
      max: 1,
      launch: {
        headless: 'new',
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      },
    });

    const browser = await Promise.race([
      testBrowser.acquire(),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('Browser acquisition timeout')),
          HEALTH_CHECK_CONFIG.browser.timeout
        )
      ),
    ]);

    await testBrowser.release(browser);
    browserCheck.duration = Date.now() - checkStart;
    browserCheck.setOk('Browser pool operational');
    logger.info(`✓ Browser pool OK`);
  } catch (error) {
    browserCheck.duration = Date.now() - startTime;
    browserCheck.setError(error);
    logger.error(`✗ Browser pool health check failed: ${error.message}`);

    if (browserCheck.critical) {
      logger.error('🛑 CRITICAL: Browser pool is required but failed to initialize');
      return {
        success: false,
        results,
        error: 'Browser pool initialization failed',
      };
    }
  }

  // Summarize results
  const allOk = results.every((r) => r.status === 'ok');
  const anyError = results.some((r) => r.status === 'error');
  const anyCriticalError = results.some((r) => r.critical && r.status === 'error');

  if (anyCriticalError) {
    logger.error('🛑 CRITICAL STARTUP FAILURE');
    return {
      success: false,
      results,
      error: 'Critical health checks failed',
    };
  }

  if (anyError) {
    logger.warn('⚠️ Some health checks failed, but continuing with degraded mode');
    return {
      success: true,
      degraded: true,
      results,
    };
  }

  if (allOk) {
    logger.info(`✅ All health checks passed in ${Date.now() - startTime}ms`);
    return {
      success: true,
      degraded: false,
      results,
    };
  }

  return {
    success: true,
    degraded: true,
    results,
  };
}

/**
 * Format health check results for logging/display
 *
 * @param {object} results - Health check results object
 * @returns {string} Formatted status report
 */
export function formatHealthCheckReport(results) {
  if (!results.results) return 'Invalid health check results';

  let report = 'STARTUP HEALTH CHECK REPORT\n';
  report += '============================\n\n';

  for (const check of results.results) {
    const icon = check.status === 'ok' ? '✓' : check.status === 'warn' ? '⚠' : '✗';
    report += `${icon} ${check.name.toUpperCase()}\n`;
    report += `  Description: ${check.description}\n`;
    report += `  Status: ${check.status}\n`;
    report += `  Message: ${check.message}\n`;
    report += `  Duration: ${check.duration}ms\n`;

    if (check.error) {
      report += `  Error: ${check.error.message}\n`;
    }

    report += '\n';
  }

  report += `\nOverall: ${results.success ? '✅ SUCCESS' : '❌ FAILED'}\n`;
  if (results.degraded) {
    report += 'Mode: ⚠️ DEGRADED\n';
  }

  return report;
}

/**
 * Validate environment variables required for operation
 *
 * @returns {object} {valid: boolean, missing: string[], errors: string[]}
 */
export function validateEnvironment() {
  const required = [];
  const optional = [];
  const missing = [];
  const errors = [];

  // Check required environment
  const nodeVersion = process.version;
  const majorVersion = parseInt(nodeVersion.split('.')[0].substring(1));
  if (majorVersion < 18) {
    errors.push(`Node.js 18+ required, but found ${nodeVersion}`);
  }

  // Check working directory is writable (use OS temp dir, cross-platform)
  try {
    const testFile = path.join(os.tmpdir(), `test_write_${Date.now()}_${Math.random().toString(36).substring(7)}`);
    fs.writeFileSync(testFile, 'test');
    fs.unlinkSync(testFile);
  } catch (e) {
    errors.push(`Temp directory is not writable: ${e.message}`);
  }

  return {
    valid: errors.length === 0 && missing.length === 0,
    missing,
    errors,
  };
}

/**
 * Full startup initialization
 * Call this once at application startup
 *
 * @returns {Promise<object>} {success: boolean, ready: boolean}
 */
export async function initializeApplication() {
  logger.info('🚀 Initializing CodingAgent application...\n');

  // 1. Validate environment
  logger.info('1️⃣  Validating environment...');
  const envCheck = validateEnvironment();
  if (!envCheck.valid) {
    logger.error('❌ Environment validation failed:');
    for (const error of envCheck.errors) {
      logger.error(`  - ${error}`);
    }
    return { success: false, ready: false, error: 'Environment validation failed' };
  }
  logger.info('✓ Environment valid\n');

  // 2. Run health checks
  logger.info('2️⃣  Running health checks...');
  const healthCheck = await runStartupHealthChecks();
  if (!healthCheck.success) {
    logger.error('\n❌ Critical health checks failed:');
    logger.error(formatHealthCheckReport(healthCheck));
    return { success: false, ready: false, error: 'Health checks failed' };
  }
  if (healthCheck.degraded) {
    logger.warn('\n⚠️ Operating in degraded mode - some services unavailable');
  } else {
    logger.info('\n✅ All systems operational');
  }

  // 3. Display welcome message
  logger.info('\n' + '='.repeat(50));
  logger.info('🎯 CodingAgent Ready');
  logger.info('='.repeat(50));
  logger.info('Commands:');
  logger.info('  clone <url>   - Clone and rebuild a website');
  logger.info('  improve <url> - Improve an existing clone');
  logger.info('  chat          - Interactive chat mode');
  logger.info('  exit          - Exit application\n');

  return {
    success: true,
    ready: true,
    degraded: healthCheck.degraded,
  };
}

export default {
  runStartupHealthChecks,
  formatHealthCheckReport,
  validateEnvironment,
  initializeApplication,
  HealthCheckResult,
};
