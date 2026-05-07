// src/pipeline/pipelineRunner.js
// Fully LLM-orchestrated clone pipeline.
// The reasoning engine generates every THINK / PLAN / OBSERVE / DECISION log.
// Within each phase the LLM plans its own step execution order.
// Cross-phase transitions are decided by a structured LLM call (decideNextAction).
//
// FIXES applied vs previous version:
//   - engine.reset(url) is called at the top of every run to prevent state bleed
//   - MAX_RETRY_PER_PHASE added to prevent infinite retry loops on failed phases
//   - phase4Generate no longer has duplicate function definition
//   - buildStateSnapshot includes framework, knownIssues, navErrorType for richer decisions
//   - inferAssetSubdir uses regex for correctness
//   - cloneHtmlAndAssets properly deduplicates before download
//   - repair LLM call has a shorter-context fallback if first call times out

import { withPage, triggerLazyLoad } from '../browser/pageController.js';
import { snapshot, extractTextContent } from '../extractors/domExtractor.js';
import { extractIframeContent } from '../extractors/iframeExtractor.js';
import {
  getComputedStyles,
  downloadStylesheets,
  parseCssVariables,
  resolveCssVariables,
  extractCssUrlsFromSheets,
} from '../extractors/cssExtractor.js';
import {
  download_assets_batch,
  download_images,
  urlToLocalPath,
  extractCssUrls,
  rewriteCssUrls,
} from '../assets.js';
import { compareScreenshots } from '../compare.js';
import { analyzeScreenshots } from '../vision.js';
import { puppeteer_screenshot, puppeteer_collect_render_metrics } from '../puppeteer.js';
import fs from 'fs-extra';
import path from 'path';
import * as cheerio from 'cheerio';
import { resolveUrl } from '../utils/url.js';
import { browserPool as sharedBrowserPool } from '../browser/browserPool.js';
import { closeBrowser as closeScreenshotBrowserPool } from '../puppeteer.js';
import { agentLogger } from '../agentLogger.js';
import { startStaticServer } from '../localServer.js';
import { chatStructured } from '../ollama.js';
import { checkRobotsAllowed } from '../fetcher.js';
import { reasoningEngine } from '../core/reasoningEngine.js';

const OUTPUT_DIR    = path.resolve(process.cwd(), 'output');
const OUTPUT_INDEX  = path.join(OUTPUT_DIR, 'index.html');
const COMPARE_DIR   = path.join(OUTPUT_DIR, 'compare');
const MAX_ITERATIONS       = 10;
const MAX_RETRY_PER_PHASE  = 3;   // FIX: prevent infinite retry loops on a single phase
const DECISION_MODEL       = () => process.env.OLLAMA_MODEL || 'qwen2.5:7b';
const CSS_VAR_CACHE        = path.join(OUTPUT_DIR, 'logs', 'css_vars_cache.json');
const MANIFEST_PATH        = path.join(OUTPUT_DIR, 'manifest.json');

const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    next_action: {
      type: 'string',
      enum: ['analyze', 'extract', 'download', 'generate', 'validate', 'repair', 'done', 'abort'],
    },
    reasoning:           { type: 'string' },
    repair_instructions: { type: 'string' },
  },
  required: ['next_action', 'reasoning'],
};

let _lastDecisionAt = 0;

// ─── Main entry point ─────────────────────────────────────────────────────────

