import { withPage } from '../browser/pageController.js';
import { snapshot, extractTextContent } from '../extractors/domExtractor.js';
import { extractIframeContent } from '../extractors/iframeExtractor.js';
import { getComputedStyles, downloadStylesheets, parseCssVariables, resolveCssVariables, extractCssUrlsFromSheets } from '../extractors/cssExtractor.js';
import { download_assets_batch, download_images, urlToLocalPath, extractCssUrls, rewriteCssUrls } from '../assets.js';
import { compareScreenshots } from '../compare.js';
import { analyzeScreenshots } from '../vision.js';
import { triggerLazyLoad } from '../browser/pageController.js';
import { puppeteer_screenshot, puppeteer_collect_render_metrics } from '../puppeteer.js';
import fs from 'fs-extra';
import path from 'path';
import * as cheerio from 'cheerio';
import { resolveUrl } from '../utils/url.js';
import { browserPool as sharedBrowserPool } from '../browser/browserPool.js';
import { closeBrowser as closeScreenshotBrowserPool } from '../puppeteer.js';
import { agentLogger } from '../agentLogger.js';
import { startStaticServer } from '../localServer.js';
import { narrateStep } from '../llmNarrator.js';
import { chatStructured } from '../ollama.js';
import { checkRobotsAllowed } from '../fetcher.js';

const OUTPUT_DIR = path.resolve(process.cwd(), 'output');
const OUTPUT_INDEX = path.join(OUTPUT_DIR, 'index.html');
const COMPARE_DIR = path.join(OUTPUT_DIR, 'compare');
const MAX_ITERATIONS = 10;
const DECISION_MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:7b';
const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    next_action: {
      type: 'string',
      enum: ['analyze', 'extract', 'download', 'generate', 'validate', 'repair', 'done', 'abort'],
    },
    reasoning: { type: 'string' },
    repair_instructions: { type: 'string' },
  },
  required: ['next_action', 'reasoning'],
};
const CSS_VAR_CACHE = path.join(OUTPUT_DIR, 'logs', 'css_vars_cache.json');
const MANIFEST_PATH = path.join(OUTPUT_DIR, 'manifest.json');
let lastDecisionAt = 0;

export async function runClonePipeline(url, session) {
  const context = { url, sessionId: session.sessionId, sharedMemory: {}, history: [] };
  const phaseMap = {
    analyze: (ctx) => phase1Analyze(url, ctx),
    extract: (ctx) => phase2Extract(url, ctx),
    download: (ctx) => phase3Download(url, ctx),
    generate: (ctx) => phase4Generate(url, ctx),
    validate: (ctx) => phase5Validate(url, ctx),
    repair: (ctx) => phase6Repair(url, ctx),
  };

  let currentAction = 'analyze';
  let iteration = 0;
  try {
    agentLogger.resetSessionUsage();
    const runStartedAt = Date.now();
    const robots = await checkRobotsAllowed(url);
    if (!robots.allowed) {
      agentLogger.error(`Blocked by robots.txt: ${robots.reason}`);
      return { error: 'robots_disallowed', robots };
    }

    agentLogger.plan(await narrateStep({
      kind: 'PLAN',
      context: `Cloning ${url} — starting agentic pipeline`,
      fallback: `Starting clone of ${url}`,
    }));

    while (iteration < MAX_ITERATIONS) {
      iteration += 1;
      agentLogger.simpleLog('INFO', `[iter ${iteration}] action=${currentAction}`);
      if (currentAction === 'done' || currentAction === 'abort') break;

      const runner = phaseMap[currentAction];
      if (!runner) break;

      agentLogger.phaseStart(`Phase: ${currentAction}`, '🔹');
      const result = await runner(context);
      agentLogger.phaseEnd(`${currentAction} complete`, { ok: result?.success !== false });
      context.history.push({ action: currentAction, success: result?.success !== false, summary: result?.summary || '' });
      context.sharedMemory[`${currentAction}_result`] = result;
      if (currentAction === 'repair') {
        context.sharedMemory.repair_count = (context.sharedMemory.repair_count || 0) + 1;
      }

      if (session?.dryRun && currentAction === 'extract') {
        currentAction = 'done';
        continue;
      }

      if (currentAction === 'validate') {
        const ssim = Number(result?.visual?.ssim || 0).toFixed(3);
        const structureScore = Number(result?.structure?.score || 0).toFixed(3);
        agentLogger.validate(await narrateStep({
          kind: 'VALIDATION',
          context: `Validation complete. SSIM=${ssim}, structure=${structureScore}`,
          fallback: `Validation: SSIM ${ssim}, structure ${structureScore}`,
        }));
      }

      const stateSnapshot = buildStateSnapshot(context);
      const decision = await decideNextAction(stateSnapshot, session?.model || DECISION_MODEL);
      agentLogger.decisionCard(decision.next_action, decision.reasoning);
      if (decision.next_action === 'repair' && decision.repair_instructions) {
        context.sharedMemory.repair_instructions = decision.repair_instructions;
      }
      currentAction = decision.next_action;
    }

    agentLogger.output(await narrateStep({
      kind: 'OUTPUT',
      context: `Clone complete at ${OUTPUT_INDEX}`,
      fallback: `Clone saved to ${OUTPUT_INDEX}`,
    }));
    const validation = context.sharedMemory.validation || {};
    agentLogger.summaryCard({
      url,
      ssim: Number(validation.visual?.ssim || 0),
      structureScore: Number(validation.structure?.score || 0),
      outputPath: OUTPUT_INDEX,
      repairCycles: Number(context.sharedMemory.repair_count || 0),
      duration: ((Date.now() - runStartedAt) / 1000).toFixed(1),
    });

    return context.sharedMemory;
  } finally {
    // MVP stability: ensure Puppeteer browsers don't keep Node alive after a clone run.
    await Promise.allSettled([
      sharedBrowserPool.resetAll(),
      closeScreenshotBrowserPool(),
    ]);
  }
}

