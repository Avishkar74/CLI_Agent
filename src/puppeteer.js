// src/puppeteer.js - Puppeteer-based fetcher for JS-rendered pages
// Uses browser pool with mutex to prevent memory leaks and enable concurrency

import puppeteer from 'puppeteer';
import * as cheerio from 'cheerio';
import { URL } from 'url';
import { resolveUrl } from './utils/url.js';
import { BrowserPool } from './browser/browserPool.js';
import { agentLogger } from './agentLogger.js';

const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
const NAV_TIMEOUT = 60000;

// Global browser pool with mutex for concurrent access
const browserPool = new BrowserPool({
  max: 2,
  launch: {
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--window-size=1440,900',
    ],
  },
});

export async function closeBrowser() {
  await browserPool.resetAll();
}

/**
 * Fetch a fully JS-rendered page using Puppeteer.
 * Returns the same shape as fetcher.js fetch_webpage() so agent.js can treat them uniformly.
 * Uses browser pool with mutex to prevent concurrent access issues.
 */
export async function puppeteer_fetch(url) {
  let browser = null;
  let page = null;
  let requestHandler = null;
  try {
    browser = await browserPool.acquire();
    page = await browser.newPage();
    browserPool.trackPage(page);

    await page.setViewport(DEFAULT_VIEWPORT);
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    );

    // Set up request interception BEFORE any navigation to avoid race condition
    const blockList = ['analytics', 'gtag', 'hotjar', 'facebook', 'doubleclick', 'adsbygoogle'];
    requestHandler = (req) => {
      if (blockList.some((b) => req.url().includes(b))) {
        req.abort().catch(() => {}); // Ignore already-handled requests
      } else {
        req.continue().catch(() => {}); // Ignore already-handled requests
      }
    };
    page.on('request', requestHandler);
    await page.setRequestInterception(true);

    // Abort handler for timeout errors
    page.on('error', () => {}); // Page crashed, will be caught by goto
    
    await page.goto(url, { waitUntil: 'networkidle2', timeout: NAV_TIMEOUT });
    await waitForAllImages(page);

    // Wait for lazy-loaded content
    await new Promise((r) => setTimeout(r, 2000));

    const html = await page.content();
    const title = await page.title();

    const $ = cheerio.load(html);
    const metaDesc = $('meta[name="description"]').attr('content') || '';
    const bodyText = $('body').text().replace(/\s+/g, ' ').trim().substring(0, 1000);

    const stats = {
      images: $('img').length,
      links: $('link[rel="stylesheet"]').length,
      scripts: $('script[src]').length,
      sections: $('section').length,
      divs: $('div').length,
    };

    const MAX_HTML_RETURN = 20000;
    const truncatedHtml =
      html.length > MAX_HTML_RETURN
        ? html.substring(0, MAX_HTML_RETURN) + '\n<!-- HTML TRUNCATED -->'
        : html;

    return {
      success: true,
      url,
      title,
      meta_description: metaDesc,
      html_length: html.length,
      stats,
      body_preview: bodyText,
      html: truncatedHtml,
      full_html_available: true,
      rendered_by: 'puppeteer',
    };
  } catch (error) {
    return { success: false, url, error: error.message, rendered_by: 'puppeteer' };
  } finally {
    if (page && requestHandler) {
      page.off('request', requestHandler);
      await page.setRequestInterception(false).catch(() => {});
    }
    await safeClosePage(page);
    if (browser) {
      await browserPool.release(browser);
    }
  }
}

/**
 * Extract all resources from a JS-rendered page via network interception + DOM parse.
 * Returns the same shape as fetcher.js extract_resources().
 * Uses browser pool to safely manage concurrent page operations.
 */