export async function runClonePipeline(url, session) {
  // FIX: always reset the singleton engine at the start of each pipeline run
  // to prevent state from a previous clone bleeding into this one.
  reasoningEngine.reset(url);
  reasoningEngine.update({ maxIterations: MAX_ITERATIONS });

  const context = {
    url,
    sessionId:    session.sessionId,
    sharedMemory: {},
    history:      [],
    phaseRetries: {},  // tracks per-phase retry counts
  };

  const phaseMap = {
    analyze:  (ctx) => phase1Analyze(url, ctx),
    extract:  (ctx) => phase2Extract(url, ctx),
    download: (ctx) => phase3Download(url, ctx),
    generate: (ctx) => phase4Generate(url, ctx),
    validate: (ctx) => phase5Validate(url, ctx),
    repair:   (ctx) => phase6Repair(url, ctx),
  };

  let currentAction = 'analyze';
  let iteration     = 0;
  const runStartedAt = Date.now();

  try {
    agentLogger.resetSessionUsage();

    const robots = await checkRobotsAllowed(url);
    if (!robots.allowed) {
      agentLogger.error(`Blocked by robots.txt: ${robots.reason}`);
      return { error: 'robots_disallowed', robots };
    }

    agentLogger.plan(
      await reasoningEngine.plan(`starting clone pipeline for ${url} — session ${session.sessionId}`)
    );

    // ── Main agentic loop ────────────────────────────────────────────────────
    while (iteration < MAX_ITERATIONS) {
      iteration++;
      reasoningEngine.update({ iteration });
      reasoningEngine.setPhase(currentAction);

      agentLogger.simpleLog('INFO', `[iter ${iteration}] action=${currentAction}`);

      if (currentAction === 'done' || currentAction === 'abort') break;

      const runner = phaseMap[currentAction];
      if (!runner) {
        agentLogger.error(`Unknown action "${currentAction}" — aborting`);
        break;
      }

      // FIX: enforce max retries per phase to prevent infinite loops
      const retryKey = currentAction;
      context.phaseRetries[retryKey] = (context.phaseRetries[retryKey] || 0);
      if (context.phaseRetries[retryKey] >= MAX_RETRY_PER_PHASE) {
        agentLogger.error(
          await reasoningEngine.observe(
            `phase "${currentAction}" exceeded max retries (${MAX_RETRY_PER_PHASE}) — skipping to next`,
            { timeoutMs: 4000 }
          )
        );
        // Force advancement: find next unrun phase
        const sequence = ['analyze', 'extract', 'download', 'generate', 'validate'];
        const done = new Set(context.history.map(h => h.action));
        const next = sequence.find(s => !done.has(s) && s !== currentAction);
        currentAction = next || 'done';
        continue;
      }

      agentLogger.phaseStart(`Phase: ${currentAction}`, '🔹');
      const result = await runner(context);
      agentLogger.phaseEnd(`${currentAction} complete`, { ok: result?.success !== false });

      reasoningEngine.recordAttempt(currentAction, result?.success !== false, {
        error:   result?.error,
        summary: result?.summary,
      });

      context.history.push({
        action:  currentAction,
        success: result?.success !== false,
        summary: result?.summary || '',
      });
      context.sharedMemory[`${currentAction}_result`] = result;

      // Track retries for the current phase
      if (result?.success === false) {
        context.phaseRetries[retryKey]++;
      } else {
        // Reset retry count on success so re-runs after repair don't exhaust budget
        context.phaseRetries[retryKey] = 0;
      }

      if (currentAction === 'repair') {
        context.sharedMemory.repair_count = (context.sharedMemory.repair_count || 0) + 1;
        reasoningEngine.update({ repairCount: context.sharedMemory.repair_count });
      }

      if (session?.dryRun && currentAction === 'extract') {
        currentAction = 'done';
        continue;
      }

      // — Emit validation summary with engine context —
      if (currentAction === 'validate') {
        const ssim = Number(result?.visual?.ssim  || 0);
        const str  = Number(result?.structure?.score || 0);
        reasoningEngine.update({ ssim, structureScore: str });
        agentLogger.validate(
          await reasoningEngine.observe(
            `validation ssim=${(ssim * 100).toFixed(1)}% structure=${(str * 100).toFixed(0)}%`,
            { timeoutMs: 5000 }
          )
        );
      }

      // — LLM decides next action —
      const stateSnap     = buildStateSnapshot(context);
      const decision      = await decideNextAction(stateSnap, DECISION_MODEL());
      const decisionThought = await reasoningEngine.explainDecision(
        decision.next_action,
        decision.reasoning,
        { timeoutMs: 5000 }
      );
      agentLogger.decisionCard(decision.next_action, decisionThought || decision.reasoning);

      if (decision.next_action === 'repair' && decision.repair_instructions) {
        context.sharedMemory.repair_instructions = decision.repair_instructions;
      }
      currentAction = decision.next_action;
    }

    // ── Done ──────────────────────────────────────────────────────────────────
    agentLogger.output(
      await reasoningEngine.observe(`clone complete — output at ${OUTPUT_INDEX}`, { timeoutMs: 5000 })
    );

    const validation = context.sharedMemory.validation || {};
    agentLogger.summaryCard({
      url,
      ssim:           Number(validation.visual?.ssim   || 0),
      structureScore: Number(validation.structure?.score || 0),
      outputPath:     OUTPUT_INDEX,
      repairCycles:   Number(context.sharedMemory.repair_count || 0),
      duration:       ((Date.now() - runStartedAt) / 1000).toFixed(1),
    });

    return context.sharedMemory;

  } finally {
    // Ensure browsers don't keep Node alive after a clone run.
    await Promise.allSettled([
      sharedBrowserPool.resetAll(),
      closeScreenshotBrowserPool(),
    ]);
  }
}

// ─── Decision making ──────────────────────────────────────────────────────────

async function decideNextAction(stateSnapshot, model) {
  // Rate-limit: if called within 500ms, use fast fallback
  if (Date.now() - _lastDecisionAt < 500) {
    return inferNextActionFromHistory(stateSnapshot);
  }

  const systemPrompt =
    'You are an autonomous website cloning agent making pipeline decisions.\n' +
    'Rules:\n' +
    '- Execute in order: analyze → extract → download → generate → validate.\n' +
    '- After validate: if ssim > 0.75 AND structure.valid → done.\n' +
    '- After validate: if ssim <= 0.75 OR structure invalid → repair with specific repair_instructions.\n' +
    '- After repair: validate again.\n' +
    '- If analyze keeps failing (>2 times) → still proceed to extract (page may be static).\n' +
    '- If generate failed → retry generate.\n' +
    '- If repair_count >= 2 → done regardless of score.\n' +
    '- Only abort on fatal DNS errors with no recovery path.\n' +
    'Output JSON only.';

  agentLogger.recordLlmCall();
  const res = await chatStructured(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: `Pipeline state:\n${stateSnapshot}` },
    ],
    DECISION_SCHEMA,
    model,
    { temperature: 0.1, timeoutMs: 15000 }
  );

  if (res?.success && res.data?.next_action) {
    _lastDecisionAt = Date.now();
    return res.data;
  }
  return inferNextActionFromHistory(stateSnapshot);
}

function buildStateSnapshot(context) {
  const validation  = context.sharedMemory.validate_result || context.sharedMemory.validation || null;
  const repairCount = context.history.filter((h) => h.action === 'repair').length;
  const engine      = reasoningEngine;

  return JSON.stringify({
    completed_actions: context.history.map((h) => ({ action: h.action, success: h.success })),
    phase_retries:     context.phaseRetries,
    repair_count:      repairCount,
    framework:         engine.state.framework,
    nav_error_type:    engine.state.navErrorType,
    known_issues:      engine.state.knownIssues,
    validation: validation
      ? {
          ssim:            validation.visual?.ssim,
          structure_valid: validation.structure?.valid,
          structure_score: validation.structure?.score,
        }
      : null,
    html_valid:      context.sharedMemory.generatedHtmlValidation?.valid ?? false,
    has_screenshots: Boolean(validation?.screenshots),
  }, null, 2);
}