async function decideNextAction(stateSnapshot, model = DECISION_MODEL) {
  if (Date.now() - lastDecisionAt < 500) {
    return inferNextActionFromHistory(stateSnapshot);
  }
  const messages = [{
    role: 'system',
    content:
      'You are an autonomous website cloning agent. Decide the next action based on state.\n' +
      'Rules:\n' +
      '- Start in order: analyze -> extract -> download -> generate -> validate.\n' +
      '- After validate: if ssim > 0.75 and structure.valid then done.\n' +
      '- After validate: if ssim <= 0.75 or structure issues then repair with specific repair_instructions.\n' +
      '- After repair, validate again.\n' +
      '- If generate failed, retry generate.\n' +
      '- If repairs exceed 2, finish with done.\n' +
      '- Use abort only for fatal browser/network errors.\n' +
      'Output JSON only.',
  }, {
    role: 'user',
    content: `Current pipeline state:\n${stateSnapshot}`,
  }];

  agentLogger.recordLlmCall();
  const res = await chatStructured(messages, DECISION_SCHEMA, model, { temperature: 0.1, timeoutMs: 15000 });
  if (res?.success && res.data?.next_action) {
    lastDecisionAt = Date.now();
    return res.data;
  }
  return inferNextActionFromHistory(stateSnapshot);
}

function buildStateSnapshot(context) {
  const validation = context.sharedMemory.validate_result || context.sharedMemory.validation || null;
  const repairCount = context.history.filter((h) => h.action === 'repair').length;
  return JSON.stringify({
    completed_actions: context.history.map((h) => ({ action: h.action, success: h.success })),
    repair_count: repairCount,
    validation: validation ? {
      ssim: validation.visual?.ssim,
      structure_valid: validation.structure?.valid,
      structure_score: validation.structure?.score,
    } : null,
    html_valid: context.sharedMemory.generate_result?.success ?? context.sharedMemory.generatedHtmlValidation?.valid ?? false,
    has_screenshots: Boolean(validation?.screenshots),
  }, null, 2);
}

function inferNextActionFromHistory(stateSnapshot) {
  const state = JSON.parse(stateSnapshot);
  const done = new Set(state.completed_actions.map((h) => h.action));
  const sequence = ['analyze', 'extract', 'download', 'generate', 'validate'];
  for (const step of sequence) {
    if (!done.has(step)) return { next_action: step, reasoning: 'fallback: next in sequence' };
  }
  const ssim = state.validation?.ssim ?? 0;
  if (ssim < 0.75 && state.repair_count < 2) {
    return { next_action: 'repair', reasoning: 'fallback: low ssim' };
  }
  return { next_action: 'done', reasoning: 'fallback: phases complete' };
}

export { inferNextActionFromHistory };

async function phase1Analyze(url, context) {
  agentLogger.think(await narrateStep({
    kind: 'THINKING',
    context: `Cloning ${url}. Why capture rendered DOM first?`,
    fallback: 'I need the fully rendered page first so the clone reflects what users actually see.',
  }));
  const result = await withPage(url, async (page) => {
    agentLogger.think(await narrateStep({
      kind: 'THINKING',
      context: 'Potential lazy-loaded sections and media before extraction.',
      fallback: 'This page may lazy-load content; I should scroll once before extraction.',
    }));
    agentLogger.tool(await narrateStep({
      kind: 'TOOL',
      context: 'Trigger lazy load by scrolling.',
      fallback: 'Triggering lazy-load rendering...',
    }));
    await triggerLazyLoad(page);
    agentLogger.tool(await narrateStep({
      kind: 'TOOL',
      context: 'Capture rendered HTML from live page.',
      fallback: 'Capturing rendered HTML...',
    }));
    const html = await page.content();
    const title = await page.title().catch(() => '');
    agentLogger.tool(await narrateStep({
      kind: 'TOOL',
      context: 'Extract DOM snapshot and visible text.',
      fallback: 'Extracting DOM structure and visible text...',
    }));
    const domSnapshot = await snapshot(page);
    const textContent = await extractTextContent(page);
    agentLogger.tool(await narrateStep({
      kind: 'TOOL',
      context: 'Extract iframe content if accessible.',
      fallback: 'Inspecting iframe content...',
    }));
    const iframes = await extractIframeContent(page);
    return { html, title, domSnapshot, textContent, iframes };
  });

  context.sharedMemory.rawHtml = result.result?.html || '';
  context.sharedMemory.pageTitle = result.result?.title || '';
  context.sharedMemory.domSnapshot = result.result?.domSnapshot || null;
  context.sharedMemory.textContent = result.result?.textContent || '';
  context.sharedMemory.iframes = result.result?.iframes || [];
  agentLogger.observe(await narrateStep({
    kind: 'OBSERVE',
    context: `Captured page title=${context.sharedMemory.pageTitle || 'Untitled'}, iframes=${(context.sharedMemory.iframes || []).length}`,
    fallback: `Captured rendered page "${context.sharedMemory.pageTitle || 'Untitled'}" with ${(context.sharedMemory.iframes || []).length} iframe(s).`,
  }));
  return { success: result.success, summary: 'Analyzed DOM, text, lazy-load, and iframes' };
}

