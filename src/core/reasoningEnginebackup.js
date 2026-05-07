// src/core/reasoningEngine.js
// Stateful, context-aware LLM reasoning engine.
// Every THINKING / PLAN / OBSERVE / DECISION log is generated here —
// no hardcoded canned sentences, ever.

import { chat, chatStructured } from '../ollama.js';

const MODEL = () => process.env.OLLAMA_MODEL || 'qwen2.5:7b';

// ─── State shape ──────────────────────────────────────────────────────────────

const EMPTY_STATE = () => ({
  url: '',
  iteration: 0,
  maxIterations: 10,
  currentPhase: '',
  previousPhase: '',
  framework: 'unknown',
  pageTitle: '',
  iframeCount: 0,
  consecutiveFailures: 0,
  totalFailures: 0,
  detectedAssets: { stylesheets: 0, scripts: 0, images: 0, fonts: 0 },
  attemptHistory: [],        // [{phase, success, iteration, error, summary}]
  knownIssues: [],
  lastError: null,
  ssim: null,
  structureScore: null,
  repairCount: 0,
  htmlLength: 0,
  navErrorType: null,        // 'timeout' | 'crash' | 'dns' | 'refused' | null
  lazyLoadObserved: false,
  hasHeavyImages: false,
});

// ─── ReasoningEngine ──────────────────────────────────────────────────────────

export class ReasoningEngine {
  constructor(model = MODEL()) {
    this.model = model;
    this.state = EMPTY_STATE();
    // Cache: situation hash → thought text. Keyed by situation prefix too to avoid collisions.
    this._cache = new Map();
  }

  // ── State mutators ─────────────────────────────────────────────────────────

  reset(url = '') {
    this.state = EMPTY_STATE();
    this.state.url = url;
    this._cache.clear();
  }

  setPhase(phase) {
    this.state.previousPhase = this.state.currentPhase;
    this.state.currentPhase  = phase;
  }

  update(patch) {
    Object.assign(this.state, patch);
  }

  setNavError(type) {
    this.state.navErrorType = type;
    if (type && !this.state.knownIssues.includes(type)) {
      this.state.knownIssues.push(type);
    }
  }

  recordAttempt(phase, success, details = {}) {
    const entry = {
      phase,
      success,
      iteration: this.state.iteration,
      error:   details.error   ? String(details.error).slice(0, 80)   : null,
      summary: details.summary ? String(details.summary).slice(0, 100) : '',
    };
    this.state.attemptHistory.push(entry);

    if (!success) {
      this.state.consecutiveFailures++;
      this.state.totalFailures++;
      if (details.error) {
        const errKey = String(details.error).slice(0, 60);
        if (!this.state.knownIssues.includes(errKey)) {
          this.state.knownIssues.push(errKey);
        }
        this.state.lastError = String(details.error).slice(0, 120);
      }
    } else {
      this.state.consecutiveFailures = 0;
    }
  }

  failuresForPhase(phase) {
    return this.state.attemptHistory.filter(a => a.phase === phase && !a.success).length;
  }

  successForPhase(phase) {
    return this.state.attemptHistory.some(a => a.phase === phase && a.success);
  }

  // ── Context builder ─────────────────────────────────────────────────────────

  buildContext() {
    const s = this.state;
    const history = s.attemptHistory.slice(-7)
      .map(h =>
        `  ${h.success ? '✓' : '✗'} ${h.phase}(iter ${h.iteration})${h.error ? ` err="${h.error}"` : ''}${h.summary ? ` — ${h.summary}` : ''}`
      )
      .join('\n') || '  (none yet)';

    const fw     = s.framework !== 'unknown' ? s.framework : 'static/unknown';
    const assets = s.detectedAssets;

    return `=== PIPELINE STATE ===\nurl: ${s.url}\nphase: ${s.currentPhase}  iteration: ${s.iteration}/${s.maxIterations}\nprev_phase: ${s.previousPhase || 'none'}\nframework: ${fw}\npage_title: ${s.pageTitle || '(not yet captured)'}\niframes: ${s.iframeCount}\nconsecutive_failures: ${s.consecutiveFailures}\ntotal_failures: ${s.totalFailures}\nassets_captured: css=${assets.stylesheets} img=${assets.images} fonts=${assets.fonts} js=${assets.scripts}\nlast_nav_error: ${s.navErrorType || 'none'}\nlast_error: ${s.lastError || 'none'}\nknown_issues: ${s.knownIssues.join(' | ') || 'none'}\nlazy_load_observed: ${s.lazyLoadObserved}\nhas_heavy_images: ${s.hasHeavyImages}\nhtml_length: ${s.htmlLength}\nssim: ${s.ssim !== null ? (s.ssim * 100).toFixed(1) + '%' : 'not_measured'}\nstructure_score: ${s.structureScore !== null ? (s.structureScore * 100).toFixed(0) + '%' : 'not_measured'}\nrepair_cycles: ${s.repairCount}\n\nrecent_history:\n${history}\n======================`;
  }