function inferNextActionFromHistory(stateSnapshot) {
  try {
    const state    = JSON.parse(stateSnapshot);
    const done     = new Set(state.completed_actions.map((h) => h.action));
    const sequence = ['analyze', 'extract', 'download', 'generate', 'validate'];
    for (const step of sequence) {
      if (!done.has(step)) return { next_action: step, reasoning: 'fallback: next in sequence' };
    }
    const ssim = state.validation?.ssim ?? 0;
    if (ssim < 0.75 && state.repair_count < 2) {
      return { next_action: 'repair', reasoning: 'fallback: low ssim' };
    }
    return { next_action: 'done', reasoning: 'fallback: all phases complete' };
  } catch {
    return { next_action: 'done', reasoning: 'fallback: state parse error' };
  }
}

export { inferNextActionFromHistory };

// ─── Phase 1: Analyze ─────────────────────────────────────────────────────────

async function phase1Analyze(url, context) {
  const engine = reasoningEngine;

  // LLM decides which steps to execute and in what order.
  const plan = await engine.planPhaseSteps('analyze', [
    'triggerLazyLoad',
    'captureHTML',
    'snapshotDOM',
    'extractIframes',
  ]);
  agentLogger.plan(plan.reasoning);

  const result = await withPage(url, async (page, meta) => {
    const results = {};

    for (const step of plan.steps) {
      switch (step) {
        case 'triggerLazyLoad': {
          const hasLazy = await page.evaluate(() =>
            document.querySelectorAll('[data-src],[loading="lazy"],[data-lazy]').length > 0
          ).catch(() => false);
          const imgCount = await page.evaluate(() => document.images.length).catch(() => 0);
          const heavy    = imgCount > 15;
          engine.update({ lazyLoadObserved: hasLazy, hasHeavyImages: heavy });

          agentLogger.think(
            await engine.think(
              `lazy-load check: lazy_attrs=${hasLazy} image_count=${imgCount} heavy=${heavy}`,
              { timeoutMs: 4000 }
            )
          );
          agentLogger.tool(
            await engine.think('scrolling page to flush deferred content', { timeoutMs: 4000 })
          );
          await triggerLazyLoad(page);
          break;
        }

        case 'captureHTML': {
          agentLogger.tool(
            await engine.think('capturing full rendered HTML after JS execution', { timeoutMs: 4000 })
          );
          results.html  = await page.content();
          results.title = await page.title().catch(() => '');
          engine.update({ pageTitle: results.title, htmlLength: results.html?.length || 0 });
          agentLogger.observe(
            await engine.observe(
              `HTML captured: length=${results.html?.length || 0} title="${results.title}"`,
              { timeoutMs: 4000 }
            )
          );
          break;
        }

        case 'snapshotDOM': {
          agentLogger.tool(
            await engine.think('building DOM snapshot with computed rects and style data', { timeoutMs: 4000 })
          );
          results.domSnapshot = await snapshot(page);
          results.textContent = await extractTextContent(page);
          break;
        }

        case 'extractIframes': {
          agentLogger.tool(
            await engine.think(
              `extracting iframe content — known iframe count: ${engine.state.iframeCount}`,
              { timeoutMs: 4000 }
            )
          );
          results.iframes = await extractIframeContent(page);
          const count     = (results.iframes || []).length;
          const accessible = (results.iframes || []).filter(f => f.accessible).length;
          engine.update({ iframeCount: count });
          agentLogger.observe(
            await engine.observe(
              `iframe extraction: found=${count} accessible=${accessible}`,
              { timeoutMs: 4000 }
            )
          );
          break;
        }
      }
    }
    return results;
  });

  context.sharedMemory.rawHtml     = result.result?.html        || '';
  context.sharedMemory.pageTitle   = result.result?.title       || '';
  context.sharedMemory.domSnapshot = result.result?.domSnapshot || null;
  context.sharedMemory.textContent = result.result?.textContent || '';
  context.sharedMemory.iframes     = result.result?.iframes     || [];

  agentLogger.observe(
    await engine.observe(
      `analyze done — title="${context.sharedMemory.pageTitle}" iframes=${context.sharedMemory.iframes.length} html=${context.sharedMemory.rawHtml.length}b`,
      { timeoutMs: 5000 }
    )
  );

  return {
    success: result.success,
    summary: `Analyzed: title="${context.sharedMemory.pageTitle}", iframes=${context.sharedMemory.iframes.length}, html=${context.sharedMemory.rawHtml.length}b`,
  };
}

// ─── Phase 2: Extract ────────────────────────────────────────────────────────

