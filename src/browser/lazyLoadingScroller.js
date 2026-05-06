// src/browser/lazyLoadingScroller.js
// Handles lazy-loaded content by scrolling through page and triggering loads
// Captures all dynamically loaded content during scroll

import { logger } from '../utils/logger.js';

/**
 * Scroll through page to trigger lazy-loading
 * Collects all content loaded during scroll
 *
 * @param {object} page - Puppeteer page object
 * @param {object} options - Scroll options
 * @param {number} options.scrollHeight - Pixels to scroll per step (default: 500)
 * @param {number} options.scrollDelay - Delay between scrolls (default: 500ms)
 * @param {number} options.maxScrolls - Max scroll iterations (default: 10)
 * @param {number} options.timeout - Max total time (default: 60000ms)
 * @returns {Promise<object>} {scrolled: boolean, scrolls: number, newElementsLoaded: number, duration: number}
 */
export async function scrollPageToLoadLazy(
  page,
  {
    scrollHeight = 500,
    scrollDelay = 500,
    maxScrolls = 10,
    timeout = 60000,
  } = {}
) {
  const startTime = Date.now();

  try {
    const result = await page.evaluate(
      async (config) => {
        let scrollCount = 0;
        let totalLoaded = 0;
        let lastHeight = 0;
        let noNewContentCount = 0;

        const startScroll = Date.now();

        while (
          scrollCount < config.maxScrolls &&
          Date.now() - startScroll < config.timeout &&
          noNewContentCount < 3 // Stop if 3 scrolls with no new content
        ) {
          // Get current height
          const currentHeight = Math.max(
            document.body.scrollHeight,
            document.documentElement.scrollHeight
          );

          // Stop if no more content
          if (currentHeight === lastHeight) {
            noNewContentCount++;
            if (noNewContentCount >= 3) break;
          } else {
            noNewContentCount = 0;
          }

          lastHeight = currentHeight;

          // Scroll down
          const beforeElements = document.querySelectorAll('img, video, iframe, [data-lazy-src], [data-src]').length;

          window.scrollBy(0, config.scrollHeight);
          scrollCount++;

          // Wait for lazy load
          await new Promise((r) => setTimeout(r, config.scrollDelay));

          // Trigger intersection observers
          const scrollEvent = new Event('scroll', { bubbles: true });
          window.dispatchEvent(scrollEvent);
          await new Promise((r) => setTimeout(r, 100));

          // Check for new content
          const afterElements = document.querySelectorAll('img, video, iframe, [data-lazy-src], [data-src]').length;
          totalLoaded += Math.max(0, afterElements - beforeElements);
        }

        // Scroll back to top
        window.scrollTo(0, 0);

        return {
          scrolled: true,
          scrolls: scrollCount,
          newElementsLoaded: totalLoaded,
          finalHeight: lastHeight,
        };
      },
      { scrollHeight, scrollDelay, maxScrolls, timeout }
    );

    const duration = Date.now() - startTime;
    logger.info(
      `✓ Lazy load scroll complete: ${result.scrolls} scrolls, ${result.newElementsLoaded} elements loaded (${duration}ms)`
    );

    return { ...result, duration };
  } catch (error) {
    logger.error(`Lazy load scroll error: ${error.message}`);
    return {
      scrolled: false,
      scrolls: 0,
      newElementsLoaded: 0,
      error: error.message,
      duration: Date.now() - startTime,
    };
  }
}

/**
 * Detect lazy-loaded images/content
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {hasLazyImages: boolean, count: number, attributes: Array}
 */
export async function detectLazyContent(page) {
  try {
    const lazyContent = await page.evaluate(() => {
      const lazyImages = document.querySelectorAll('img[data-src], img[data-lazy-src], img[loading="lazy"]');
      const lazyVideos = document.querySelectorAll('video[data-src], video[data-lazy-src]');
      const lazyIframes = document.querySelectorAll('iframe[loading="lazy"]');
      const lazySpans = document.querySelectorAll('[data-src], [data-lazy-src]');

      const attributes = new Set();
      for (const elem of [...lazyImages, ...lazyVideos, ...lazyIframes]) {
        if (elem.hasAttribute('data-src')) attributes.add('data-src');
        if (elem.hasAttribute('data-lazy-src')) attributes.add('data-lazy-src');
        if (elem.hasAttribute('loading')) attributes.add(`loading=${elem.getAttribute('loading')}`);
      }

      return {
        lazyImageCount: lazyImages.length,
        lazyVideoCount: lazyVideos.length,
        lazyIframeCount: lazyIframes.length,
        lazyAttributeCount: lazySpans.length,
        attributes: Array.from(attributes),
        totalLazy: lazyImages.length + lazyVideos.length + lazyIframes.length,
      };
    });

    if (lazyContent.totalLazy > 0) {
      logger.info(`Found ${lazyContent.totalLazy} lazy-loaded elements`);
    }

    return lazyContent;
  } catch (error) {
    logger.warn(`Lazy content detection error: ${error.message}`);
    return { totalLazy: 0 };
  }
}

