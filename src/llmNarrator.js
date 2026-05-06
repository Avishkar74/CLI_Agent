import { chat } from './ollama.js';
import { agentLogger } from './agentLogger.js';

const MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:7b';
const NARRATED_KINDS = new Set(['PLAN', 'VALIDATION', 'OUTPUT']);
let narrationBudget = 3;

export async function narrateStep({ kind, context, fallback, timeoutMs = 7000 }) {
  if (!NARRATED_KINDS.has(String(kind || '').toUpperCase()) || narrationBudget <= 0) {
    return fallback;
  }

  try {
    agentLogger.recordLlmCall();
    const res = await chat(
      [
        {
          role: 'system',
          content:
            'You are a CLI agent narrator. Produce one short natural line (max ~150 chars). ' +
            'Be contextual, specific, and avoid generic repeated templates.',
        },
        {
          role: 'user',
          content: `Step kind: ${kind}\nContext: ${context}\nReturn concise narration.`,
        },
      ],
      MODEL,
      { temperature: 0.5, timeoutMs }
    );
    const text = res?.success ? String(res.content || '').trim() : '';
    if (text) {
      narrationBudget -= 1;
      return text;
    }
  } catch {
    // fall through
  }
  narrationBudget = Math.max(0, narrationBudget - 1);
  return fallback;
}