async function phase2Extract(url, context) {
  const engine = reasoningEngine;

  const plan = await engine.planPhaseSteps('extract', [
    'extractComputedStyles',
    'downloadStylesheets',
    'resolveCssVariables',
  ]);
  agentLogger.plan(plan.reasoning);

  const result = await withPage(url, async (page, meta) => {
    const selectors = ['header', 'nav', 'footer', 'main', 'h1', 'h2', 'button', '.hero', '[class*="hero"]'];
    agentLogger.think(
      await engine.think(
        `extracting computed styles — ${selectors.length} selectors, framework=${meta.framework}`,
        { timeoutMs: 4000 }
      )
    );
    agentLogger.tool(
      await engine.think('running getComputedStyles across key layout elements', { timeoutMs: 4000 })
    );
    const styles = await getComputedStyles(page, selectors);
    return { styles, framework: meta.framework };
  }, { collectAssets: true });

  const css = result.collectedAssets?.stylesheets?.length || 0;
  const img = result.collectedAssets?.images?.length      || 0;
  const fnt = result.collectedAssets?.fonts?.length       || 0;
  const js  = result.collectedAssets?.scripts?.length     || 0;
  engine.update({ detectedAssets: { stylesheets: css, images: img, fonts: fnt, scripts: js } });

  agentLogger.observe(
    await engine.observe(
      `network capture: css=${css} images=${img} fonts=${fnt} scripts=${js}`,
      { timeoutMs: 5000 }
    )
  );

  agentLogger.tool(
    await engine.think(
      `downloading ${css} stylesheet(s) to resolve CSS custom properties`,
      { timeoutMs: 4000 }
    )
  );
  const stylesheets = await downloadStylesheets(result.collectedAssets?.stylesheets || []);
  const varMap      = new Map();
  for (const sheet of stylesheets) {
    const vars = parseCssVariables(sheet.css || '');
    for (const [k, v] of vars.entries()) varMap.set(k, v);
  }
  const resolvedVars = await resolveCssVariablesCached(stylesheets, varMap);

  agentLogger.observe(
    await engine.observe(
      `CSS variables: resolved=${resolvedVars.size} across ${stylesheets.length} sheet(s)`,
      { timeoutMs: 4000 }
    )
  );

  context.sharedMemory.computedStyles    = result.result?.styles || null;
  context.sharedMemory.resolvedVariables = Object.fromEntries(resolvedVars.entries());
  context.sharedMemory.stylesheets       = stylesheets;
  context.sharedMemory.cssUrls           = extractCssUrlsFromSheets(stylesheets);
  context.sharedMemory.assets            = result.collectedAssets || { stylesheets: [], scripts: [], images: [], fonts: [] };

  return {
    success: result.success,
    summary: `Extracted: css=${css} img=${img} fonts=${fnt} vars=${resolvedVars.size}`,
  };
}

// ─── Phase 3: Download ───────────────────────────────────────────────────────

async function phase3Download(url, context) {
  const engine   = reasoningEngine;
  const images   = context.sharedMemory?.assets?.images || [];
  const cssUrls  = (context.sharedMemory.cssUrls || [])
    .map(u => (typeof u === 'string' ? u : u.resolved || u.url || ''))
    .filter(Boolean);
  const pageUrls = [
    ...(context.sharedMemory.assets?.stylesheets || []),
    ...(context.sharedMemory.assets?.scripts     || []),
    ...(context.sharedMemory.assets?.fonts       || []),
  ].filter(Boolean);

  agentLogger.plan(
    await engine.plan(
      `downloading: ${images.length} images, ${cssUrls.length} css-url() assets, ${pageUrls.length} page assets`,
      { timeoutMs: 5000 }
    )
  );

  agentLogger.tool(
    await engine.think(`starting image batch — ${images.length} images`, { timeoutMs: 4000 })
  );
  const downloaded = await download_images(images);

  agentLogger.tool(
    await engine.think(`downloading ${cssUrls.length} CSS url() referenced assets`, { timeoutMs: 4000 })
  );
  const cssAssets = await download_assets_batch(
    cssUrls.map(u => ({ url: u, local_path: urlToLocalPath(u, 'assets') }))
  );

  agentLogger.tool(
    await engine.think(`downloading ${pageUrls.length} page assets (scripts/fonts/css)`, { timeoutMs: 4000 })
  );
  const pageAssets = await download_assets_batch(
    pageUrls.map(u => ({ url: u, local_path: urlToLocalPath(u, inferAssetSubdir(u)) }))
  );

  const totalOk   = (cssAssets.succeeded || 0) + (pageAssets.succeeded || 0);
  const totalFail = (cssAssets.failed    || 0) + (pageAssets.failed    || 0);

  agentLogger.observe(
    await engine.observe(
      `download complete — succeeded=${totalOk} failed=${totalFail}`,
      { timeoutMs: 4000 }
    )
  );

  context.sharedMemory.downloadedAssets = {
    images:       downloaded,
    cssDiscovered: cssAssets,
    pageAssets,
  };

  return { success: true, summary: `Downloaded: ok=${totalOk} fail=${totalFail}` };
}

// ─── Phase 4: Generate ───────────────────────────────────────────────────────

async function phase4Generate(url, context) {
  const engine = reasoningEngine;

  agentLogger.plan(
    await engine.plan(
      `generating local clone — rewriting asset URLs, producing runnable index.html`,
      { timeoutMs: 5000 }
    )
  );

  const rawHtml = context.sharedMemory?.rawHtml || '';

  await fs.ensureDir(OUTPUT_DIR);
  await fs.ensureDir(COMPARE_DIR);
  await fs.ensureDir(path.join(OUTPUT_DIR, 'assets'));
  await fs.writeFile(path.join(OUTPUT_DIR, '.gitignore'), '*\n!.gitignore\n', 'utf8').catch(() => {});

  agentLogger.tool(
    await engine.think(
      `cloning HTML and rewriting ${context.sharedMemory.assets?.stylesheets?.length || 0} stylesheet refs to local paths`,
      { timeoutMs: 4000 }
    )
  );

  const { html: rewrittenHtml, urlMap } = await cloneHtmlAndAssets({
    html:            rawHtml,
    baseUrl:         url,
    outputDir:       OUTPUT_DIR,
    collectedAssets: context.sharedMemory?.assets || null,
  });

  agentLogger.observe(
    await engine.observe(
      `HTML rewrite complete — mapped ${urlMap.size} asset URLs to local paths`,
      { timeoutMs: 4000 }
    )
  );

  await fs.writeFile(OUTPUT_INDEX, rewrittenHtml, 'utf8');
  await writeManifest(context, urlMap);

  const htmlValidation = validateGeneratedHtml(rewrittenHtml);
  context.sharedMemory.generatedHtml           = rewrittenHtml;
  context.sharedMemory.generatedHtmlPath       = OUTPUT_INDEX;
  context.sharedMemory.generatedHtmlValidation = htmlValidation;
  context.sharedMemory.assetUrlMapSize         = urlMap.size;

  if (!htmlValidation.valid) {
    agentLogger.error(
      await engine.observe(
        `HTML validation failed: ${htmlValidation.reasons.join(', ')}`,
        { timeoutMs: 4000 }
      )
    );
  }

  return {
    success: htmlValidation.valid,
    summary: htmlValidation.valid
      ? `Generated valid HTML (${rewrittenHtml.length}b, ${urlMap.size} assets mapped)`
      : `HTML invalid: ${htmlValidation.reasons.join(', ')}`,
  };
}