export async function puppeteer_extract_resources(url) {
  let browser = null;
  let page = null;
  let requestHandler = null;
  try {
    browser = await browserPool.acquire();
    page = await browser.newPage();
    browserPool.trackPage(page);
    await page.setViewport(DEFAULT_VIEWPORT);
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    );

    const collectedAssets = { stylesheets: [], scripts: [], images: [], fonts: [] };

    // Set up request interception handler BEFORE navigation to prevent race condition
    const blockList = ['analytics', 'gtag', 'hotjar', 'facebook', 'doubleclick'];
    requestHandler = (req) => {
      const u = req.url();
      const rt = req.resourceType();
      
      // Collect asset URLs
      if (rt === 'stylesheet') collectedAssets.stylesheets.push(u);
      else if (rt === 'script') collectedAssets.scripts.push(u);
      else if (rt === 'image') collectedAssets.images.push({ url: u, alt: '' });
      else if (rt === 'font') collectedAssets.fonts.push(u);

      // Block known blocklisted domains
      if (blockList.some((b) => u.includes(b))) {
        req.abort().catch(() => {});
      } else {
        req.continue().catch(() => {});
      }
    };
    page.on('request', requestHandler);
    await page.setRequestInterception(true);

    await page.goto(url, { waitUntil: 'networkidle2', timeout: NAV_TIMEOUT });
    await waitForAllImages(page);
    await new Promise((r) => setTimeout(r, 2000));

    const html = await page.content();
    const $ = cheerio.load(html);
    const base = new URL(url);

    // Supplement with DOM parsing for anything missed
    $('link[rel="stylesheet"]').each((_, el) => {
      const href = $(el).attr('href');
      if (href) {
        const resolved = resolveUrl(href, base);
        if (!collectedAssets.stylesheets.includes(resolved))
          collectedAssets.stylesheets.push(resolved);
      }
    });

    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src');
      const alt = $(el).attr('alt') || '';
      if (src && !src.startsWith('data:')) {
        const resolved = resolveUrl(src, base);
        if (!collectedAssets.images.find((i) => i.url === resolved))
          collectedAssets.images.push({ url: resolved, alt });
      }
    });

    const inlineStyles = [];
    $('style').each((_, el) => inlineStyles.push($(el).html() || ''));

    const faviconHref = $('link[rel*="icon"]').first().attr('href');

    const resources = {
      stylesheets: [...new Set(collectedAssets.stylesheets)],
      scripts: [...new Set(collectedAssets.scripts)].filter(
        (s) => !s.includes('analytics') && !s.includes('gtag')
      ),
      images: dedupeImages(collectedAssets.images),
      fonts: [...new Set(collectedAssets.fonts)],
      favicon: faviconHref ? resolveUrl(faviconHref, base) : null,
      inline_styles_preview: inlineStyles.join('\n').substring(0, 3000),
      meta_tags: {
        title: $('title').text().trim(),
        description: $('meta[name="description"]').attr('content') || '',
        og_image: $('meta[property="og:image"]').attr('content') || '',
        theme_color: $('meta[name="theme-color"]').attr('content') || '',
      },
    };

    return { success: true, url, resources, rendered_by: 'puppeteer' };
  } catch (error) {
    return { success: false, url, error: error.message, rendered_by: 'puppeteer' };
  } finally {
    if (page && requestHandler) {
      page.off('request', requestHandler);
      await page.setRequestInterception(false).catch(() => {});
    }
    await safeClosePage(page);
    if (browser) {
      await browserPool.release(browser);
    }
  }
}

/**
 * Take a full-page screenshot of a URL.
 * Uses browser pool for safe concurrent screenshot operations.
 */
export async function puppeteer_screenshot(url, outputPath = null) {
  let browser = null;
  let page = null;
  try {
    browser = await browserPool.acquire();
    page = await browser.newPage();
    browserPool.trackPage(page);
    await page.setViewport(DEFAULT_VIEWPORT);
    page.setDefaultNavigationTimeout(NAV_TIMEOUT);
    page.setDefaultTimeout(30000);

    // networkidle2 can hang on pages with long-polling / streaming.
    // For MVP stability: domcontentloaded + best-effort network idle.
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 15000 }).catch(() => {});
    await waitForAllImages(page);
    await new Promise((r) => setTimeout(r, 1500));

    const screenshotOpts = { fullPage: true, type: 'png' };
    if (outputPath) screenshotOpts.path = outputPath;

    const buffer = await page.screenshot(screenshotOpts);
    return {
      success: true,
      url,
      output_path: outputPath,
      size_bytes: buffer.length,
    };
  } catch (error) {
    agentLogger.error('Screenshot failed', { url, error: error.message });
    return { success: false, url, error: error.message };
  } finally {
    await safeClosePage(page);
    if (browser) {
      await browserPool.release(browser);
    }
  }
}

