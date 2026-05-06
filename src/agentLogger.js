import chalk from 'chalk';
import { logEvent } from './utils/logger.js';

function fmtMeta(meta) {
  if (!meta) return '';
  if (typeof meta === 'string') return meta;
  try {
    const entries = Object.entries(meta);
    const compact = entries
      .slice(0, 3)
      .map(([k, v]) => `${k}=${typeof v === 'number' ? Number(v.toFixed?.(3) ?? v) : String(v)}`)
      .join(' | ');
    return compact.length > 140 ? compact.slice(0, 140) + '…' : compact;
  } catch {
    return '';
  }
}

const STYLES = {
  THINK: { tag: chalk.bgYellow.black.bold(' THINKING '), icon: '🧠' },
  PLAN: { tag: chalk.bgBlue.black.bold(' PLAN '), icon: '🧭' },
  OBSERVE: { tag: chalk.bgCyan.black.bold(' OBSERVE '), icon: '👁' },
  TOOL: { tag: chalk.bgGreen.black.bold(' TOOL '), icon: '🔧' },
  RETRY: { tag: chalk.bgMagenta.black.bold(' RETRY '), icon: '🔁' },
  VALIDATE: { tag: chalk.bgWhite.black.bold(' VALIDATION '), icon: '✅' },
  DECISION: { tag: chalk.bgHex('#6f42c1').white.bold(' DECISION '), icon: '🧩' },
  REPAIR: { tag: chalk.bgRedBright.black.bold(' REPAIR '), icon: '🩹' },
  DOWNLOAD: { tag: chalk.bgGreenBright.black.bold(' DOWNLOAD '), icon: '⬇' },
  BROWSER: { tag: chalk.bgHex('#333').white.bold(' BROWSER '), icon: '🌐' },
  EXTRACT: { tag: chalk.bgHex('#0b7285').white.bold(' EXTRACT '), icon: '🧲' },
  GENERATE: { tag: chalk.bgHex('#2f9e44').white.bold(' GENERATE '), icon: '🧱' },
  OUTPUT: { tag: chalk.bgWhiteBright.black.bold(' OUTPUT '), icon: '🎉' },
  ERROR: { tag: chalk.bgRed.white.bold(' ERROR '), icon: '⛔' },
  INFO: { tag: chalk.bgGray.black.bold(' NOTE '), icon: 'ℹ' },
};