// ─── Phase 5: Validate ───────────────────────────────────────────────────────

async function phase5Validate(url, context) {
  const engine = reasoningEngine;

  const htmlValidation = context.sharedMemory.generatedHtmlValidation || { valid: false, reasons: ['not_validated'] };
  if (!htmlValidation.valid) {
    agentLogger.error(
      await engine.observe(
        `skipping visual validation — HTML invalid: ${htmlValidation.reasons.join(', ')}`,
        { timeoutMs: 4000 }
      )
    );
    context.sharedMemory.validation = { success: false, error: 'HTML invalid', htmlValidation };
    return { success: false, summary: 'Skipped: invalid HTML' };
  }

  await fs.ensureDir(COMPARE_DIR);
  const sid          = context.sessionId;
  const originalShot = path.join(COMPARE_DIR, `original_${sid}.png`);
  const cloneShot    = path.join(COMPARE_DIR, `clone_${sid}.png`);
  const diffShot     = path.join(COMPARE_DIR, `diff_${sid}.png`);

  agentLogger.validate(
    await engine.observe('starting local HTTP server to render clone in browser', { timeoutMs: 4000 })
  );
  const server   = await startStaticServer(OUTPUT_DIR, 0);
  const cloneUrl = `${server.url}/index.html`;

  // — Scale metrics comparison —
  const [origM, cloneM] = await Promise.all([
    puppeteer_collect_render_metrics(url),
    puppeteer_collect_render_metrics(cloneUrl),
  ]);

  if (origM.success && cloneM.success) {
    const o = origM.metrics;
    const c = cloneM.metrics;
    agentLogger.observe(
      await engine.observe(
        `render metrics — orig rootFont=${o.rootFontSizePx}px clone=${c.rootFontSizePx}px orig container=${o.mainContainerWidthPx}px clone=${c.mainContainerWidthPx}px`,
        { timeoutMs: 5000 }
      )
    );

    const rootR      = ratio(c.rootFontSizePx, o.rootFontSizePx);
    const containerR = ratio(c.mainContainerWidthPx, o.mainContainerWidthPx);
    const heroR      = ratio(c.heroH1FontSizePx, o.heroH1FontSizePx);

    if (isRatioLow(rootR) || isRatioLow(containerR) || isRatioLow(heroR)) {
      agentLogger.decision(
        await engine.explainDecision(
          'apply scale repair',
          `rootFontRatio=${rootR} containerRatio=${containerR} heroRatio=${heroR}`,
          { timeoutMs: 4000 }
        )
      );
      await applyScaleRepair(context.sharedMemory.generatedHtmlPath, { rootFontRatio: rootR, containerRatio: containerR });
      agentLogger.repair(
        await engine.explainRepair(
          `scale correction patch applied — root=${rootR} container=${containerR}`,
          { timeoutMs: 4000 }
        )
      );
    } else {
      agentLogger.decision(
        await engine.explainDecision(
          'skip scale repair',
          `ratios within range: root=${rootR} container=${containerR}`,
          { timeoutMs: 4000 }
        )
      );
    }
  }

  // — Screenshots —
  agentLogger.validate(
    await engine.think('capturing screenshots for pixel-level comparison', { timeoutMs: 4000 })
  );

  const withTimeout = (p, ms, label) =>
    Promise.race([
      p,
      new Promise((res) => setTimeout(() => res({ success: false, url: label, error: `timeout_${ms}ms` }), ms)),
    ]);

  agentLogger.tool(
    await engine.think('capturing original site screenshot — full page render', { timeoutMs: 4000 })
  );
  const origResult = await withTimeout(puppeteer_screenshot(url, originalShot), 30000, 'original');

  agentLogger.tool(
    await engine.think('capturing cloned site screenshot from local server', { timeoutMs: 4000 })
  );
  const cloneResult = await withTimeout(puppeteer_screenshot(cloneUrl, cloneShot), 30000, 'clone');
  await server.close().catch(() => {});

  if (!origResult.success || !cloneResult.success) {
    const err = [origResult.error, cloneResult.error].filter(Boolean).join(' | ') || 'screenshot_failed';
    agentLogger.error(
      await engine.observe(`screenshot capture failed: ${err}`, { timeoutMs: 4000 })
    );
    context.sharedMemory.validation = { success: false, error: err, htmlValidation };
    return { success: false, summary: `Screenshot failed: ${err}` };
  }

  agentLogger.observe(
    await engine.observe('both screenshots captured — running pixel diff', { timeoutMs: 4000 })
  );

  const visual = await compareScreenshots(originalShot, cloneShot, diffShot).catch(() => ({ success: false }));

  if (visual?.success) {
    agentLogger.observe(
      await engine.observe(
        `pixel diff: ssim=${(visual.ssim * 100).toFixed(1)}% diffRatio=${(visual.diff_ratio * 100).toFixed(1)}% hotspots=${visual.hotspots?.length || 0}`,
        { timeoutMs: 5000 }
      )
    );
    if (visual.hotspots?.length) {
      const top = visual.hotspots.slice(0, 3)
        .map((h, i) => `#${i + 1}(${h.x},${h.y} ${h.w}x${h.h})`).join(' ');
      agentLogger.simpleLog('OBSERVE', `Diff regions: ${top}`);
    }
  }

  agentLogger.validate(
    await engine.think('running LLaVA vision analysis for semantic quality check', { timeoutMs: 4000 })
  );

  const vision = visual.success
    ? await Promise.race([
        analyzeScreenshots({ originalPath: originalShot, clonePath: cloneShot, diffPath: diffShot }),
        new Promise((res) => setTimeout(() => res({ success: false, error: 'vision_timeout' }), 20000)),
      ])
    : { success: false, error: 'diff_failed' };

  if (!vision.success) {
    agentLogger.observe(
      await engine.observe(`vision analysis unavailable: ${vision.error}`, { timeoutMs: 4000 })
    );
  }

  const structure = evaluateCloneStructure(context.sharedMemory.generatedHtml || '');
  const success   = visual.success && structure.valid;
  const ssim      = visual.ssim || 0;

  agentLogger.decision(
    await engine.explainDecision(
      success ? 'done' : 'repair',
      `ssim=${(ssim * 100).toFixed(1)}% structure=${(structure.score * 100).toFixed(0)}% valid=${structure.valid}`,
      { timeoutMs: 5000 }
    )
  );

  context.sharedMemory.validation = {
    success,
    htmlValidation,
    structure,
    visual,
    vision,
    screenshots: { originalShot, cloneShot, diffShot },
  };

  return {
    success,
    summary: `ssim=${(ssim * 100).toFixed(1)}% structure=${(structure.score * 100).toFixed(0)}%`,
    visual,
    structure,
    screenshots: { originalShot, cloneShot, diffShot },
  };
}