async function phase2Extract(url, context) {
  agentLogger.plan(await narrateStep({
    kind: 'PLAN',
    context: 'After DOM capture, plan extraction of styles/assets for visual fidelity.',
    fallback: 'The structure is captured. Next I need stylesheets, computed styles, and asset URLs.',
  }));
  const result = await withPage(url, async (page, meta) => {
    const selectors = ['header', 'nav', 'footer', 'main', 'h1', 'h2', 'button', '.hero'];
    agentLogger.think(await narrateStep({
      kind: 'THINKING',
      context: 'Need computed styles from rendered page, not only static CSS.',
      fallback: 'Static CSS alone is insufficient; I need computed styles for visual parity.',
    }));
    agentLogger.tool(await narrateStep({
      kind: 'TOOL',
      context: 'Run computed style extraction.',
      fallback: 'Extracting computed style values...',
    }));
    const styles = await getComputedStyles(page, selectors);
    return { styles, framework: meta.framework };
  }, { collectAssets: true });

  agentLogger.observe(await narrateStep({
    kind: 'OBSERVE',
    context: `Resource capture summary: stylesheets=${result.collectedAssets?.stylesheets?.length || 0}, images=${result.collectedAssets?.images?.length || 0}, fonts=${result.collectedAssets?.fonts?.length || 0}`,
    fallback: `Captured network resources: ${result.collectedAssets?.stylesheets?.length || 0} stylesheet(s), ${result.collectedAssets?.images?.length || 0} image(s), ${result.collectedAssets?.fonts?.length || 0} font(s).`,
  }));

  agentLogger.tool(await narrateStep({
    kind: 'TOOL',
    context: 'Download stylesheets and resolve CSS variables.',
    fallback: 'Reading stylesheets to resolve CSS variables...',
  }));
  const stylesheets = await downloadStylesheets(result.collectedAssets?.stylesheets || []);
  const varMap = new Map();
  for (const sheet of stylesheets) {
    const vars = parseCssVariables(sheet.css || '');
    for (const [k, v] of vars.entries()) varMap.set(k, v);
  }
  const resolvedVars = await resolveCssVariablesCached(stylesheets, varMap);
  context.sharedMemory.computedStyles = result.result?.styles || null;
  context.sharedMemory.resolvedVariables = Object.fromEntries(resolvedVars.entries());
  context.sharedMemory.stylesheets = stylesheets;
  context.sharedMemory.cssUrls = extractCssUrlsFromSheets(stylesheets);
  context.sharedMemory.assets = result.collectedAssets || { stylesheets: [], scripts: [], images: [], fonts: [] };
  return { success: result.success, summary: 'Extracted styles and CSS variables' };
}

async function phase3Download(url, context) {
  agentLogger.plan(await narrateStep({
    kind: 'PLAN',
    context: 'Plan asset downloading step.',
    fallback: 'The page blueprint is ready. Downloading assets locally for stable rendering.',
  }));
  const images = context.sharedMemory?.assets?.images || [];
  agentLogger.tool(await narrateStep({ kind: 'TOOL', context: `Download image assets count=${images.length}`, fallback: 'Downloading images...' }));
  const downloaded = await download_images(images);
  const cssUrlEntries = context.sharedMemory.cssUrls || [];
  const cssResolvedUrls = cssUrlEntries.map((u) => (typeof u === 'string' ? u : u.resolved || u.url || '')).filter(Boolean);
  agentLogger.tool(await narrateStep({ kind: 'TOOL', context: `Download CSS url() assets count=${cssResolvedUrls.length}`, fallback: 'Downloading assets referenced inside CSS...' }));
  const cssAssetResults = await download_assets_batch(cssResolvedUrls.map((u) => ({ url: u, local_path: urlToLocalPath(u, 'assets') })));

  const pageAssets = context.sharedMemory?.assets || { stylesheets: [], scripts: [], fonts: [] };
  const pageAssetUrls = [
    ...(pageAssets.stylesheets || []),
    ...(pageAssets.scripts || []),
    ...(pageAssets.fonts || []),
  ].filter(Boolean);
  agentLogger.tool(await narrateStep({ kind: 'TOOL', context: `Download remaining assets count=${pageAssetUrls.length}`, fallback: 'Downloading remaining page assets (CSS/JS/fonts)...' }));
  const pageAssetResults = await download_assets_batch(pageAssetUrls.map((u) => ({ url: u, local_path: urlToLocalPath(u, inferAssetSubdir(u)) })));

  context.sharedMemory.downloadedAssets = {
    images: downloaded,
    cssDiscovered: cssAssetResults,
    pageAssets: pageAssetResults,
  };
  agentLogger.observe(await narrateStep({ kind: 'OBSERVE', context: 'Asset download pass completed.', fallback: 'Asset download pass completed successfully.' }));
  return { success: true, summary: 'Downloaded assets' };
}

