// src/llmNarrator.js
// Thin adapter — all narration is routed through ReasoningEngine.
// The old budget-of-3 system is removed; every step gets genuine LLM reasoning.
// FIX: fallback is now properly forwarded to engine methods via opts.

import { reasoningEngine } from './core/reasoningEnginebackup.js';

/**
 * Drop-in replacement for the old narrateStep().
 * Delegates to ReasoningEngine so every message is context-aware.
 *
 * @param {object} opts
 * @param {string} opts.kind      - PLAN | THINKING | OBSERVE | VALIDATION | OUTPUT | DECISION | REPAIR | BROWSER | TOOL
 * @param {string} opts.context   - What is happening right now (grounded in runtime state)
 * @param {string} opts.fallback  - Used only if LLM times out / fails
 * @param {number} [opts.timeoutMs]
 */
export async function narrateStep({ kind, context, fallback, timeoutMs = 6000 }) {
  const k = String(kind || '').toUpperCase();
  // Pass fallback through opts so _llmThought can use it if Ollama is unavailable.
  const engineOpts = { timeoutMs, fallback };

  if (k === 'PLAN') {
    return (await reasoningEngine.plan(context, engineOpts)) ?? fallback;
  }
  if (k === 'THINKING') {
    return (await reasoningEngine.think(context, engineOpts)) ?? fallback;
  }
  if (k === 'OBSERVE') {
    return (await reasoningEngine.observe(context, engineOpts)) ?? fallback;
  }
  if (k === 'DECISION') {
    return (await reasoningEngine.explainDecision('next action', context, engineOpts)) ?? fallback;
  }
  if (k === 'REPAIR') {
    return (await reasoningEngine.explainRepair(context, engineOpts)) ?? fallback;
  }
  if (k === 'VALIDATION') {
    return (await reasoningEngine.observe(`validation: ${context}`, engineOpts)) ?? fallback;
  }
  if (k === 'OUTPUT' || k === 'BROWSER' || k === 'TOOL') {
    return (await reasoningEngine.think(context, { ...engineOpts, timeoutMs: Math.min(timeoutMs, 4000) })) ?? fallback;
  }

  // Generic fallback for unknown kinds.
  return (await reasoningEngine.think(context, engineOpts)) ?? fallback;
}

export default narrateStep;