// ─── Phase 6: Repair ────────────────────────────────────────────────────────

async function phase6Repair(url, context) {
  const engine       = reasoningEngine;
  const instructions = String(context.sharedMemory.repair_instructions || '').trim();
  const validation   = context.sharedMemory.validate_result || context.sharedMemory.validation || {};
  const htmlPath     = context.sharedMemory.generatedHtmlPath;

  if (!htmlPath || !(await fs.pathExists(htmlPath))) {
    return { success: false, summary: 'No HTML file to repair' };
  }

  const structureChecks = validation?.structure?.checks || {};
  const ssim            = validation?.visual?.ssim || 0;
  const failedChecks    = Object.entries(structureChecks).filter(([, v]) => !v).map(([k]) => k);
  const currentHtml     = await fs.readFile(htmlPath, 'utf8').catch(() => '');

  agentLogger.repair(
    await engine.explainRepair(
      `ssim=${(ssim * 100).toFixed(1)}% failedChecks=[${failedChecks.join(',')}] repairCycle=${engine.state.repairCount + 1}`,
      { timeoutMs: 5000 }
    )
  );

  const REPAIR_SCHEMA = {
    type: 'object',
    properties: {
      css_patch:       { type: 'string' },
      html_insertions: { type: 'string' },
      reasoning:       { type: 'string' },
    },
    required: ['css_patch', 'reasoning'],
  };

  agentLogger.recordLlmCall();
  agentLogger.tool(
    await engine.think(
      `generating CSS repair patch targeting: ${failedChecks.join(', ') || 'visual alignment issues'}`,
      { timeoutMs: 4000 }
    )
  );

  let repairRes = await chatStructured(
    [
      {
        role: 'system',
        content: 'You are a CSS/HTML repair agent. Produce a minimal, targeted CSS patch to fix the listed issues.',
      },
      {
        role: 'user',
        content:
          `URL: ${url}\n` +
          `SSIM score: ${ssim} (target > 0.75)\n` +
          `Failed structure checks: ${failedChecks.join(', ') || 'none'}\n` +
          `Custom instructions: ${instructions || 'none'}\n` +
          `HTML sample:\n${currentHtml.slice(0, 3000)}`,
      },
    ],
    REPAIR_SCHEMA,
    DECISION_MODEL(),
    { temperature: 0.2, timeoutMs: 30000 }
  );

  // FIX: if first call timed out, retry with a shorter context
  if (!repairRes?.success && /timeout/i.test(String(repairRes?.error || ''))) {
    agentLogger.retry(
      await engine.observe('repair LLM timed out — retrying with shorter context', { timeoutMs: 3000 })
    );
    agentLogger.recordLlmCall();
    repairRes = await chatStructured(
      [
        {
          role: 'system',
          content: 'You are a CSS repair agent. Output exactly 3 CSS rules targeting the failed checks.',
        },
        {
          role: 'user',
          content:
            `URL: ${url}\nSSIM: ${ssim}\nFailed checks: ${failedChecks.join(', ') || 'none'}\n` +
            `HTML sample:\n${currentHtml.slice(0, 800)}`,
        },
      ],
      REPAIR_SCHEMA,
      DECISION_MODEL(),
      { temperature: 0.2, timeoutMs: 15000 }
    );
  }

  if (!repairRes?.success || !repairRes.data?.css_patch) {
    agentLogger.error(
      await engine.observe('repair LLM call failed — no CSS patch returned', { timeoutMs: 4000 })
    );
    return { success: false, summary: 'LLM repair call failed' };
  }

  let html = currentHtml;
  const patchTag = `<style id="llm-repair-${Date.now()}">\n${repairRes.data.css_patch}\n</style>`;
  html = html.includes('</head>')
    ? html.replace('</head>', `${patchTag}\n</head>`)
    : `${patchTag}\n${html}`;

  if (repairRes.data.html_insertions && html.includes('</body>')) {
    html = html.replace('</body>', `${repairRes.data.html_insertions}\n</body>`);
  }

  await fs.writeFile(htmlPath, html, 'utf8');

  agentLogger.repair(
    await engine.explainRepair(
      `patch applied (${repairRes.data.css_patch.length}b) — ${repairRes.data.reasoning || 'targeted corrections'}`,
      { timeoutMs: 4000 }
    )
  );

  return { success: true, summary: `Repair: ${repairRes.data.reasoning || 'visual corrections'}` };
}