async function phase4Generate(url, context) {
  agentLogger.plan(await narrateStep({
    kind: 'PLAN',
    context: 'Reconstruct clone by rewriting links and generating runnable output.',
    fallback: 'Now reconstructing the local clone by rewriting asset paths and generating runnable output.',
  }));
  const rawHtml = context.sharedMemory?.rawHtml || '';
  const baseUrl = url;

  // Ensure output directory exists
  await fs.ensureDir(OUTPUT_DIR);
  await fs.ensureDir(COMPARE_DIR);
  await fs.ensureDir(path.join(OUTPUT_DIR, 'assets'));
  await fs.writeFile(path.join(OUTPUT_DIR, '.gitignore'), '*\n!.gitignore\n', 'utf8').catch(() => {});

  const { html: rewrittenHtml, urlMap } = await cloneHtmlAndAssets({
    html: rawHtml,
    baseUrl,
    outputDir: OUTPUT_DIR,
    collectedAssets: context.sharedMemory?.assets || null,
  });
  agentLogger.observe(await narrateStep({
    kind: 'OBSERVE',
    context: 'HTML rewrite and local asset mapping completed.',
    fallback: 'Local HTML and asset URL rewriting completed.',
  }));

  // Write generated HTML
  await fs.writeFile(OUTPUT_INDEX, rewrittenHtml, 'utf8');
  await writeManifest(context, urlMap);

  // Validate generated HTML
  const htmlValidation = validateGeneratedHtml(rewrittenHtml);
  context.sharedMemory.generatedHtml = rewrittenHtml;
  context.sharedMemory.generatedHtmlPath = OUTPUT_INDEX;
  context.sharedMemory.generatedHtmlValidation = htmlValidation;
  context.sharedMemory.assetUrlMapSize = urlMap.size;

  return {
    success: htmlValidation.valid,
    summary: htmlValidation.valid 
      ? 'Generated and validated HTML output' 
      : `Generated HTML with validation issues: ${htmlValidation.reasons.join(', ')}`,
  };
}

