// src/core/startup.js
// Startup validation and health checks.
// checkOllama() returns { running: boolean, models: string[] } — handled correctly here.

import { checkOllama } from '../models/ollamaClient.js';
import { BrowserPool } from '../browser/browserPool.js';
import { logger } from '../utils/logger.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

const HEALTH_CHECK_CONFIG = {
  ollama:  { timeout: 10000, critical: true,  description: 'Ollama LLM service'      },
  browser: { timeout: 15000, critical: true,  description: 'Puppeteer browser pool'  },
};

class HealthCheckResult {
  constructor(name, description, critical = true) {
    this.name        = name;
    this.description = description;
    this.critical    = critical;
    this.status      = 'pending';
    this.message     = '';
    this.duration    = 0;
    this.error       = null;
  }
  setOk(msg = '')    { this.status = 'ok';    this.message = msg; }
  setWarn(msg)       { this.status = 'warn';  this.message = msg; }
  setError(err, msg) { this.status = 'error'; this.error = err; this.message = msg || err?.message || 'Unknown error'; }
}

export async function runStartupHealthChecks() {
  const results   = [];
  const startTime = Date.now();
  logger.info('🔍 Running startup health checks...');

  // ── Ollama ──────────────────────────────────────────────────────────────────
  const ollamaCheck = new HealthCheckResult('ollama', HEALTH_CHECK_CONFIG.ollama.description, true);
  results.push(ollamaCheck);

  try {
    const checkStart   = Date.now();
    const ollamaStatus = await Promise.race([
      checkOllama(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Ollama check timeout')), HEALTH_CHECK_CONFIG.ollama.timeout)),
    ]);
    ollamaCheck.duration = Date.now() - checkStart;

    // checkOllama() returns { running: boolean, models: string[] }
    if (ollamaStatus?.running) {
      const modelList = (ollamaStatus.models || []).slice(0, 3).join(', ') || 'none loaded';
      ollamaCheck.setOk(`Connected. Available models: ${modelList}`);
      logger.info(`✓ Ollama OK: ${ollamaCheck.message}`);
    } else {
      ollamaCheck.setError(
        new Error('Not running'),
        'Ollama is not running. Start it with: ollama serve'
      );
      logger.warn(`✗ Ollama: ${ollamaCheck.message}`);
    }
  } catch (error) {
    ollamaCheck.duration = Date.now() - startTime;
    ollamaCheck.setError(error, `Ollama unreachable: ${error.message}`);
    logger.error(`✗ Ollama health check failed: ${error.message}`);
    if (ollamaCheck.critical) {
      return { success: false, results, error: 'Ollama service unavailable' };
    }
  }

  // ── Browser Pool ────────────────────────────────────────────────────────────
  const browserCheck = new HealthCheckResult('browser', HEALTH_CHECK_CONFIG.browser.description, true);
  results.push(browserCheck);

  try {
    const checkStart = Date.now();
    const testPool   = new BrowserPool({
      max: 1,
      launch: { headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] },
    });
    const browser = await Promise.race([
      testPool.acquire(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Browser acquisition timeout')), HEALTH_CHECK_CONFIG.browser.timeout)),
    ]);
    await testPool.release(browser);
    // Clean up the test pool entirely so it doesn't hold a process open.
    await testPool.closeAll().catch(() => {});
    browserCheck.duration = Date.now() - checkStart;
    browserCheck.setOk(`Browser pool operational (${browserCheck.duration}ms)`);
    logger.info(`✓ Browser pool OK (${browserCheck.duration}ms)`);
  } catch (error) {
    browserCheck.duration = Date.now() - startTime;
    browserCheck.setError(error, `Browser launch failed: ${error.message}`);
    logger.error(`✗ Browser pool health check failed: ${error.message}`);
    if (browserCheck.critical) {
      return { success: false, results, error: 'Browser pool initialization failed' };
    }
  }

  const anyCriticalError = results.some((r) => r.critical && r.status === 'error');
  const anyError         = results.some((r) => r.status === 'error');
  const allOk            = results.every((r) => r.status === 'ok');

  if (anyCriticalError) {
    return { success: false, results, error: 'Critical health checks failed' };
  }
  if (anyError) {
    logger.warn('⚠️ Some health checks failed, continuing in degraded mode');
    return { success: true, degraded: true, results };
  }
  if (allOk) {
    logger.info(`✅ All health checks passed in ${Date.now() - startTime}ms`);
    return { success: true, degraded: false, results };
  }
  return { success: true, degraded: true, results };
}

export function formatHealthCheckReport(results) {
  if (!results?.results) return 'Invalid health check results';
  let report = 'STARTUP HEALTH CHECK REPORT\n============================\n\n';
  for (const check of results.results) {
    const icon = check.status === 'ok' ? '✓' : check.status === 'warn' ? '⚠' : '✗';
    report += `${icon} ${check.name.toUpperCase()}\n`;
    report += `  Description: ${check.description}\n`;
    report += `  Status:      ${check.status}\n`;
    report += `  Message:     ${check.message}\n`;
    report += `  Duration:    ${check.duration}ms\n`;
    if (check.error) report += `  Error: ${check.error.message}\n`;
    report += '\n';
  }
  report += `\nOverall: ${results.success ? '✅ SUCCESS' : '❌ FAILED'}\n`;
  if (results.degraded) report += 'Mode: ⚠️ DEGRADED\n';
  return report;
}

export function validateEnvironment() {
  const errors  = [];
  const missing = [];

  const nodeVersion  = process.version;
  const majorVersion = parseInt(nodeVersion.split('.')[0].substring(1));
  if (majorVersion < 18) {
    errors.push(`Node.js 18+ required, found ${nodeVersion}`);
  }

  try {
    const testFile = path.join(os.tmpdir(), `test_write_${Date.now()}`);
    fs.writeFileSync(testFile, 'test');
    fs.unlinkSync(testFile);
  } catch (e) {
    errors.push(`Temp directory not writable: ${e.message}`);
  }

  return { valid: errors.length === 0 && missing.length === 0, missing, errors };
}

export async function initializeApplication() {
  logger.info('🚀 Initializing CodingAgent application...\n');

  logger.info('1️⃣  Validating environment...');
  const envCheck = validateEnvironment();
  if (!envCheck.valid) {
    logger.error('❌ Environment validation failed:');
    for (const err of envCheck.errors) logger.error(`  - ${err}`);
    return { success: false, ready: false, error: 'Environment validation failed' };
  }
  logger.info('✓ Environment valid\n');

  logger.info('2️⃣  Running health checks...');
  const healthCheck = await runStartupHealthChecks();
  if (!healthCheck.success) {
    logger.error('\n❌ Critical health checks failed:');
    logger.error(formatHealthCheckReport(healthCheck));
    return { success: false, ready: false, error: 'Health checks failed' };
  }
  if (healthCheck.degraded) {
    logger.warn('\n⚠️ Operating in degraded mode');
  } else {
    logger.info('\n✅ All systems operational');
  }

  logger.info('\n' + '='.repeat(50));
  logger.info('🎯 CodingAgent Ready');
  logger.info('='.repeat(50));
  logger.info('Commands:');
  logger.info('  clone <url>   - Clone and rebuild a website');
  logger.info('  improve <url> - Improve an existing clone');
  logger.info('  exit          - Exit application\n');

  return { success: true, ready: true, degraded: healthCheck.degraded };
}

export default {
  runStartupHealthChecks,
  formatHealthCheckReport,
  validateEnvironment,
  initializeApplication,
  HealthCheckResult,
};
