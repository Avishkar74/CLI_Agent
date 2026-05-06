import fs from 'fs-extra';
import path from 'path';

const DEFAULT_LOG_DIR = path.resolve(process.cwd(), 'output', 'logs');

export async function logEvent(level, type, payload = {}, logDir = DEFAULT_LOG_DIR) {
  try {
    await fs.ensureDir(logDir);
    const record = {
      ts: new Date().toISOString(),
      level,
      type,
      payload,
    };
    const line = `${JSON.stringify(record)}\n`;
    await fs.appendFile(path.join(logDir, 'agent.log'), line, 'utf8');
  } catch {
    // Logging should not break runtime behavior.
  }
}

export function makeLogger(logDir) {
  return {
    info: (type, payload) => logEvent('INFO', type, payload, logDir),
    warn: (type, payload) => logEvent('WARN', type, payload, logDir),
    error: (type, payload) => logEvent('ERROR', type, payload, logDir),
    debug: (type, payload) => logEvent('DEBUG', type, payload, logDir),
  };
}

// Backward-compatible shared logger used throughout the codebase.
export const logger = makeLogger(DEFAULT_LOG_DIR);

export default logger;