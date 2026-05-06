import fs from 'fs-extra';
import path from 'path';
import { atomicWriteFile } from '../utils/fileSystem.js';

const LOG_DIR = path.resolve(process.cwd(), 'output', 'logs');

export async function checkpoint(sessionId, phase, data) {
  const statePath = path.join(LOG_DIR, `session_${sessionId}.json`);
  const existing = (await readJsonSafe(statePath)) || {};
  const updated = {
    ...existing,
    sessionId,
    url: data.url,
    completedPhases: Array.from(new Set([...(existing.completedPhases || []), phase])),
    phases: {
      ...(existing.phases || {}),
      [phase]: { completedAt: new Date().toISOString(), summary: data.summary || '' },
    },
    lastPhase: phase,
  };
  await fs.ensureDir(LOG_DIR);
  await atomicWriteFile(statePath, JSON.stringify(updated, null, 2));
}

export async function resumeIfPossible(url) {
  const files = await fs.readdir(LOG_DIR).catch(() => []);
  for (const file of files) {
    if (!file.startsWith('session_') || !file.endsWith('.json')) continue;
    const state = await readJsonSafe(path.join(LOG_DIR, file));
    if (state?.url === url && state?.lastPhase) return state;
  }
  return null;
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
