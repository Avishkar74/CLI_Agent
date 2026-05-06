// src/display.js - Terminal UI utilities
import chalk from 'chalk';

const STEP_STYLES = {
  START:    { bg: chalk.bgBlue,         icon: '🚀', label: 'START'    },
  THINK:    { bg: chalk.bgYellow,       icon: '🧠', label: 'THINK'    },
  TOOL:     { bg: chalk.bgGreen,        icon: '🔧', label: 'TOOL'     },
  OBSERVE:  { bg: chalk.bgCyan,         icon: '👁 ', label: 'OBSERVE'  },
  EVALUATE: { bg: chalk.bgMagenta,      icon: '⚖️ ', label: 'EVALUATE' },
  OUTPUT:   { bg: chalk.bgWhiteBright,  icon: '✅', label: 'OUTPUT'   },
  ERROR:    { bg: chalk.bgRed,          icon: '❌', label: 'ERROR'    },
  INFO:     { bg: chalk.bgGray,         icon: 'ℹ️ ', label: 'INFO'     },
  ITERATE:  { bg: chalk.bgMagenta,      icon: '🔄', label: 'ITERATE'  },
  DOWNLOAD: { bg: chalk.bgGreen,        icon: '⬇️ ', label: 'DOWNLOAD' },
};

export function displayBanner() {
  const banner = `
${chalk.cyan('╔══════════════════════════════════════════════════════════╗')}
${chalk.cyan('║')}  ${chalk.bold.white('🕷️  Website Cloner Agent')} ${chalk.gray('— powered by Ollama')}         ${chalk.cyan('║')}
${chalk.cyan('║')}  ${chalk.gray('Chat naturally. Give tasks. Watch it clone websites.')}  ${chalk.cyan('║')}
${chalk.cyan('║')}  ${chalk.gray('Type "exit" to quit. Type "help" for commands.')}        ${chalk.cyan('║')}
${chalk.cyan('╚══════════════════════════════════════════════════════════╝')}
`;
  console.log(banner);
}

export function displayStep(step, content, extra = null) {
  const style = STEP_STYLES[step] || STEP_STYLES.INFO;
  const label = style.bg.black.bold(` ${style.icon} ${style.label} `);
  const message = chalk.white(content);
  console.log(`\n${label} ${message}`);
  if (extra) {
    const lines = typeof extra === 'string' ? extra : JSON.stringify(extra, null, 2);
    const truncated = lines.length > 600 ? lines.substring(0, 600) + chalk.gray('\n  ... (truncated)') : lines;
    console.log(chalk.gray('  ' + truncated.replace(/\n/g, '\n  ')));
  }
}

export function displayToolCall(toolName, toolArgs) {
  console.log(chalk.green(`  ├─ Tool: ${chalk.bold(toolName)}`));
  if (toolArgs) {
    const args = typeof toolArgs === 'string' ? toolArgs : JSON.stringify(toolArgs);
    const truncated = args.length > 200 ? args.substring(0, 200) + '...' : args;
    console.log(chalk.gray(`  └─ Args: ${truncated}`));
  }
}

export function displayOutput(content) {
  console.log('\n' + chalk.green('═'.repeat(60)));
  console.log(chalk.green.bold(' ✅ TASK COMPLETE'));
  console.log(chalk.green('─'.repeat(60)));
  console.log(chalk.white(content));
  console.log(chalk.green('═'.repeat(60)) + '\n');
}

export function displayError(message) {
  console.log(`\n${chalk.bgRed.white.bold(' ❌ ERROR ')} ${chalk.red(message)}\n`);
}

export function displayInfo(message) {
  console.log(chalk.gray(`  ℹ  ${message}`));
}

export function displayDivider() {
  console.log(chalk.gray('  ' + '─'.repeat(56)));
}

export function displayUserPrompt() {
  process.stdout.write(chalk.cyan('\nYou › '));
}

export function displayProgress(current, total, label = '') {
  const pct = Math.floor((current / total) * 100);
  const filled = Math.floor(pct / 5);
  const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
  process.stdout.write(`\r  ${chalk.cyan(bar)} ${pct}% ${chalk.gray(label)}   `);
  if (current >= total) process.stdout.write('\n');
}

export function displayIterationHeader(iteration, maxIterations) {
  console.log('\n' + chalk.magenta('━'.repeat(60)));
  console.log(chalk.magenta.bold(`  🔄 ITERATION ${iteration} / ${maxIterations}`));
  console.log(chalk.magenta('━'.repeat(60)));
}

export function displaySection(title) {
  console.log('\n' + chalk.blue('  ┌─ ' + title));
  console.log(chalk.blue('  │'));
}

export function displaySectionEnd() {
  console.log(chalk.blue('  └─────────────────────────────────────'));
}

export function displayAssistantMessage(msg) {
  console.log('\n' + chalk.bgBlue.white.bold(' 🤖 AGENT ') + '\n');
  console.log(chalk.white('  ' + msg.replace(/\n/g, '\n  ')));
}