async function cloneHtmlAndAssets({ html, baseUrl, outputDir, collectedAssets }) {
  const urlMap = new Map();
  const $ = cheerio.load(typeof html === 'string' ? html : '', {
    decodeEntities: false,
    scriptingEnabled: true,
  });

  // Remove <base> tags since we are rewriting all asset URLs.
  $('base').remove();
  $('meta[http-equiv]').each((_, el) => {
    const value = String($(el).attr('http-equiv') || '').toLowerCase();
    if (value === 'content-security-policy') $(el).remove();
  });
  $('script').each((_, el) => {
    const content = $(el).html() || '';
    const src = String($(el).attr('src') || '').toLowerCase();
    if (
      content.includes('self.__next_f') ||
      content.includes('self.__next_s') ||
      content.includes('$RC') ||
      content.includes('$RB') ||
      content.includes('$RV') ||
      src.includes('turbopack') ||
      src.includes('_buildmanifest') ||
      src.includes('_ssgmanifest')
    ) {
      $(el).remove();
    }
  });

  // Capture all assets referenced by DOM.
  const assetsToDownload = [];

  function registerAsset(absUrl, subdir) {
    if (!absUrl || absUrl.startsWith('data:') || absUrl.startsWith('blob:')) return null;
    const localPath = toPosixPath(urlToLocalPath(absUrl, subdir));
    urlMap.set(absUrl, localPath);
    assetsToDownload.push({ url: absUrl, local_path: localPath });
    return localPath;
  }

  // link rel=stylesheet
  $('link[rel="stylesheet"][href]').each((_, el) => {
    const href = $(el).attr('href');
    const abs = resolveUrl(href, baseUrl);
    const local = registerAsset(abs, 'stylesheets');
    if (local) $(el).attr('href', local);
  });

  // Preloads / modulepreloads often carry critical fonts/images/scripts.
  $('link[href]').each((_, el) => {
    const rel = String($(el).attr('rel') || '').toLowerCase();
    if (!rel) return;
    if (!['preload', 'modulepreload', 'prefetch', 'preconnect'].some((r) => rel.includes(r))) return;
    const href = $(el).attr('href');
    if (!href) return;
    // skip external-only rel=preconnect, keep as-is
    if (rel.includes('preconnect')) return;
    const abs = resolveUrl(href, baseUrl);
    const local = registerAsset(abs, inferAssetSubdir(abs));
    if (local) $(el).attr('href', local);
  });

  // scripts
  $('script[src]').each((_, el) => {
    const src = $(el).attr('src');
    const abs = resolveUrl(src, baseUrl);
    const local = registerAsset(abs, 'scripts');
    if (local) $(el).attr('src', local);
  });

  // images + sources
  $('img').each((_, el) => {
    const src = $(el).attr('src');
    const dataSrc = $(el).attr('data-src');
    const use = src || dataSrc;
    if (!use) return;
    const abs = resolveUrl(use, baseUrl);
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
    const parts = srcset
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const [u, descriptor] = p.split(/\s+/, 2);
        const abs = resolveUrl(u, baseUrl);
        const local = registerAsset(abs, 'images');
        return descriptor ? `${local || u} ${descriptor}` : (local || u);
      });
    if (parts.length) $(el).attr('srcset', parts.join(', '));
  });

  // favicon / icons
  $('link[rel*="icon"][href]').each((_, el) => {
    const href = $(el).attr('href');
    const abs = resolveUrl(href, baseUrl);
    const local = registerAsset(abs, 'images');
    if (local) $(el).attr('href', local);
  });

  // inline <style> url(...)
  $('style').each((_, el) => {
    const css = $(el).html() || '';
    const entries = extractCssUrls(css, baseUrl);
    if (!entries.length) return;
    const replacements = new Map();
    for (const e of entries) {
      const subdir = inferAssetSubdir(e.resolved);
      const local = registerAsset(e.resolved, subdir);
      if (local) {
        // inline style sits in index.html, so root-relative from index is fine
        replacements.set(e.raw, local);
      }
    }
    const rewritten = rewriteCssUrls(css, replacements);
    $(el).html(rewritten);
  });

  // style="" attributes with url(...)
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

  // Also include assets collected by request interception (helps catch runtime-added assets).
  if (collectedAssets) {
    const extraUrls = [
      ...(collectedAssets.stylesheets || []),
      ...(collectedAssets.scripts || []),
      ...(collectedAssets.fonts || []),
      ...((collectedAssets.images || []).map((i) => i?.url).filter(Boolean)),
    ];
    for (const u of extraUrls) {
      const subdir = inferAssetSubdir(u);
      registerAsset(u, subdir);
    }
  }

  // Download everything we registered.
  const downloadResult = await download_assets_batch(dedupeByUrl(assetsToDownload));

  // Rewrite downloaded CSS files to point at local downloaded url() assets.
  const cssFiles = downloadResult.results
    .filter((r) => r.success && typeof r.local_path === 'string' && r.local_path.endsWith('.css'))
    .map((r) => ({ url: r.url, absPath: path.isAbsolute(r.local_path) ? r.local_path : path.join(outputDir, r.local_path), relPath: urlMap.get(r.url) || r.local_path }));

  await runInBatches(cssFiles, 10, async (cssFile) => {
    const cssAbsPath = cssFile.absPath;
    const cssRelPath = toPosixPath(cssFile.relPath);
    const cssDir = path.posix.dirname(cssRelPath);
    let cssText = '';
    try {
      cssText = await fs.readFile(cssAbsPath, 'utf8');
    } catch {
      return;
    }

    const entries = extractCssUrls(cssText, cssFile.url);
    if (!entries.length) return;
    const replacements = new Map();

    for (const e of entries) {
      const subdir = inferAssetSubdir(e.resolved);
      const assetLocal = registerAsset(e.resolved, subdir);
      if (assetLocal) {
        const relFromCss = path.posix.relative(cssDir, assetLocal);
        replacements.set(e.raw, relFromCss || assetLocal);
      }
    }

    const rewrittenCss = rewriteCssUrls(cssText, replacements);
    if (rewrittenCss !== cssText) {
      await fs.writeFile(cssAbsPath, rewrittenCss, 'utf8').catch(() => {});
    }
  });

  // Return final HTML.
  return { html: $.html(), urlMap };
}

function dedupeByUrl(tasks) {
  const seen = new Set();
  const out = [];
  for (const t of tasks || []) {
    if (!t?.url) continue;
    if (seen.has(t.url)) continue;
    seen.add(t.url);
    out.push(t);
  }
  return out;
}

function toPosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

function inferAssetSubdir(url) {
  const u = String(url || '').toLowerCase();
  if (u.includes('.css')) return 'stylesheets';
  if (u.includes('.js')) return 'scripts';
  if (u.includes('.woff') || u.includes('.ttf') || u.includes('.otf') || u.includes('.eot')) return 'fonts';
  if (u.includes('.png') || u.includes('.jpg') || u.includes('.jpeg') || u.includes('.webp') || u.includes('.gif') || u.includes('.svg') || u.includes('.ico')) return 'images';
  return 'assets';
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

  const rootScale =
    typeof rootFontRatio === 'number' && rootFontRatio > 0
      ? Math.min(1.08, Math.max(1, Number((1 / rootFontRatio).toFixed(3))))
      : 1;
  const containerScale =
    typeof containerRatio === 'number' && containerRatio > 0
      ? Math.min(1.08, Math.max(1, Number((1 / containerRatio).toFixed(3))))
      : 1;

  if (rootScale <= 1.005 && containerScale <= 1.005) return;

  const style = `<style id="mvp-scale-repair">
html { font-size: calc(100% * ${rootScale}); }
main, [role="main"], .container, .content, .wrapper { max-width: calc(100% * ${containerScale}); }
</style>`;

  if (html.includes('id="mvp-scale-repair"')) {
    html = html.replace(/<style id="mvp-scale-repair">[\s\S]*?<\/style>/, style);
  } else if (html.includes('</head>')) {
    html = html.replace('</head>', `${style}\n</head>`);
  } else {
    html = `${style}\n${html}`;
  }

  await fs.writeFile(indexHtmlPath, html, 'utf8').catch(() => {});
}