// ─── Utilities ────────────────────────────────────────────────────────────────

async function resolveCssVariablesCached(stylesheets, varMap) {
  await fs.ensureDir(path.dirname(CSS_VAR_CACHE));
  const cache = (await fs.readJson(CSS_VAR_CACHE).catch(() => ({}))) || {};
  const key   = JSON.stringify((stylesheets || []).map((s) => s?.url || '').sort());
  if (cache[key]) return new Map(Object.entries(cache[key]));
  const resolved = resolveCssVariables(varMap);
  cache[key]     = Object.fromEntries(resolved.entries());
  await fs.writeJson(CSS_VAR_CACHE, cache, { spaces: 2 }).catch(() => {});
  return resolved;
}

async function writeManifest(context, urlMap) {
  const entries  = Array.from(urlMap.entries()).map(([originalUrl, localPath]) => ({ originalUrl, localPath }));
  const manifest = {
    generatedAt: new Date().toISOString(),
    outputPath:  OUTPUT_INDEX,
    assetCount:  entries.length,
    assets:      entries,
    downloaded:  context.sharedMemory.downloadedAssets || {},
  };
  await fs.writeJson(MANIFEST_PATH, manifest, { spaces: 2 }).catch(() => {});
}

async function runInBatches(items, batchSize, worker) {
  for (let i = 0; i < items.length; i += batchSize) {
    await Promise.all(items.slice(i, i + batchSize).map(worker));
  }
}

function validateGeneratedHtml(html) {
  const reasons = [];
  if (!html?.trim()) reasons.push('empty_html');
  const t = (html || '').trim();
  if (t.length < 400)           reasons.push('too_small');
  if (!/<html[\s>]/i.test(t))   reasons.push('missing_html_tag');
  if (!/<head[\s>]/i.test(t))   reasons.push('missing_head_tag');
  if (!/<body[\s>]/i.test(t))   reasons.push('missing_body_tag');
  const text = t
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 80) reasons.push('insufficient_text');
  const markers = (t.match(/lorem ipsum|placeholder|todo|coming soon/gi) || []).length;
  if (markers > 3) reasons.push('placeholder_heavy');
  return {
    valid: reasons.length === 0,
    reasons,
    metrics: { htmlLength: t.length, textLength: text.length },
  };
}

function evaluateCloneStructure(html) {
  if (!html) return { valid: false, score: 0, checks: {} };
  const $ = cheerio.load(html);
  const checks = {
    hasHeader: $('header,[role="banner"],.header,#header,.navbar,nav').length > 0,
    hasNav:    $('nav,[role="navigation"],.nav,.navbar').length > 0,
    hasMain:   $('main,[role="main"],.main,#main').length > 0,
    hasFooter: $('footer,[role="contentinfo"],.footer,#footer').length > 0,
    hasImages: $('img').length > 0,
    hasText:   $('body').text().replace(/\s+/g, ' ').trim().length > 120,
  };
  const score = Object.values(checks).filter(Boolean).length / Object.keys(checks).length;
  return { valid: score >= 0.6, score: Number(score.toFixed(3)), checks };
}

function ratio(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Number((a / b).toFixed(3));
}

function isRatioLow(r) {
  return typeof r === 'number' && r > 0 && r < 0.97;
}

async function applyScaleRepair(indexHtmlPath, { rootFontRatio, containerRatio }) {
  let html = await fs.readFile(indexHtmlPath, 'utf8').catch(() => '');
  if (!html) return;
  const rootScale      = rootFontRatio  ? Math.min(1.08, Math.max(1, Number((1 / rootFontRatio).toFixed(3))))  : 1;
  const containerScale = containerRatio ? Math.min(1.08, Math.max(1, Number((1 / containerRatio).toFixed(3)))) : 1;
  if (rootScale <= 1.005 && containerScale <= 1.005) return;
  const style = `<style id="mvp-scale-repair">
html { font-size: calc(100% * ${rootScale}); }
main,[role="main"],.container,.content,.wrapper { max-width: calc(100% * ${containerScale}); }
</style>`;
  html = html.includes('id="mvp-scale-repair"')
    ? html.replace(/<style id="mvp-scale-repair">[\s\S]*?<\/style>/, style)
    : html.includes('</head>') ? html.replace('</head>', `${style}\n</head>`) : `${style}\n${html}`;
  await fs.writeFile(indexHtmlPath, html, 'utf8').catch(() => {});
}

// FIX: use regex for reliable extension detection
function inferAssetSubdir(url) {
  const u = String(url || '').toLowerCase().split('?')[0];
  if (u.endsWith('.css') || u.includes('.css?'))                              return 'stylesheets';
  if (u.endsWith('.js')  || u.includes('.js?'))                               return 'scripts';
  if (/\.(woff2?|ttf|otf|eot)/.test(u))                                       return 'fonts';
  if (/\.(png|jpe?g|webp|gif|svg|ico|avif)/.test(u))                          return 'images';
  return 'assets';
}

function dedupeByUrl(tasks) {
  const seen = new Set();
  return (tasks || []).filter(t => {
    if (!t?.url || seen.has(t.url)) return false;
    seen.add(t.url);
    return true;
  });
}

function toPosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

