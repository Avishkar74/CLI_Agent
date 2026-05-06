import { browserPool } from './browserPool.js';
import { attachNetworkRecorder } from './networkRecorder.js';
import { detectFramework, waitForStability } from './hydrationDetector.js';
import { agentLogger } from '../agentLogger.js';
import { narrateStep } from '../llmNarrator.js';

const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
const NAV_TIMEOUT = 60000;

export async function withPage(url, fn, { collectAssets = false } = {}) {
  const browser = await browserPool.acquire();
  let page = null;
  let requestHandler = null;
  const collectedAssets = collectAssets
    ? { stylesheets: [], scripts: [], images: [], fonts: [] }
    : null;

  try {
    agentLogger.browser(
      await narrateStep({
        kind: 'BROWSER',
        context: `Preparing browser for ${url}`,
        fallback: 'Browser ready for live page analysis.',
      })
    );
    page = await browser.newPage();
    browserPool.trackPage(page);
    await page.setViewport(DEFAULT_VIEWPORT);
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    );

    if (collectAssets) {
      agentLogger.think(
        await narrateStep({
          kind: 'THINKING',
          context: 'Need exact runtime-requested assets for accurate clone reconstruction.',
          fallback: 'I need exact runtime assets, so I am enabling network observation.',
        })
      );
      agentLogger.tool(
        await narrateStep({
          kind: 'TOOL',
          context: 'Enable network interception and asset recorder.',
          fallback: 'Enabling network asset capture...',
        })
      );
      requestHandler = attachNetworkRecorder(page, collectedAssets);
      await page.setRequestInterception(true);
    }

    agentLogger.think(
      await narrateStep({
        kind: 'THINKING',
        context: 'Check hydration/runtime rendering before extraction.',
        fallback: 'I should check hydration behavior before extraction.',
      })
    );
    agentLogger.tool(
      await narrateStep({
        kind: 'TOOL',
        context: 'Detect framework and hydration mode.',
        fallback: 'Checking runtime rendering mode...',
      })
    );
    const framework = await detectFramework(page).catch(() => 'unknown');
    agentLogger.observe(
      framework === 'unknown'
        ? await narrateStep({
            kind: 'OBSERVE',
            context: 'No strong framework signature found.',
            fallback: 'No dominant frontend framework detected; using standard extraction path.',
          })
        : await narrateStep({
            kind: 'OBSERVE',
            context: `Detected framework: ${framework}`,
            fallback: `Detected ${framework}-style runtime behavior.`,
          })
    );

    agentLogger.tool(
      await narrateStep({
        kind: 'TOOL',
        context: `Navigate browser to ${url}`,
        fallback: 'Opening target page in browser...',
      })
    );
    // networkidle2 can hang on pages with long-polling. Prefer domcontentloaded + stability detector.
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    await waitForStability(page, framework);
    await waitForImages(page);

    const result = await fn(page, { collectedAssets, framework });
    return { success: true, result, collectedAssets, framework };
  } catch (error) {
    agentLogger.error(
      await narrateStep({
        kind: 'OBSERVE',
        context: `Browser operation failed for ${url}: ${error.message}`,
        fallback: 'Browser page operation failed.',
      })
    );
    return { success: false, error: error.message };
  } finally {
    if (page && requestHandler) {
      page.off('request', requestHandler);
      await page.setRequestInterception(false).catch(() => {});
    }
    if (page) await safeClosePage(page);
    browserPool.release(browser);
    agentLogger.browser(
      await narrateStep({
        kind: 'BROWSER',
        context: 'Page interaction completed and browser released.',
        fallback: 'Browser step complete.',
      })
    );
  }
}

export async function triggerLazyLoad(page) {
  await page.evaluate(async () => {
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    const docHeight = document.body.scrollHeight;
    let scrollTop = 0;
    while (scrollTop < docHeight) {
      window.scrollTo(0, scrollTop);
      await delay(150);
      scrollTop += 600;
    }
    window.scrollTo(0, 0);
    await delay(500);
  });
}

export async function waitForImages(page) {
  await page.waitForFunction(
    () => Array.from(document.images || []).every((img) => img.complete),
    { timeout: 15000 }
  ).catch(() => {});
}

async function safeClosePage(page) {
  if (!page) return;
  try {
    if (typeof page.isClosed === 'function' && page.isClosed()) return;
    await page.close({ runBeforeUnload: false });
  } catch {
    // No-op: page handle can be stale after browser crash/disconnect.
  }
}