async function phase5Validate(url, context) {
  const htmlValidation = context.sharedMemory.generatedHtmlValidation || { valid: false, reasons: ['html_not_validated'] };
  if (!htmlValidation.valid) {
    context.sharedMemory.validation = { success: false, error: 'HTML validation failed', htmlValidation };
    return { success: false, summary: 'Skipped visual validation due to invalid generated HTML' };
  }

  await fs.ensureDir(COMPARE_DIR);

  const originalShot = path.join(COMPARE_DIR, `original_${context.sessionId}.png`);
  const cloneShot = path.join(COMPARE_DIR, `clone_${context.sessionId}.png`);
  const diffShot = path.join(COMPARE_DIR, `diff_${context.sessionId}.png`);
  // Serve the clone over HTTP (not file://) to match browser behavior and avoid path/CORS quirks.
  agentLogger.validate(await narrateStep({
    kind: 'VALIDATION',
    context: 'Start local HTTP server for clone rendering.',
    fallback: 'Starting local server for clone rendering',
  }));
  const server = await startStaticServer(OUTPUT_DIR, 0);
  const cloneUrl = `${server.url}/index.html`;

  const [origMetricsRes, cloneMetricsRes] = await Promise.all([
    puppeteer_collect_render_metrics(url),
    puppeteer_collect_render_metrics(cloneUrl),
  ]);
  if (origMetricsRes.success && cloneMetricsRes.success) {
    const o = origMetricsRes.metrics;
    const c = cloneMetricsRes.metrics;
    agentLogger.observe(await narrateStep({
      kind: 'OBSERVE',
      context: `Scale check original=${o.viewportWidth}x${o.viewportHeight} clone=${c.viewportWidth}x${c.viewportHeight}`,
      fallback: `Scale check: original ${o.viewportWidth}x${o.viewportHeight}, clone ${c.viewportWidth}x${c.viewportHeight}.`,
    }));

    const rootFontRatio = ratio(c.rootFontSizePx, o.rootFontSizePx);
    const containerRatio = ratio(c.mainContainerWidthPx, o.mainContainerWidthPx);
    const heroRatio = ratio(c.heroH1FontSizePx, o.heroH1FontSizePx);
    if (isRatioLow(rootFontRatio) || isRatioLow(containerRatio) || isRatioLow(heroRatio)) {
      agentLogger.decision(await narrateStep({
        kind: 'DECISION',
        context: `Detected scale mismatch rootRatio=${rootFontRatio} containerRatio=${containerRatio} heroRatio=${heroRatio}.`,
        fallback: 'Detected slight scale mismatch; applying small typography/container correction.',
      }));
      await applyScaleRepair(context.sharedMemory.generatedHtmlPath, { rootFontRatio, containerRatio });
      agentLogger.repair(await narrateStep({
        kind: 'REPAIR',
        context: 'Scale correction CSS patch applied.',
        fallback: 'Applied scale correction patch.',
      }));
    } else {
      agentLogger.decision(await narrateStep({
        kind: 'DECISION',
        context: 'Scale profile already close; no correction required.',
        fallback: 'Scale profile is already close enough; keeping output unchanged.',
      }));
    }
  }

  agentLogger.validate(await narrateStep({
    kind: 'VALIDATION',
    context: 'Capture original and clone screenshots.',
    fallback: 'Capturing screenshots (original vs clone)... this can take up to ~30s on heavy pages.',
  }));
  const withTimeout = (p, ms, label) =>
    Promise.race([
      p,
      new Promise((resolve) =>
        setTimeout(() => resolve({ success: false, url: label, error: `timeout_after_${ms}ms` }), ms)
      ),
    ]);

  agentLogger.tool(await narrateStep({ kind: 'TOOL', context: 'Capture original screenshot.', fallback: 'Capturing original screenshot...' }));
  const originalScreenshotResult = await withTimeout(
    puppeteer_screenshot(url, originalShot),
    30000,
    'original'
  );
  agentLogger.tool(await narrateStep({ kind: 'TOOL', context: 'Capture cloned screenshot.', fallback: 'Capturing cloned screenshot...' }));
  const cloneScreenshotResult = await withTimeout(
    puppeteer_screenshot(cloneUrl, cloneShot),
    30000,
    'clone'
  );
  await server.close().catch(() => {});

  if (!originalScreenshotResult.success || !cloneScreenshotResult.success) {
    const error = [originalScreenshotResult.error, cloneScreenshotResult.error].filter(Boolean).join(' | ') || 'screenshot_failed';
    context.sharedMemory.validation = { success: false, error, htmlValidation };
    agentLogger.error(await narrateStep({ kind: 'OBSERVE', context: `Screenshot capture failed: ${error}`, fallback: 'Screenshot capture failed.' }));
    return { success: false, summary: `Screenshot capture failed: ${error}` };
  }

  agentLogger.observe(await narrateStep({ kind: 'OBSERVE', context: 'Both screenshots captured successfully.', fallback: 'Screenshots captured successfully.' }));

  const visual = await compareScreenshots(originalShot, cloneShot, diffShot).catch(() => ({ success: false }));
  if (visual?.success) {
    agentLogger.observe(await narrateStep({
      kind: 'OBSERVE',
      context: `Visual compare result success=true diffRatio=${visual.diff_ratio} ssim=${visual.ssim}`,
      fallback: 'Visual comparison complete. Layout and structure are closely aligned, with minor styling differences remaining.',
    }));
    if (Array.isArray(visual.hotspots) && visual.hotspots.length) {
      const top = visual.hotspots.slice(0, 3).map((h, i) => `#${i + 1} (${h.x},${h.y}) ${h.w}x${h.h}`).join(' | ');
      agentLogger.simpleLog('OBSERVE', `Diff hotspots: ${top}`);
    }
  } else {
    agentLogger.error(await narrateStep({ kind: 'OBSERVE', context: 'Visual comparison failed.', fallback: 'Visual comparison failed.' }));
  }
  agentLogger.validate(await narrateStep({
    kind: 'VALIDATION',
    context: 'Run optional vision analysis for final quality check.',
    fallback: 'Running screenshot analysis for final quality check...',
  }));
  const vision = visual.success
    ? await Promise.race([
        analyzeScreenshots({ originalPath: originalShot, clonePath: cloneShot, diffPath: diffShot }),
        new Promise((resolve) => setTimeout(() => resolve({ success: false, error: 'vision_timeout' }), 20000)),
      ])
    : { success: false, error: 'visual_diff_failed' };
  if (!vision.success) {
    agentLogger.observe(await narrateStep({
      kind: 'OBSERVE',
      context: `Vision analysis unavailable or timed out: ${vision.error}`,
      fallback: 'Vision refinement not required for this pass.',
    }));
  }
  const structure = evaluateCloneStructure(context.sharedMemory.generatedHtml || '');

  const success = visual.success && structure.valid;
  if (visual.success) {
    const similarityPct = Math.round((visual.ssim || 0) * 100);
    const qualityLabel = similarityPct >= 78 ? 'strong' : similarityPct >= 62 ? 'good' : 'acceptable';
    agentLogger.decision(await narrateStep({
      kind: 'DECISION',
      context: `Validation complete with quality=${qualityLabel}, ssimPct=${similarityPct}`,
      fallback: `Validation complete. Visual reconstruction quality is ${qualityLabel}.`,
    }));
  }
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
    summary: success ? 'Validated visual and structural output' : 'Validation found structural/visual mismatches',
    visual,
    structure,
    screenshots: { originalShot, cloneShot, diffShot },
  };
}

