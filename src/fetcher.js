// src/tools/fetcher.js - Web fetching and HTML parsing tools

import axios from 'axios';
import * as cheerio from 'cheerio';
import { URL } from 'url';
import { resolveUrl } from './utils/url.js';
import { createHtmlCache } from './tools/lruCache.js';

const FETCH_TIMEOUT = 30000;
const MAX_HTML_RETURN = 20000;

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.5',
  'Accept-Encoding': 'gzip, deflate, br',
  'DNT': '1',
  'Connection': 'keep-alive',
  'Upgrade-Insecure-Requests': '1',
};

const htmlCache = createHtmlCache();

export function clearHtmlCache() {
  htmlCache.clear();
}

export async function checkRobotsAllowed(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    const robotsUrl = `${parsed.origin}/robots.txt`;
    const response = await axios.get(robotsUrl, {
      headers: DEFAULT_HEADERS,
      timeout: 10000,
      validateStatus: (s) => s < 500,
    });

    if (response.status >= 400 || typeof response.data !== 'string') {
      return { allowed: true, reason: 'robots.txt missing or unreadable' };
    }

    const rules = parseRobotsTxt(response.data);
    const path = parsed.pathname || '/';
    if (isPathDisallowed(path, rules)) {
      return { allowed: false, reason: 'robots.txt disallows this path', robotsUrl };
    }

    return { allowed: true, reason: 'robots.txt allows path', robotsUrl };
  } catch (error) {
    return { allowed: true, reason: `robots.txt check failed: ${error.message}` };
  }
}

export async function fetch_webpage(url) {
  try {
    console.log(`  [fetcher] Fetching: ${url}`);
    const response = await axios.get(url, {
      headers: DEFAULT_HEADERS,
      timeout: FETCH_TIMEOUT,
      maxRedirects: 5,
      validateStatus: (s) => s < 400,
    });

    const html = typeof response.data === 'string' ? response.data : String(response.data);
    htmlCache.set(url, html);
    const $ = cheerio.load(html);

    const title = $('title').text().trim();
    const metaDesc = $('meta[name="description"]').attr('content') || '';
    const bodyText = $('body').text().replace(/\s+/g, ' ').trim().substring(0, 1000);

    const stats = {
      images: $('img').length,
      links: $('link[rel="stylesheet"]').length,
      scripts: $('script[src]').length,
      sections: $('section').length,
      divs: $('div').length,
    };

    const truncatedHtml = html.length > MAX_HTML_RETURN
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
    };
  } catch (error) {
    return { success: false, url, error: error.message };
  }
}

export async function fetch_webpage_full(url) {
  try {
    if (htmlCache.has(url)) return htmlCache.get(url);
    const response = await axios.get(url, {
      headers: DEFAULT_HEADERS,
      timeout: FETCH_TIMEOUT,
      maxRedirects: 5,
    });
    const html = typeof response.data === 'string' ? response.data : String(response.data);
    htmlCache.set(url, html);
    return html;
  } catch (e) {
    return null;
  }
}