  // ── Core LLM call ───────────────────────────────────────────────────────────
  // FIX: accept `fallback` in opts so callers can supply a meaningful default.
  // FIX: include situation prefix in cache key to prevent collision across different situations
  //      that share the same state fingerprint.

  async _llmThought(situation, {
    timeoutMs  = 6000,
    temperature = 0.65,
    maxTokens  = 70,
    fallback,
  } = {}) {
    // Richer cache key: situational prefix (first 60 chars) + full state fingerprint.
    const situationKey = situation.slice(0, 60);
    const cacheKey = `${situationKey}|${this.state.iteration}|${this.state.currentPhase}|${this.state.consecutiveFailures}|${this.state.lastError}|${this.state.ssim}`;
    if (this._cache.has(cacheKey)) return this._cache.get(cacheKey);

    const context = this.buildContext();
    try {
      const res = await chat(
        [
          {
            role: 'system',
            content: `You are the inner voice of an autonomous web-scraping/cloning agent.\nGenerate ONE concise, specific thought (max 110 characters) that reflects the ACTUAL current situation.\nCritical rules:\n- Reference real data from the state: framework type, error messages, asset counts, iteration number.\n- If this is a retry after failure, explain WHY you're retrying and WHAT you're doing differently.\n- Never say generic phrases like "I should check hydration" or "I need the rendered page first".\n- If framework is nextjs/react/vue, mention the hydration strategy specific to that framework.\n- If there were consecutive failures, show awareness: "3rd attempt after timeout errors — trying..."\n- Vary vocabulary. Think like a senior engineer, not a script.\n- Output ONLY the thought text. No quotes, no labels, no JSON.`,
          },
          {
            role: 'user',
            content: `${context}\n\nSituation: ${situation}\n\nGenerate the thought:`,
          },
        ],
        this.model,
        { temperature, num_predict: maxTokens, timeoutMs }
      );
      const text = (res?.success ? res.content || '' : '').trim().slice(0, 120);
      if (text) {
        this._cache.set(cacheKey, text);
        return text;
      }
    } catch {
      // fall through to fallback
    }
    // Use caller-supplied fallback if available, otherwise derive from state context.
    return fallback || this._contextualFallback(situation);
  }

  // ── Contextual fallbacks (reference state, not canned sentences) ──────────