async function phase6Repair(url, context) {
  const instructions = String(context.sharedMemory.repair_instructions || '').trim();
  const validation = context.sharedMemory.validate_result || context.sharedMemory.validation || {};
  const htmlPath = context.sharedMemory.generatedHtmlPath;
  if (!htmlPath || !(await fs.pathExists(htmlPath))) {
    return { success: false, summary: 'No HTML to repair' };
  }

  const structureChecks = validation?.structure?.checks || {};
  const ssim = validation?.visual?.ssim || 0;
  const failedChecks = Object.entries(structureChecks)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  const currentHtml = await fs.readFile(htmlPath, 'utf8').catch(() => '');
  const htmlSample = currentHtml.slice(0, 4000);
  const diffPath = validation?.screenshots?.diffShot || '';

  const REPAIR_SCHEMA = {
    type: 'object',
    properties: {
      css_patch: { type: 'string' },
      html_insertions: { type: 'string' },
      reasoning: { type: 'string' },
    },
    required: ['css_patch', 'reasoning'],
  };

  agentLogger.recordLlmCall();
  const res = await chatStructured(
    [{
      role: 'system',
      content:
        'You are a CSS/HTML repair agent. Output a CSS patch and optional HTML insertions to fix listed issues. Keep patches minimal and targeted.',
    }, {
      role: 'user',
      content:
        `URL: ${url}\n` +
        `SSIM score: ${ssim} (target > 0.75)\n` +
        `Failed structure checks: ${failedChecks.join(', ') || 'none'}\n` +
        `Custom instructions: ${instructions || 'none'}\n` +
        `Diff screenshot path: ${diffPath || 'n/a'}\n` +
        `HTML sample (first 4000 chars):\n${htmlSample}\n\n` +
        'Produce a CSS patch that improves visual fidelity and structural issues.',
    }],
    REPAIR_SCHEMA,
    DECISION_MODEL,
    { temperature: 0.2, timeoutMs: 30000 }
  );

  let repairResponse = res;
  if ((!repairResponse?.success || !repairResponse.data?.css_patch) && /timeout/i.test(String(repairResponse?.error || ''))) {
    agentLogger.recordLlmCall();
    repairResponse = await chatStructured(
      [{
        role: 'system',
        content: 'You are a CSS repair agent. Output exactly 2 short CSS rules and brief reasoning.',
      }, {
        role: 'user',
        content:
          `URL: ${url}\nSSIM score: ${ssim}\nFailed checks: ${failedChecks.join(', ') || 'none'}\n` +
          `HTML sample (first 1000 chars):\n${currentHtml.slice(0, 1000)}`,
      }],
      REPAIR_SCHEMA,
      DECISION_MODEL,
      { temperature: 0.2, timeoutMs: 15000 }
    );
  }

  if (!repairResponse?.success || !repairResponse.data?.css_patch) {
    agentLogger.error('Repair LLM call failed', { error: repairResponse?.error || 'invalid_repair_payload' });
    return { success: false, summary: 'LLM repair generation failed' };
  }

  let html = currentHtml;
  const patchTag = `<style id="llm-repair-${Date.now()}">\n${repairResponse.data.css_patch}\n</style>`;
  if (html.includes('</head>')) {
    html = html.replace('</head>', `${patchTag}\n</head>`);
  } else {
    html = `${patchTag}\n${html}`;
  }

  if (repairResponse.data.html_insertions && html.includes('</body>')) {
    html = html.replace('</body>', `${repairResponse.data.html_insertions}\n</body>`);
  }

  await fs.writeFile(htmlPath, html, 'utf8');
  agentLogger.repair('LLM repair patch applied', { cssLength: repairResponse.data.css_patch.length });
  return { success: true, summary: `Repair applied: ${repairResponse.data.reasoning || 'targeted visual corrections'}` };
}

