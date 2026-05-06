// src/extractors/iframeExtractor.js
// Extracts content from iframes
// Handles same-origin iframes, tracks cross-origin, and preserves structure

import * as cheerio from 'cheerio';
import { logger } from '../utils/logger.js';

/**
 * Detect iframes in page
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of iframe info {id, src, title, crossorigin, html}
 */
export async function detectIframes(page) {
  try {
    const iframes = await page.evaluate(() => {
      const frames = [];

      for (const iframe of document.querySelectorAll('iframe')) {
        const info = {
          id: iframe.id || `iframe-${frames.length}`,
          src: iframe.src,
          srcdoc: iframe.srcdoc,
          title: iframe.title,
          width: iframe.width,
          height: iframe.height,
          className: iframe.className,
          crossOrigin: iframe.crossOrigin,
          sandbox: iframe.sandbox?.toString() || '',
        };

        // Try to access iframe content (only if same-origin)
        try {
          if (iframe.contentDocument) {
            info.accessible = true;
            info.htmlLength = iframe.contentDocument.documentElement.outerHTML.length;
            info.innerHTML = iframe.contentDocument.documentElement.innerHTML.substring(0, 200);
          } else {
            info.accessible = false;
          }
        } catch (e) {
          info.accessible = false;
          info.error = 'Cross-origin or sandboxed';
        }

        frames.push(info);
      }

      return frames;
    });

    if (iframes.length > 0) {
      logger.info(`Found ${iframes.length} iframes (${iframes.filter((i) => i.accessible).length} accessible)`);
    }

    return iframes;
  } catch (error) {
    logger.warn(`Iframe detection error: ${error.message}`);
    return [];
  }
}

/**
 * Extract content from same-origin iframes
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of {id, src, content, html}
 */
export async function extractIframeContent(page) {
  try {
    const frames = await detectIframes(page);
    const contents = [];

    for (const frame of frames) {
      if (!frame.accessible) {
        contents.push({
          id: frame.id,
          src: frame.src,
          accessible: false,
          note: frame.error || 'Not accessible',
        });
        continue;
      }

      try {
        // Get iframe content
        const content = await page.evaluate((frameId) => {
          const iframe = document.querySelector(`iframe#${frameId}`);
          if (!iframe || !iframe.contentDocument) {
            return null;
          }

          const doc = iframe.contentDocument;
          const html = doc.documentElement.outerHTML;
          const title = doc.title;
          const bodyText = doc.body?.textContent?.substring(0, 500) || '';

          // Extract resources from iframe
          const resources = {
            stylesheets: Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).map(
              (l) => l.href
            ),
            scripts: Array.from(doc.querySelectorAll('script[src]')).map((s) => s.src),
            images: Array.from(doc.querySelectorAll('img')).map((i) => ({
              src: i.src,
              alt: i.alt,
            })),
          };

          return { html, title, bodyText, resources };
        }, frame.id);

        if (content) {
          contents.push({
            id: frame.id,
            src: frame.src,
            accessible: true,
            ...content,
          });
        }
      } catch (error) {
        contents.push({
          id: frame.id,
          src: frame.src,
          accessible: false,
          error: error.message,
        });
      }
    }

    return contents;
  } catch (error) {
    logger.error(`Iframe content extraction error: ${error.message}`);
    return [];
  }
}

/**
 * Replace iframes with embedded content for CSS extraction
 * Flattens iframe structure so CSS can be extracted
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<boolean>} Success
 */
export async function flattenIframesForExtraction(page) {
  try {
    const result = await page.evaluate(() => {
      const frames = [];

      for (const iframe of document.querySelectorAll('iframe')) {
        try {
          if (iframe.contentDocument) {
            // Create wrapper for iframe content
            const wrapper = document.createElement('div');
            wrapper.setAttribute('data-iframe-source', iframe.src || 'unknown');
            wrapper.setAttribute('data-iframe-id', iframe.id || 'unknown');
            wrapper.className = 'iframe-flattened';

            // Copy content
            const content = iframe.contentDocument.documentElement.cloneNode(true);
            wrapper.appendChild(content);

            // Replace iframe with wrapper
            iframe.parentNode.replaceChild(wrapper, iframe);
            frames.push({ id: iframe.id, flattened: true });
          }
        } catch (e) {
          // Can't access cross-origin iframe, skip
          frames.push({ id: iframe.id, flattened: false, error: e.message });
        }
      }

      return frames;
    });

    logger.info(`Flattened ${result.filter((f) => f.flattened).length} of ${result.length} iframes`);
    return true;
  } catch (error) {
    logger.error(`Iframe flattening error: ${error.message}`);
    return false;
  }
}

/**
 * Preserve iframe placeholders in output HTML
 * Marks where iframes should be for reconstruction
 *
 * @param {string} html - HTML with iframes
 * @returns {string} HTML with iframe placeholders
 */
export function markIframesForReconstruction(html) {
  const $ = cheerio.load(html);

  $('iframe').each((idx, elem) => {
    const $iframe = $(elem);
    const placeholder = `<div class="iframe-placeholder" data-iframe-index="${idx}" 
      data-src="${$iframe.attr('src')}" 
      data-id="${$iframe.attr('id')}"
      data-width="${$iframe.attr('width')}"
      data-height="${$iframe.attr('height')}"
      style="border: 1px solid #ccc; padding: 1px; background: #f0f0f0; min-height: 300px;">
      [iframe: ${$iframe.attr('src') || 'unknown'}]
    </div>`;

    $iframe.replaceWith(placeholder);
  });

  return $.html();
}

/**
 * Parse iframe structure from HTML
 *
 * @param {string} html - HTML content
 * @returns {Array} Array of iframe descriptors
 */
export function parseIframeStructure(html) {
  const $ = cheerio.load(html);
  const iframes = [];

  $('iframe').each((idx, elem) => {
    const $elem = $(elem);
    iframes.push({
      index: idx,
      src: $elem.attr('src'),
      id: $elem.attr('id') || `iframe-${idx}`,
      className: $elem.attr('class'),
      title: $elem.attr('title'),
      width: $elem.attr('width'),
      height: $elem.attr('height'),
      sandbox: $elem.attr('sandbox'),
      srcdoc: $elem.attr('srcdoc') ? `[embedded HTML]` : null,
      isEmbedded: $elem.attr('srcdoc') !== undefined,
    });
  });

  return iframes;
}

/**
 * Get statistics about iframes in page
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Stats
 */
export async function getIframeStats(page) {
  try {
    const stats = await page.evaluate(() => {
      const iframes = document.querySelectorAll('iframe');
      const stats = {
        total: iframes.length,
        crossOrigin: 0,
        sandboxed: 0,
        sizes: [],
        sources: [],
      };

      for (const iframe of iframes) {
        if (iframe.crossOrigin) stats.crossOrigin++;
        if (iframe.sandbox) stats.sandboxed++;

        stats.sizes.push({
          width: iframe.width || iframe.offsetWidth,
          height: iframe.height || iframe.offsetHeight,
        });

        stats.sources.push(iframe.src?.split('/')[2] || 'unknown');
      }

      return stats;
    });

    return stats;
  } catch (error) {
    logger.warn(`Could not get iframe stats: ${error.message}`);
    return { total: 0 };
  }
}

export default {
  detectIframes,
  extractIframeContent,
  flattenIframesForExtraction,
  markIframesForReconstruction,
  parseIframeStructure,
  getIframeStats,
};
