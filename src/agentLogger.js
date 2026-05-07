// src/agentLogger.js
// Terminal UI with live "thinking" display.
// All messages come from the reasoning engine — this file only handles visual rendering.

import chalk from 'chalk';
import { logEvent } from './utils/logger.js';

function fmtMeta(meta) {
  if (!meta) return '';
  if (typeof meta === 'string') return meta;
  try {
    return Object.entries(meta)
      .slice(0, 3)
      .map(([k, v]) => `${k}=${typeof v === 'number' ? Number(v.toFixed?.(3) ?? v) : String(v)}`)
      .join(' | ')
      .slice(0, 140);
  } catch { return ''; }
}

const STYLES = {
  THINK:    { tag: chalk.bgYellow.black.bold(' THINKING '),   icon: '🧠' },
  PLAN:     { tag: chalk.bgBlue.black.bold(' PLAN '),         icon: '🧭' },
  OBSERVE:  { tag: chalk.bgCyan.black.bold(' OBSERVE '),      icon: '👁'  },
  TOOL:     { tag: chalk.bgGreen.black.bold(' TOOL '),        icon: '🔧' },
  RETRY:    { tag: chalk.bgMagenta.black.bold(' RETRY '),     icon: '🔁' },
  VALIDATE: { tag: chalk.bgWhite.black.bold(' VALIDATION '),  icon: '✅' },
  DECISION: { tag: chalk.bgHex('#6f42c1').white.bold(' DECISION '), icon: '🧩' },
  REPAIR:   { tag: chalk.bgRedBright.black.bold(' REPAIR '),  icon: '🩹' },
  DOWNLOAD: { tag: chalk.bgGreenBright.black.bold(' DOWNLOAD '), icon: '⬇' },
  BROWSER:  { tag: chalk.bgHex('#333').white.bold(' BROWSER '), icon: '🌐' },
  EXTRACT:  { tag: chalk.bgHex('#0b7285').white.bold(' EXTRACT '), icon: '🧲' },
  GENERATE: { tag: chalk.bgHex('#2f9e44').white.bold(' GENERATE '), icon: '🧱' },
  OUTPUT:   { tag: chalk.bgWhiteBright.black.bold(' OUTPUT '),  icon: '🎉' },
  ERROR:    { tag: chalk.bgRed.white.bold(' ERROR '),           icon: '⛔' },
  INFO:     { tag: chalk.bgGray.black.bold(' NOTE '),           icon: 'ℹ'  },
};

const EMPHASIS = new Set(['THINK', 'PLAN', 'DECISION', 'REPAIR', 'OUTPUT', 'VALIDATE']);

class AgentLogger {
  constructor() {
    this.enabled       = true;
    this._progress     = null;
    this._phaseStart   = 0;
    this._llmCalls     = 0;
    this._thinkingLine = false;
  }

  setEnabled(v)       { this.enabled = Boolean(v); }
  resetSessionUsage() { this._llmCalls = 0; }
  recordLlmCall()     { this._llmCalls++; }

  // ── Core event renderer ─────────────────────────────────────────────────────

  event(kind, message, meta) {
    if (!this.enabled) return;
    this._clearThinking(); // clear any pending thinking indicator
    const style  = STYLES[kind] || STYLES.INFO;
    const meta_s = fmtMeta(meta);
    const prefix = EMPHASIS.has(kind) ? '\n' : '';
    // eslint-disable-next-line no-console
    console.log(
      `${prefix}${style.tag} ${chalk.white(String(message || ''))}${meta_s ? chalk.gray(`  (${meta_s})`) : ''}`
    );
    logEvent('INFO', `ui_${String(kind).toLowerCase()}`, { message, meta }).catch(() => {});
  }

  simpleLog(kind, message) {
    if (!this.enabled) return;
    this._clearThinking();
    const style = STYLES[kind] || STYLES.INFO;
    // eslint-disable-next-line no-console
    console.log(`${style.tag} ${chalk.gray(String(message || ''))}`);
  }

  // ── "Thinking…" live indicator ──────────────────────────────────────────────

  startThinking(label = 'thinking') {
    if (!this.enabled || this._thinkingLine) return;
    this._thinkingLine = true;
    process.stdout.write(chalk.yellow(`  ⋯ ${label}…`));
  }

  stopThinking() {
    if (!this._thinkingLine) return;
    this._clearThinking();
  }

  _clearThinking() {
    if (!this._thinkingLine) return;
    this._thinkingLine = false;
    process.stdout.write('\r\x1b[K');
  }

  // ── Convenience aliases ─────────────────────────────────────────────────────

  think(msg, meta)    { this.event('THINK',    msg, meta); }
  plan(msg, meta)     { this.event('PLAN',     msg, meta); }
  observe(msg, meta)  { this.event('OBSERVE',  msg, meta); }
  tool(msg, meta)     { this.event('TOOL',     msg, meta); }
  retry(msg, meta)    { this.event('RETRY',    msg, meta); }
  validate(msg, meta) { this.event('VALIDATE', msg, meta); }
  decision(msg, meta) { this.event('DECISION', msg, meta); }
  repair(msg, meta)   { this.event('REPAIR',   msg, meta); }
  download(msg, meta) { this.event('DOWNLOAD', msg, meta); }
  browser(msg, meta)  { this.event('BROWSER',  msg, meta); }
  extract(msg, meta)  { this.event('EXTRACT',  msg, meta); }
  generate(msg, meta) { this.event('GENERATE', msg, meta); }
  output(msg, meta)   { this.event('OUTPUT',   msg, meta); }
  error(msg, meta)    { this.event('ERROR',    msg, meta); }
  info(msg, meta)     { this.event('INFO',     msg, meta); }