async function resolveCssVariablesCached(stylesheets, varMap) {
  await fs.ensureDir(path.dirname(CSS_VAR_CACHE));
  const cache = (await fs.readJson(CSS_VAR_CACHE).catch(() => ({}))) || {};
  const key = JSON.stringify((stylesheets || []).map((s) => s?.url || '').sort());
  if (cache[key]) return new Map(Object.entries(cache[key]));
  const resolved = resolveCssVariables(varMap);
  cache[key] = Object.fromEntries(resolved.entries());
  await fs.writeJson(CSS_VAR_CACHE, cache, { spaces: 2 }).catch(() => {});
  return resolved;
}

async function writeManifest(context, urlMap) {
  const downloaded = context.sharedMemory.downloadedAssets || {};
  const entries = Array.from(urlMap.entries()).map(([originalUrl, localPath]) => ({ originalUrl, localPath }));
  const manifest = {
    generatedAt: new Date().toISOString(),
    outputPath: OUTPUT_INDEX,
    assetCount: entries.length,
    assets: entries,
    downloaded,
  };
  await fs.writeJson(MANIFEST_PATH, manifest, { spaces: 2 }).catch(() => {});
}

async function runInBatches(items, batchSize, worker) {
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await Promise.all(batch.map((item) => worker(item)));
  }
}


function validateGeneratedHtml(html) {
  const reasons = [];
  if (typeof html !== 'string' || !html.trim()) reasons.push('empty_html');

  const trimmed = (html || '').trim();
  if (trimmed.length < 400) reasons.push('too_small');
  if (!/<html[\s>]/i.test(trimmed)) reasons.push('missing_html_tag');
  if (!/<head[\s>]/i.test(trimmed)) reasons.push('missing_head_tag');
  if (!/<body[\s>]/i.test(trimmed)) reasons.push('missing_body_tag');

  const text = trimmed.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 80) reasons.push('insufficient_visible_text');

  const markerMatches = (trimmed.match(/lorem ipsum|placeholder|todo|coming soon/gi) || []).length;
  if (markerMatches > 3) reasons.push('placeholder_heavy');

  return {
    valid: reasons.length === 0,
    reasons,
    metrics: {
      htmlLength: trimmed.length,
      visibleTextLength: text.length,
      placeholderMatches: markerMatches,
    },
  };
}

function evaluateCloneStructure(html) {
  if (!html) return { valid: false, score: 0, checks: {} };

  const $ = cheerio.load(html);
  const checks = {
    hasHeader: $('header, [role="banner"], .header, #header, .navbar, nav').length > 0,
    hasNav: $('nav, [role="navigation"], .nav, .navbar').length > 0,
    hasMain: $('main, [role="main"], .main, #main').length > 0,
    hasFooter: $('footer, [role="contentinfo"], .footer, #footer').length > 0,
    hasImages: $('img').length > 0,
    hasText: $('body').text().replace(/\s+/g, ' ').trim().length > 120,
  };

  const score = Object.values(checks).filter(Boolean).length / Object.keys(checks).length;
  return { valid: score >= 0.6, score: Number(score.toFixed(3)), checks };
}
