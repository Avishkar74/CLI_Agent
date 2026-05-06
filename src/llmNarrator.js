import { chatStructured } from './ollama.js';

const MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:7b';
const NARRATED_KINDS = new Set(['PLAN', 'VALIDATION', 'OUTPUT']);
let narrationBudget = 3;

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
  },
  required: ['text'],
};

export async function narrateStep({ kind, context, fallback, timeoutMs = 7000 }) {
  if (!NARRATED_KINDS.has(String(kind || '').toUpperCase()) || narrationBudget <= 0) {
    return fallback;
  }

  try {
    const res = await chatStructured(
      [
        {
          role: 'system',
          content:
            'You are a CLI agent narrator. Produce one short natural line (max ~150 chars). ' +
            'Be contextual, specific, and avoid generic repeated templates. Output JSON only.',
        },
        {
          role: 'user',
          content: `Step kind: ${kind}\nContext: ${context}\nReturn concise narration.`,
        },
      ],
      STEP_SCHEMA,
      MODEL,
      { temperature: 0.5, timeoutMs }
    );
    const text = res?.success ? String(res.data?.text || '').trim() : '';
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

