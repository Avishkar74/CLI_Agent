// src/index.js - CLI entrypoint with startup error boundary
import readline from 'readline';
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
import fs from 'fs-extra';

async function main() {
  try {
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
    let lastCloneUrl = null;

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

  rl.pause();
  const result = await agent.chat(input);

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
    displayAssistantMessage(result.message);
  } else {
    displayError(result.message || 'Unexpected error.');
  }

  rl.resume();
  displayUserPrompt();
  });

  rl.on('close', () => {
    displayInfo('Goodbye.');
    process.exit(0);
  });

  let isShuttingDown = false;
  const handleSigint = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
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

main().catch((error) => {
  displayError(`Unhandled error: ${error.message || String(error)}`);
  logger.error('Uncaught exception:', error);
  process.exit(1);
});