  _contextualFallback(situation) {
    const s     = this.state;
    const fw    = s.framework !== 'unknown' ? s.framework : null;
    const fails = s.consecutiveFailures;
    const iter  = s.iteration;
    const phase = s.currentPhase;

    if (situation.includes('navigate') || situation.includes('open page') || situation.includes('navigating')) {
      if (fails >= 2 && s.navErrorType === 'timeout') {
        return `Nav failed ${fails}× with timeout — switching to domcontentloaded + stability wait`;
      }
      if (fails >= 2 && s.navErrorType === 'dns') {
        return `DNS resolution failing after ${fails} attempts — URL may be incorrect or unreachable`;
      }
      if (fails >= 1) {
        return `Previous nav failed (${s.navErrorType || 'unknown error'}) — retrying with adjusted waitUntil`;
      }
      if (fw === 'nextjs') return `Next.js detected — waiting for __NEXT_DATA__ hydration before capture`;
      if (fw === 'react')  return `React SPA — waiting for data-reactroot hydration to settle`;
      if (fw === 'vue')    return `Vue app detected — waiting for DOM stability before extraction`;
      return `Opening ${s.url} — iter ${iter}, monitoring for hydration or lazy-load signals`;
    }

    if (situation.includes('lazy') || situation.includes('scroll')) {
      if (s.hasHeavyImages) {
        return `Heavy image count (${s.detectedAssets.images}) — full scroll required to flush lazy-loaded media`;
      }
      if (s.lazyLoadObserved) {
        return `Lazy-load attributes confirmed — scrolling full page height before DOM capture`;
      }
      return `Scrolling to trigger deferred content; lazy-load observed: ${s.lazyLoadObserved}`;
    }

    if (situation.includes('iframe')) {
      if (s.iframeCount > 3) return `${s.iframeCount} iframes found — prioritising same-origin traversal`;
      if (s.iframeCount === 0) return `No iframes in DOM — skipping iframe extraction pass`;
      return `${s.iframeCount} iframe(s) — attempting same-origin content extraction`;
    }

    if (situation.includes('style') || situation.includes('css') || situation.includes('stylesheet')) {
      const css = s.detectedAssets.stylesheets;
      if (css === 0) return `No external stylesheets intercepted — site likely uses CSS-in-JS or inline styles`;
      return `Resolving CSS variables across ${css} stylesheet(s) for visual parity`;
    }

    if (situation.includes('repair') || situation.includes('fix') || situation.includes('patch')) {
      const ssim = s.ssim !== null ? (s.ssim * 100).toFixed(0) : '?';
      const fc   = s.repairCount;
      return `Repair cycle ${fc + 1} — SSIM ${ssim}%, generating targeted CSS patch for structural gaps`;
    }

    if (situation.includes('screenshot') || situation.includes('visual') || situation.includes('pixel')) {
      if (s.ssim !== null) {
        return `Previous SSIM was ${(s.ssim * 100).toFixed(1)}% — recapturing to measure improvement`;
      }
      return `Capturing screenshots for pixel-level diff analysis`;
    }

    if (situation.includes('download') || situation.includes('asset')) {
      const img = s.detectedAssets.images;
      const css = s.detectedAssets.stylesheets;
      return `Downloading ${img} images and ${css} stylesheets for local rendering`;
    }

    if (fails > 0) {
      return `Attempt ${iter} — previous ${phase} failed (${s.lastError || 'unknown error'}), retrying`;
    }

    return `Executing ${phase || 'step'} — iter ${iter}`;
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /** Generate a THINKING log */
  async think(situation, opts) {
    return this._llmThought(`thinking: ${situation}`, opts);
  }

  /** Generate a PLAN log */
  async plan(situation, opts) {
    return this._llmThought(`planning: ${situation}`, opts);
  }

  /** Generate an OBSERVE log from tool result */
  async observe(resultSummary, opts) {
    return this._llmThought(`observing result: ${resultSummary}`, opts);
  }

  /** Generate a DECISION explanation */
  async explainDecision(action, context, opts) {
    return this._llmThought(`decided to do "${action}" because: ${context}`, opts);
  }

  /** Generate a REPAIR explanation */
  async explainRepair(details, opts) {
    return this._llmThought(`repairing: ${details}`, opts);
  }

  // ── LLM Phase Planner ───────────────────────────────────────────────────────
  // Given a phase and available steps, the LLM decides execution order + rationale.

  async planPhaseSteps(phase, availableSteps) {
    const SCHEMA = {
      type: 'object',
      properties: {
        steps:      { type: 'array', items: { type: 'string' } },
        reasoning:  { type: 'string' },
        skip_steps: { type: 'array', items: { type: 'string' } },
      },
      required: ['steps', 'reasoning'],
    };

    const context = this.buildContext();
    try {
      const res = await chatStructured(
        [
          {
            role: 'system',
            content: `You are the step-planner for a web cloning agent.\nGiven the current pipeline state and available steps, decide:\n1. Which steps to execute (ordered list from availableSteps).\n2. Brief reasoning (1-2 sentences) referencing actual state data.\n3. Any steps to skip and why.\nOnly include steps that appear in availableSteps. Output JSON only.`,
          },
          {
            role: 'user',
            content: `${context}\n\nPhase: ${phase}\nAvailable steps: ${availableSteps.join(', ')}\n\nPlan the steps:`,
          },
        ],
        SCHEMA,
        this.model,
        { temperature: 0.2, timeoutMs: 10000 }
      );

      if (res?.success && Array.isArray(res.data?.steps) && res.data.steps.length > 0) {
        const valid = res.data.steps.filter(s => availableSteps.includes(s));
        return {
          steps:   valid.length > 0 ? valid : availableSteps,
          reasoning: res.data.reasoning || `Running all ${availableSteps.length} steps for ${phase}`,
          skipped: res.data.skip_steps || [],
        };
      }
    } catch {
      // fall through
    }

    return {
      steps:    availableSteps,
      reasoning: `Running all ${availableSteps.length} steps for phase ${phase} (iter ${this.state.iteration})`,
      skipped:  [],
    };
  }
}

// ─── Singleton ─────────────────────────────────────────────────────────────────
export const reasoningEngine = new ReasoningEngine();
export default reasoningEngine;