/**
 * Preload all lazy content without scrolling
 * Uses Intersection Observer to trigger loads
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<boolean>} Success
 */
export async function preloadAllLazyContent(page) {
  try {
    const result = await page.evaluate(async () => {
      // Find all lazy elements
      const lazyElements = document.querySelectorAll(
        'img[data-src], img[data-lazy-src], img[loading="lazy"], video[data-src], [data-lazy-src]'
      );

      let loaded = 0;

      // Trigger each element
      for (const element of lazyElements) {
        // Move to viewport (trigger intersection observer)
        element.scrollIntoView({ behavior: 'instant', block: 'nearest' });

        // Trigger load event
        const loadEvent = new Event('load', { bubbles: true });
        element.dispatchEvent(loadEvent);

        // If it's an image with data-src, copy to src
        if (element.tagName === 'IMG') {
          const src = element.getAttribute('data-src') || element.getAttribute('data-lazy-src');
          if (src && !element.src) {
            element.src = src;
            loaded++;
          }
        } else if (element.tagName === 'VIDEO') {
          const src = element.getAttribute('data-src') || element.getAttribute('data-lazy-src');
          if (src && !element.src) {
            element.src = src;
            loaded++;
          }
        }

        // Small delay to let images load
        await new Promise((r) => setTimeout(r, 50));
      }

      // Scroll back to top
      window.scrollTo(0, 0);

      return { loaded, total: lazyElements.length };
    });

    logger.info(`Preloaded ${result.loaded} of ${result.total} lazy elements`);
    return true;
  } catch (error) {
    logger.error(`Lazy preload error: ${error.message}`);
    return false;
  }
}

/**
 * Replace lazy loading attributes with actual src
 * Converts lazy-load attributes to regular src for static extraction
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<number>} Number of elements updated
 */
export async function replaceLazyAttributesWithSrc(page) {
  try {
    const updated = await page.evaluate(() => {
      let count = 0;

      // Image elements
      for (const img of document.querySelectorAll('img[data-src], img[data-lazy-src]')) {
        const lazySrc = img.getAttribute('data-src') || img.getAttribute('data-lazy-src');
        if (lazySrc && !img.src) {
          img.src = lazySrc;
          count++;
        }
      }

      // Video elements
      for (const video of document.querySelectorAll('video[data-src], video[data-lazy-src]')) {
        const lazySrc = video.getAttribute('data-src') || video.getAttribute('data-lazy-src');
        if (lazySrc && !video.src) {
          video.src = lazySrc;
          count++;
        }
      }

      // Generic elements with data-src
      for (const elem of document.querySelectorAll('[data-lazy-src]:not(img):not(video)')) {
        const lazySrc = elem.getAttribute('data-lazy-src');
        if (lazySrc) {
          // For div/other, set as background-image
          elem.style.backgroundImage = `url(${lazySrc})`;
          count++;
        }
      }

      return count;
    });

    logger.info(`Replaced ${updated} lazy-load attributes with direct src`);
    return updated;
  } catch (error) {
    logger.error(`Lazy attribute replacement error: ${error.message}`);
    return 0;
  }
}

/**
 * Get statistics about lazy loading patterns
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Statistics
 */
export async function getLazyLoadingStats(page) {
  try {
    const stats = await page.evaluate(() => {
      const hasIntersectionObserver = window.IntersectionObserver !== undefined;
      const hasMutationObserver = window.MutationObserver !== undefined;

      const lazyImages = document.querySelectorAll('img[loading="lazy"]').length;
      const lazyNative = document.querySelectorAll('[loading="lazy"]').length;
      const customLazy = document.querySelectorAll('[data-src], [data-lazy-src]').length;

      return {
        hasIntersectionObserver,
        hasMutationObserver,
        nativeLazyLoading: lazyNative,
        customLazyLoading: customLazy,
        lazyImages,
        totalLazyContent: lazyNative + customLazy,
      };
    });

    return stats;
  } catch (error) {
    logger.warn(`Could not get lazy loading stats: ${error.message}`);
    return {};
  }
}

export default {
  scrollPageToLoadLazy,
  detectLazyContent,
  preloadAllLazyContent,
  replaceLazyAttributesWithSrc,
  getLazyLoadingStats,
};