  // ── Phase markers ─────────────────────────────────────────────────────────

  phaseStart(label, icon = '->') {
    if (!this.enabled) return;
    this._clearThinking();
    // eslint-disable-next-line no-console
    console.log(`\n${'─'.repeat(56)}\n ${icon}  ${chalk.bold.white(label)}\n${'─'.repeat(56)}`);
    this._phaseStart = Date.now();
  }

  phaseEnd(label, metrics = {}) {
    if (!this.enabled) return;
    const ms    = this._phaseStart ? Date.now() - this._phaseStart : 0;
    const parts = Object.entries(metrics)
      .map(([k, v]) => `${chalk.gray(k)}:${chalk.cyan(` ${v}`)}`)
      .join('  ');
    // eslint-disable-next-line no-console
    console.log(` ${chalk.green('✓')} ${chalk.green(label)} ${chalk.gray(`(${ms}ms)`)} ${parts}`);
  }

  /** Convenience: start a timed phase and return a done() callback. */
  phase(label) {
    const started = Date.now();
    this.plan(`Starting: ${label}`);
    return (result = 'done', meta) => {
      const ms = Date.now() - started;
      const ok = result === 'ok' || result === 'done' || result === true;
      this.info(`Phase ${label} ${ok ? 'completed' : 'ended'} in ${ms}ms`, meta);
    };
  }

  decisionCard(action, reasoning) {
    if (!this.enabled) return;
    this._clearThinking();
    // eslint-disable-next-line no-console
    console.log(`\n  ${chalk.bgHex('#2f9e44').white.bold(' AGENT DECIDED ')} ${chalk.bold(action)}`);
    // eslint-disable-next-line no-console
    console.log(`  ${chalk.gray('↳')} ${chalk.white(String(reasoning || ''))}`);
  }

  // FIX: summaryCard had a broken string padding expression for the Time row.
  // `String(duration || '0') + 's'.padEnd(41)` pads 's' not the full string.
  summaryCard({ url, ssim, structureScore, outputPath, repairCycles, duration }) {
    if (!this.enabled) return;
    const pct     = ((ssim || 0) * 100).toFixed(1);
    const quality = (ssim || 0) >= 0.85
      ? chalk.green('Excellent')
      : (ssim || 0) >= 0.75
        ? chalk.yellow('Good')
        : chalk.red('Needs review');

    const pad = (s, n) => String(s).slice(0, n).padEnd(n);

    const lines = [
      '╔══════════════════════════════════════════════════╗',
      `║  ${chalk.bold('Clone Complete')}                                   ║`,
      '╠══════════════════════════════════════════════════╣',
      `║  URL: ${pad(url || '', 40)}║`,
      `║  Quality: ${pad(quality, 37)}║`,
      `║  SSIM: ${pad(`${pct}%`, 40)}║`,
      `║  Structure: ${pad(`${((structureScore || 0) * 100).toFixed(0)}%`, 35)}║`,
      `║  Repairs: ${pad(repairCycles || 0, 38)}║`,
      `║  Time: ${pad(`${duration || '0'}s`, 40)}║`,
      `║  LLM Calls: ${pad(this._llmCalls, 36)}║`,
      `║  Output: ${pad(String(outputPath || '').slice(-40), 39)}║`,
      '╚══════════════════════════════════════════════════╝',
    ];
    // eslint-disable-next-line no-console
    console.log(lines.join('\n'));
  }

  // ── Progress bar ────────────────────────────────────────────────────────────

  progressStart(total, label = 'progress') {
    if (!this.enabled) return;
    this._clearThinking();
    this._progress = { total: Math.max(1, Number(total) || 1), current: 0, label, lastDraw: 0 };
    this.progressUpdate(0);
  }

  progressUpdate(current, extraLabel = '') {
    if (!this.enabled || !this._progress) return;
    const now = Date.now();
    if (now - this._progress.lastDraw < 60 && current < this._progress.total) return;
    this._progress.lastDraw = now;
    this._progress.current  = Math.max(0, Math.min(this._progress.total, Number(current) || 0));
    const pct    = Math.floor((this._progress.current / this._progress.total) * 100);
    const filled = Math.floor(pct / 5);
    const bar    = chalk.cyan('█'.repeat(filled)) + chalk.gray('░'.repeat(20 - filled));
    const suffix = extraLabel ? chalk.gray(` ${extraLabel}`) : '';
    process.stdout.write(`\r${STYLES.DOWNLOAD.tag} ${bar} ${pct}%${suffix}   `);
    if (this._progress.current >= this._progress.total) {
      process.stdout.write('\n');
      this._progress = null;
    }
  }
}

export const agentLogger = new AgentLogger();
export default agentLogger;