async function cloneHtmlAndAssets({ html, baseUrl, outputDir, collectedAssets }) {
  const urlMap           = new Map();
  const assetsToDownload = [];

  const $ = cheerio.load(typeof html === 'string' ? html : '', {
    decodeEntities: false,
    scriptingEnabled: true,
  });

  $('base').remove();
  $('meta[http-equiv]').each((_, el) => {
    if (String($(el).attr('http-equiv') || '').toLowerCase() === 'content-security-policy') {
      $(el).remove();
    }
  });
  $('script').each((_, el) => {
    const content = $(el).html() || '';
    const src     = String($(el).attr('src') || '').toLowerCase();
    if (
      content.includes('self.__next_f') || content.includes('$RC') || content.includes('$RB') ||
      src.includes('turbopack') || src.includes('_buildmanifest') || src.includes('_ssgmanifest')
    ) {
      $(el).remove();
    }
  });

  function registerAsset(absUrl, subdir) {
    if (!absUrl || absUrl.startsWith('data:') || absUrl.startsWith('blob:')) return null;
    const localPath = toPosixPath(urlToLocalPath(absUrl, subdir));
    urlMap.set(absUrl, localPath);
    assetsToDownload.push({ url: absUrl, local_path: localPath });
    return localPath;
  }

  $('link[rel="stylesheet"][href]').each((_, el) => {
    const abs   = resolveUrl($(el).attr('href'), baseUrl);
    const local = registerAsset(abs, 'stylesheets');
    if (local) $(el).attr('href', local);
  });

  $('link[href]').each((_, el) => {
    const rel = String($(el).attr('rel') || '').toLowerCase();
    if (!['preload', 'modulepreload', 'prefetch'].some(r => rel.includes(r))) return;
    const abs   = resolveUrl($(el).attr('href'), baseUrl);
    const local = registerAsset(abs, inferAssetSubdir(abs));
    if (local) $(el).attr('href', local);
  });

  $('script[src]').each((_, el) => {
    const abs   = resolveUrl($(el).attr('src'), baseUrl);
    const local = registerAsset(abs, 'scripts');
    if (local) $(el).attr('src', local);
  });

  $('img').each((_, el) => {
    const use   = $(el).attr('src') || $(el).attr('data-src');
    if (!use) return;
    const abs   = resolveUrl(use, baseUrl);
    const local = registerAsset(abs, 'images');
    if (local) {
      $(el).attr('src', local);
      $(el).removeAttr('data-src');
      $(el).removeAttr('data-lazy-src');
    }
  });

  $('source[srcset]').each((_, el) => {
    const srcset = $(el).attr('srcset');
    if (!srcset) return;
    const parts = srcset.split(',').map(p => p.trim()).filter(Boolean).map(p => {
      const [u, descriptor] = p.split(/\s+/, 2);
      const abs   = resolveUrl(u, baseUrl);
      const local = registerAsset(abs, 'images');
      return descriptor ? `${local || u} ${descriptor}` : (local || u);
    });
    if (parts.length) $(el).attr('srcset', parts.join(', '));
  });

  $('link[rel*="icon"][href]').each((_, el) => {
    const abs   = resolveUrl($(el).attr('href'), baseUrl);
    const local = registerAsset(abs, 'images');
    if (local) $(el).attr('href', local);
  });

  $('style').each((_, el) => {
    const css     = $(el).html() || '';
    const entries = extractCssUrls(css, baseUrl);
    if (!entries.length) return;
    const replacements = new Map();
    for (const e of entries) {
      const local = registerAsset(e.resolved, inferAssetSubdir(e.resolved));
      if (local) replacements.set(e.raw, local);
    }
    $(el).html(rewriteCssUrls(css, replacements));
  });

  $('[style]').each((_, el) => {
    const styleAttr = $(el).attr('style') || '';
    if (!styleAttr.includes('url(')) return;
    const entries = extractCssUrls(styleAttr, baseUrl);
    if (!entries.length) return;
    const replacements = new Map();
    for (const e of entries) {
      const local = registerAsset(e.resolved, inferAssetSubdir(e.resolved));
      if (local) replacements.set(e.raw, local);
    }
    $(el).attr('style', rewriteCssUrls(styleAttr, replacements));
  });

  // Also pull in anything caught by network interception
  if (collectedAssets) {
    const extra = [
      ...(collectedAssets.stylesheets || []),
      ...(collectedAssets.scripts     || []),
      ...(collectedAssets.fonts       || []),
      ...((collectedAssets.images     || []).map(i => i?.url).filter(Boolean)),
    ];
    for (const u of extra) registerAsset(u, inferAssetSubdir(u));
  }

  // Download all registered assets (deduplicated)
  const downloadResult = await download_assets_batch(dedupeByUrl(assetsToDownload));

  // Rewrite url() references inside downloaded CSS files
  const cssFiles = downloadResult.results
    .filter(r => r.success && typeof r.local_path === 'string' && r.local_path.endsWith('.css'))
    .map(r => ({
      url:     r.url,
      absPath: path.isAbsolute(r.local_path) ? r.local_path : path.join(outputDir, r.local_path),
      relPath: urlMap.get(r.url) || r.local_path,
    }));

  await runInBatches(cssFiles, 10, async (cssFile) => {
    const cssAbsPath = cssFile.absPath;
    const cssRelPath = toPosixPath(cssFile.relPath);
    const cssDir     = path.posix.dirname(cssRelPath);
    let cssText = '';
    try { cssText = await fs.readFile(cssAbsPath, 'utf8'); } catch { return; }

    const entries = extractCssUrls(cssText, cssFile.url);
    if (!entries.length) return;

    const replacements = new Map();
    for (const e of entries) {
      const local = registerAsset(e.resolved, inferAssetSubdir(e.resolved));
      if (local) {
        const relFromCss = path.posix.relative(cssDir, local);
        replacements.set(e.raw, relFromCss || local);
      }
    }

    const rewritten = rewriteCssUrls(cssText, replacements);
    if (rewritten !== cssText) {
      await fs.writeFile(cssAbsPath, rewritten, 'utf8').catch(() => {});
    }
  });

  return { html: $.html(), urlMap };
}