class AgentLogger {
  constructor() {
    this.enabled = true;
    this._progress = null;
    this._phaseStart = 0;
    this._llmCalls = 0;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  resetSessionUsage() {
    this._llmCalls = 0;
  }

  recordLlmCall() {
    this._llmCalls += 1;
  }

  event(kind, message, meta) {
    if (!this.enabled) return;
    const style = STYLES[kind] || STYLES.INFO;
    const metaText = fmtMeta(meta);
    const emphasisKinds = new Set(['THINK', 'PLAN', 'DECISION', 'REPAIR', 'OUTPUT', 'VALIDATE']);
    const prefix = emphasisKinds.has(kind) ? '\n' : '';
    const line = `${prefix}${style.tag} ${chalk.white(message)}${metaText ? chalk.gray(`  (${metaText})`) : ''}`;
    // eslint-disable-next-line no-console
    console.log(line);
    logEvent('INFO', `ui_${String(kind).toLowerCase()}`, { message, meta }).catch(() => {});
  }

  simpleLog(kind, message) {
    if (!this.enabled) return;
    const style = STYLES[kind] || STYLES.INFO;
    // eslint-disable-next-line no-console
    console.log(`${style.tag} ${chalk.gray(String(message || ''))}`);
  }

  think(message, meta) { this.event('THINK', message, meta); }
  plan(message, meta) { this.event('PLAN', message, meta); }
  observe(message, meta) { this.event('OBSERVE', message, meta); }
  tool(message, meta) { this.event('TOOL', message, meta); }
  retry(message, meta) { this.event('RETRY', message, meta); }
  validate(message, meta) { this.event('VALIDATE', message, meta); }
  decision(message, meta) { this.event('DECISION', message, meta); }
  repair(message, meta) { this.event('REPAIR', message, meta); }
  download(message, meta) { this.event('DOWNLOAD', message, meta); }
  browser(message, meta) { this.event('BROWSER', message, meta); }
  extract(message, meta) { this.event('EXTRACT', message, meta); }
  generate(message, meta) { this.event('GENERATE', message, meta); }
  output(message, meta) { this.event('OUTPUT', message, meta); }
  error(message, meta) { this.event('ERROR', message, meta); }
  info(message, meta) { this.event('INFO', message, meta); }

  phaseStart(label, icon = '->') {
    if (!this.enabled) return;
    // eslint-disable-next-line no-console
    console.log(`\n${'─'.repeat(56)}\n ${icon}  ${chalk.bold.white(label)}\n${'─'.repeat(56)}`);
    this._phaseStart = Date.now();
  }

  phaseEnd(label, metrics = {}) {
    if (!this.enabled) return;
    const ms = this._phaseStart ? Date.now() - this._phaseStart : 0;
    const parts = Object.entries(metrics).map(([k, v]) => `${chalk.gray(k)}:${chalk.cyan(` ${v}`)}`).join('  ');
    // eslint-disable-next-line no-console
    console.log(` ${chalk.green('✓')} ${chalk.green(label)} ${chalk.gray(`(${ms}ms)`)} ${parts}`);
  }

  decisionCard(action, reasoning) {
    if (!this.enabled) return;
    // eslint-disable-next-line no-console
    console.log(`\n  ${chalk.bgHex('#2f9e44').white.bold(' AGENT DECIDED ')} ${chalk.bold(action)}`);
    // eslint-disable-next-line no-console
    console.log(`  ${chalk.gray('↳')} ${chalk.white(reasoning || '')}`);
  }

  summaryCard({ url, ssim, structureScore, outputPath, repairCycles, duration }) {
    if (!this.enabled) return;
    const quality = ssim >= 0.85 ? chalk.green('Excellent') : ssim >= 0.75 ? chalk.yellow('Good') : chalk.red('Needs review');
    const lines = [
      '╔══════════════════════════════════════════════════╗',
      `║  ${chalk.bold('Clone Complete')}                                   ║`,
      '╠══════════════════════════════════════════════════╣',
      `║  URL: ${String(url || '').slice(0, 40).padEnd(41)}║`,
      `║  Quality: ${String(quality).padEnd(37)}║`,
      `║  SSIM: ${String(((ssim || 0) * 100).toFixed(1) + '%').padEnd(40)}║`,
      `║  Structure: ${String(((structureScore || 0) * 100).toFixed(0) + '%').padEnd(35)}║`,
      `║  Repairs: ${String(repairCycles || 0).padEnd(38)}║`,
      `║  Time: ${String(duration || '0') + 's'.padEnd(41)}║`,
      `║  LLM Calls: ${String(this._llmCalls).padEnd(36)}║`,
      `║  Output: ${String(outputPath || '').slice(-40).padEnd(39)}║`,
      '╚══════════════════════════════════════════════════╝',
    ];
    // eslint-disable-next-line no-console
    console.log(lines.join('\n'));
  }

  phase(label) {
    const started = Date.now();
    this.plan(`Starting: ${label}`);
    return (result = 'done', meta) => {
      const ms = Date.now() - started;
      const ok = result === 'ok' || result === 'done' || result === true;
      this.info(`Phase ${label} ${ok ? 'completed' : 'ended'} in ${ms}ms`, meta);
    };
  }

  progressStart(total, label = 'progress') {
    if (!this.enabled) return;
    this._progress = { total: Math.max(1, Number(total) || 1), current: 0, label, lastDraw: 0 };
    this.progressUpdate(0);
  }

  progressUpdate(current, extraLabel = '') {
    if (!this.enabled || !this._progress) return;
    const now = Date.now();
    if (now - this._progress.lastDraw < 60 && current < this._progress.total) return;
    this._progress.lastDraw = now;
    this._progress.current = Math.max(0, Math.min(this._progress.total, Number(current) || 0));

    const pct = Math.floor((this._progress.current / this._progress.total) * 100);
    const filled = Math.floor(pct / 5);
    const bar = chalk.cyan('█'.repeat(filled) + chalk.gray('░'.repeat(20 - filled)));
    const suffix = extraLabel ? chalk.gray(` ${extraLabel}`) : '';
    // eslint-disable-next-line no-console
    process.stdout.write(`\r${STYLES.DOWNLOAD.tag} ${bar} ${pct}%${suffix}   `);
    if (this._progress.current >= this._progress.total) {
      // eslint-disable-next-line no-console
      process.stdout.write('\n');
      this._progress = null;
    }
  }
}

export const agentLogger = new AgentLogger();
export default agentLogger;

