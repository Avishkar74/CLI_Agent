import { chatStructured } from './ollama.js';

const MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:7b';

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
  },
  required: ['text'],
};

export async function narrateStep({ kind, context, fallback, timeoutMs = 7000 }) {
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
    if (text) return text;
  } catch {
    // fall through
  }
  return fallback;
}

