// src/index.js - CLI entrypoint with startup error boundary
import readline from 'readline';
import path from 'path';
import { WebsiteClonerAgent } from './agent.js';
import {
  displayBanner,
  displayStep,
  displayOutput,
  displayError,
  displayInfo,
  displayUserPrompt,
  displayAssistantMessage,
} from './display.js';
import { checkOllama } from './models/ollamaClient.js';
import { initializeApplication, formatHealthCheckReport } from './core/startup.js';
import { logger } from './utils/logger.js';
import { ConversationMemory } from './core/conversationMemory.js';
import fs from 'fs-extra';
import { puppeteer_screenshot } from './puppeteer.js';
import { compareScreenshots } from './compare.js';

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.model) process.env.OLLAMA_MODEL = args.model;
    // Phase 1: Run startup health checks before anything else
    displayBanner();
    logger.info('');
    
    const startup = await initializeApplication();
    if (!startup.success) {
      displayError(`Startup failed: ${startup.error}`);
      process.exit(1);
    }

    // Phase 2: Initialize agent
    const agent = new WebsiteClonerAgent(process.env.OLLAMA_MODEL || 'qwen2.5:7b');
    if (args.compare && args.compare.length === 2) {
      const [left, right] = args.compare;
      await fs.ensureDir(path.join(process.cwd(), 'output', 'compare'));
      const leftShot = path.join(process.cwd(), 'output', 'compare', 'compare_left.png');
      const rightShot = path.join(process.cwd(), 'output', 'compare', 'compare_right.png');
      const diffShot = path.join(process.cwd(), 'output', 'compare', 'compare_diff.png');
      await puppeteer_screenshot(left, leftShot);
      await puppeteer_screenshot(right, rightShot);
      const cmp = await compareScreenshots(leftShot, rightShot, diffShot);
      displayOutput(`Compared URLs. SSIM=${cmp?.ssim ?? 0}, diff=${cmp?.diff_ratio ?? 1}. Diff: ${diffShot}`);
      process.exit(0);
    }

    if (args.url) {
      displayStep('START', `Cloning ${args.url}${args.dryRun ? ' (dry-run)' : ''}`);
      const outputPath = await agent.cloneWebsite(args.url, 'output', { dryRun: args.dryRun });
      displayOutput(`Clone complete: ${outputPath}`);
      process.exit(0);
    }

    let lastCloneUrl = null;
    const sessionMemory = new ConversationMemory({ maxTurns: 16, maxChars: 18000, maxTokens: 3000 });

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    if (startup.degraded) {
      displayInfo('⚠️ Running in degraded mode. Some features may be limited.');
    }

    displayUserPrompt();

  rl.on('line', async (line) => {
  const input = line.trim();
  if (!input) {
    displayUserPrompt();
    return;
  }

  if (input.toLowerCase() === 'exit' || input.toLowerCase() === 'quit') {
    rl.close();
    return;
  }

  if (input.toLowerCase() === 'help') {
    displayOutput('Try: "Clone https://scaler.com" or ask a normal question.');
    displayUserPrompt();
    return;
  }

  if (input.toLowerCase().startsWith('improve')) {
    if (!lastCloneUrl) {
      displayError('No previous clone to improve. Run a clone first.');
      displayUserPrompt();
      return;
    }

    rl.pause();
    displayStep('START', `Improving clone for ${lastCloneUrl}`);
    const result = await agent.improveClone(lastCloneUrl, input);
    if (result?.success) {
      displayOutput('Improvements complete. Open output/index.html to review.');
    } else {
      displayError(result?.error || 'Improve failed.');
    }
    rl.resume();
    displayUserPrompt();
    return;
  }

  sessionMemory.add({ role: 'user', content: input, timestamp: new Date().toISOString() });
  rl.pause();
  const result = await agent.chat(input, { contextMessages: sessionMemory.toArray().slice(-8) });

  if (result.type === 'clone') {
    const url = result.url;
    lastCloneUrl = url;
    displayStep('START', `Cloning ${url}`);
    const outputPath = await agent.cloneWebsite(url);
    if (outputPath) {
      displayOutput(`Clone complete: ${outputPath}`);
    } else {
      displayError('Clone failed. Check logs for details.');
    }
  } else if (result.type === 'create_folder') {
    const folderName = result.folderName;
    const target = path.resolve(process.cwd(), folderName);
    displayStep('TOOL', `Creating folder "${folderName}"...`);
    try {
      await fs.ensureDir(target);
      displayOutput(`Folder created: ${target}`);
    } catch (err) {
      displayError(`Failed to create folder: ${err.message}`);
    }
  } else if (result.type === 'chat') {
    sessionMemory.add({ role: 'assistant', content: result.message || '', timestamp: new Date().toISOString() });
    displayAssistantMessage(result.message);
  } else {
    displayError(result.message || 'Unexpected error.');
  }

  rl.resume();
  displayUserPrompt();
  });

  let memoryTornDown = false;
  const teardownSessionMemory = () => {
    if (memoryTornDown) return;
    memoryTornDown = true;
    const stats = sessionMemory.getStats();
    logger.info(`Session memory cleared (${stats.messageCount} messages, ~${stats.estimatedTokens} tokens).`);
    sessionMemory.clear();
  };

  rl.on('close', () => {
    teardownSessionMemory();
    displayInfo('Goodbye.');
    process.exit(0);
  });

  let isShuttingDown = false;
  const handleSigint = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    teardownSessionMemory();
    displayInfo('Interrupted. Shutting down.');
    rl.close();
    process.exit(0);
  };

  rl.on('SIGINT', handleSigint);
  process.on('SIGINT', handleSigint);
  } catch (error) {
    displayError(`Fatal startup error: ${error.message}`);
    logger.error(error);
    process.exit(1);
  }
}

function parseArgs(argv) {
  const out = { url: '', model: '', dryRun: false, compare: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      out.url = argv[i + 1];
      i += 1;
    } else if (arg === '--model' && argv[i + 1]) {
      out.model = argv[i + 1];
      i += 1;
    } else if (arg === '--dry-run') {
      out.dryRun = true;
    } else if (arg === '--compare' && argv[i + 1] && argv[i + 2]) {
      out.compare = [argv[i + 1], argv[i + 2]];
      i += 2;
    }
  }
  return out;
}

main().catch((error) => {
  displayError(`Unhandled error: ${error.message || String(error)}`);
  logger.error('Uncaught exception:', error);
  process.exit(1);
});