export async function extract_resources(url) {
  try {
    let html = htmlCache.get(url);
    if (!html) html = await fetch_webpage_full(url);
    if (!html) return { success: false, error: 'Could not fetch page' };

    const $ = cheerio.load(html);
    const base = new URL(url);

    const resources = {
      stylesheets: [],
      scripts: [],
      images: [],
      fonts: [],
      favicon: null,
      inline_styles_preview: '',
      meta_tags: {},
    };

    $('link[rel="stylesheet"]').each((_, el) => {
      const href = $(el).attr('href');
      if (href) resources.stylesheets.push(resolveUrl(href, base));
    });

    $('script[src]').each((_, el) => {
      const src = $(el).attr('src');
      if (src && !src.includes('analytics') && !src.includes('gtag') && !src.includes('hotjar')) {
        resources.scripts.push(resolveUrl(src, base));
      }
    });

    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src');
      const alt = $(el).attr('alt') || '';
      if (src && !src.startsWith('data:')) {
        resources.images.push({ url: resolveUrl(src, base), alt });
      }
    });

    $('[style]').each((_, el) => {
      const style = $(el).attr('style') || '';
      const bgMatch = style.match(/url\(['"]?([^'")\s]+)['"]?\)/i);
      if (bgMatch && !bgMatch[1].startsWith('data:')) {
        resources.images.push({ url: resolveUrl(bgMatch[1], base), alt: 'background' });
      }
    });

    const faviconHref = $('link[rel*="icon"]').first().attr('href');
    if (faviconHref) resources.favicon = resolveUrl(faviconHref, base);

    resources.meta_tags = {
      title: $('title').text().trim(),
      description: $('meta[name="description"]').attr('content') || '',
      og_image: $('meta[property="og:image"]').attr('content') || '',
      theme_color: $('meta[name="theme-color"]').attr('content') || '',
    };

    const inlineStyles = [];
    $('style').each((_, el) => { inlineStyles.push($(el).html() || ''); });
    resources.inline_styles_preview = inlineStyles.join('\n').substring(0, 3000);

    resources.stylesheets = [...new Set(resources.stylesheets)];
    resources.scripts = [...new Set(resources.scripts)];
    resources.images = dedupeImages(resources.images);

    return { success: true, url, resources };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function parse_html_section(url, section) {
  try {
    let html = htmlCache.get(url);
    if (!html) html = await fetch_webpage_full(url);
    if (!html) return { success: false, error: 'No HTML cached for this URL' };

    const $ = cheerio.load(html);

    const SELECTORS = {
      header: ['header', '[role="banner"]', '.header', '#header', '.site-header', '.navbar', 'nav:first-of-type'],
      hero: ['.hero', '[class*="hero"]', '.banner', '[class*="banner"]', 'section:first-of-type', '.jumbotron', 'main > section:first-child', 'main > div:first-child'],
      footer: ['footer', '[role="contentinfo"]', '.footer', '#footer', '.site-footer'],
      nav: ['nav', '.nav', '.navbar', '.navigation', '[role="navigation"]'],
      main: ['main', '[role="main"]', '.main-content', '#main'],
      cta: ['.cta', '[class*="cta"]', '.call-to-action', '[class*="call-to-action"]'],
    };

    const selectors = SELECTORS[section.toLowerCase()] || [section];
    let found = null;

    for (const sel of selectors) {
      const el = $(sel).first();
      if (el.length) {
        const elHtml = $.html(el);
        found = elHtml.substring(0, 5000);
        break;
      }
    }

    if (!found) {
      return {
        success: false,
        section,
        error: `Could not find "${section}" section with standard selectors`,
        tried_selectors: selectors,
      };
    }

    return { success: true, section, html: found, length: found.length };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function analyze_css(cssUrl) {
  try {
    const response = await axios.get(cssUrl, { headers: DEFAULT_HEADERS, timeout: 10000 });
    const css = String(response.data);

    const fontImports = [];
    const importMatches = css.matchAll(/@import\s+(?:url\(['"]?|['"])([^'")\s]+)/gi);
    for (const match of importMatches) fontImports.push(match[1]);

    const fontFaces = [];
    const fontFaceMatches = css.matchAll(/@font-face\s*\{([^}]+)\}/gi);
    for (const match of fontFaceMatches) {
      const urlMatch = match[1].match(/url\(['"]?([^'")\s]+)['"]?\)/i);
      if (urlMatch) fontFaces.push(urlMatch[1]);
    }

    const colorVars = [];
    const varMatches = css.matchAll(/--(color|bg|background|primary|secondary|accent)[^:]*:\s*([^;]+)/gi);
    for (const match of varMatches) colorVars.push(`--${match[1]}: ${match[2].trim()}`);

    return {
      success: true,
      url: cssUrl,
      size: css.length,
      font_imports: fontImports,
      font_faces: fontFaces,
      color_variables: colorVars.slice(0, 20),
      preview: css.substring(0, 2000),
    };
  } catch (error) {
    return { success: false, url: cssUrl, error: error.message };
  }
}

export async function extract_text_content(url) {
  try {
    let html = htmlCache.get(url);
    if (!html) html = await fetch_webpage_full(url);
    if (!html) return { success: false, error: 'Could not fetch page' };

    const $ = cheerio.load(html);
    $('script, style, noscript').remove();

    const sections = [];
    $('h1, h2, h3, h4, p, li, a, button, span[class*="cta"], div[class*="hero"] p').each((_, el) => {
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      if (text.length > 10) {
        sections.push({ tag: el.tagName, text: text.substring(0, 200) });
      }
    });

    return { success: true, url, sections: sections.slice(0, 100) };
  } catch (error) {
    return { success: false, error: error.message };
  }
}


function parseRobotsTxt(text) {
  const lines = text.split(/\r?\n/);
  const rules = [];
  let currentAgent = null;

  for (const raw of lines) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const [key, valueRaw] = line.split(':');
    if (!key || valueRaw === undefined) continue;
    const value = valueRaw.trim();

    if (key.toLowerCase() === 'user-agent') {
      currentAgent = value.toLowerCase();
    } else if (key.toLowerCase() === 'disallow' && currentAgent === '*') {
      rules.push(value);
    }
  }

  return rules;
}

function isPathDisallowed(pathname, rules) {
  if (!rules || rules.length === 0) return false;
  for (const rule of rules) {
    if (rule === '/') return true;
    if (!rule) continue;
    if (pathname.startsWith(rule)) return true;
  }
  return false;
}

function dedupeImages(images) {
  const seen = new Set();
  return images.filter((img) => {
    if (seen.has(img.url)) return false;
    seen.add(img.url);
    return true;
  });
}