export async function puppeteer_collect_render_metrics(url) {
  let browser = null;
  let page = null;
  try {
    browser = await browserPool.acquire();
    page = await browser.newPage();
    browserPool.trackPage(page);
    await page.setViewport(DEFAULT_VIEWPORT);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }).catch(() => {});
    await waitForAllImages(page);

    const metrics = await page.evaluate(() => {
      const root = document.documentElement;
      const body = document.body;
      const csRoot = window.getComputedStyle(root);
      const csBody = body ? window.getComputedStyle(body) : null;
      const heroTitle = document.querySelector('main h1, .hero h1, h1');
      const mainLike = document.querySelector('main, [role="main"], .container, .content, .wrapper');

      const parsePx = (v) => {
        const n = Number.parseFloat(String(v || '').replace('px', ''));
        return Number.isFinite(n) ? n : null;
      };

      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
        rootFontSizePx: parsePx(csRoot.fontSize),
        bodyFontSizePx: parsePx(csBody?.fontSize),
        bodyZoom: csBody?.zoom || 'normal',
        heroH1FontSizePx: heroTitle ? parsePx(window.getComputedStyle(heroTitle).fontSize) : null,
        heroH1LineHeight: heroTitle ? window.getComputedStyle(heroTitle).lineHeight : null,
        mainContainerWidthPx: mainLike ? Math.round(mainLike.getBoundingClientRect().width) : null,
      };
    });

    return { success: true, url, metrics };
  } catch (error) {
    return { success: false, url, error: error.message };
  } finally {
    await safeClosePage(page);
    if (browser) await browserPool.release(browser);
  }
}

/**
 * Extract computed CSS styles for key elements from a JS-rendered page.
 * Gives accurate real colors, fonts, and spacing as the browser sees them.
 * Uses browser pool for safe concurrent style extraction.
 */
export async function puppeteer_extract_styles(url) {
  let browser = null;
  let page = null;
  try {
    browser = await browserPool.acquire();
    page = await browser.newPage();
    browserPool.trackPage(page);
    await page.setViewport(DEFAULT_VIEWPORT);
    await page.goto(url, { waitUntil: 'networkidle2', timeout: NAV_TIMEOUT });
    await waitForAllImages(page);
    await new Promise((r) => setTimeout(r, 1500));

    const styles = await page.evaluate(() => {
      const getStyle = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const s = window.getComputedStyle(el);
        return {
          backgroundColor: s.backgroundColor,
          color: s.color,
          fontFamily: s.fontFamily,
          fontSize: s.fontSize,
          fontWeight: s.fontWeight,
          padding: s.padding,
          margin: s.margin,
        };
      };

      return {
        body: getStyle('body'),
        header: getStyle('header') || getStyle('[class*="header"]') || getStyle('nav'),
        hero: getStyle('[class*="hero"]') || getStyle('section:first-of-type') || getStyle('main > div:first-child'),
        footer: getStyle('footer') || getStyle('[class*="footer"]'),
        primaryButton: getStyle('button') || getStyle('[class*="btn"]') || getStyle('[class*="button"]'),
        h1: getStyle('h1'),
        h2: getStyle('h2'),
        cssVariables: (() => {
          const root = document.documentElement;
          const computed = window.getComputedStyle(root);
          const vars = {};
          for (const prop of computed) {
            if (prop.startsWith('--')) {
              const val = computed.getPropertyValue(prop).trim();
              if (val) vars[prop] = val;
            }
          }
          return vars;
        })(),
      };
    });

    return { success: true, url, styles, rendered_by: 'puppeteer' };
  } catch (error) {
    return { success: false, url, error: error.message };
  } finally {
    await safeClosePage(page);
    if (browser) {
      await browserPool.release(browser);
    }
  }
}

// ── helpers ───────────────────────────────────────────────────────────────────


function dedupeImages(images) {
  const seen = new Set();
  return images.filter((img) => {
    if (seen.has(img.url)) return false;
    seen.add(img.url);
    return true;
  });
}

async function waitForAllImages(page) {
  if (!page) return;
  await page
    .waitForFunction(() => Array.from(document.images || []).every((img) => img.complete), {
      timeout: 15000,
    })
    .catch(() => {});
}

async function safeClosePage(page) {
  if (!page) return;
  try {
    if (typeof page.isClosed === 'function' && page.isClosed()) return;
    await page.close({ runBeforeUnload: false });
  } catch {
    // Ignore stale page handles after browser disconnect/crash.
  }
}
