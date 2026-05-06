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
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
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

