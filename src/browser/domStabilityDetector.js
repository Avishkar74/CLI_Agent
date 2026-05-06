// src/browser/domStabilityDetector.js
// Monitors DOM for mutations and determines when it's stable enough to extract
// Prevents extraction while page is still animating/updating

import { logger } from '../utils/logger.js';

/**
 * Detect when DOM has stabilized after changes
 * Waits for a period where no mutations occur
 *
 * @param {object} page - Puppeteer page object
 * @param {object} options - Options
 * @param {number} options.stabilityWindow - How long without mutations = stable (default: 2000ms)
 * @param {number} options.maxWaitTime - Max total wait time (default: 30000ms)
 * @param {number} options.checkInterval - Check interval (default: 500ms)
 * @param {boolean} options.ignoreTextNodes - Ignore text-only mutations (default: true)
 * @returns {Promise<object>} {stable: boolean, duration: number, mutations: number}
 */
export async function waitForDOMStability(
  page,
  {
    stabilityWindow = 2000,
    maxWaitTime = 30000,
    checkInterval = 500,
    ignoreTextNodes = true,
  } = {}
) {
  const startTime = Date.now();

  try {
    const result = await page.evaluate(async (config) => {
      return new Promise((resolve) => {
        let mutationCount = 0;
        let lastMutationTime = Date.now();
        const startCheck = Date.now();

        const observer = new MutationObserver((mutations) => {
          // Count significant mutations
          for (const mutation of mutations) {
            // Skip text-only mutations if configured
            if (config.ignoreTextNodes && mutation.type === 'characterData') {
              continue;
            }

            // Skip mutations to ignored nodes
            if (shouldIgnoreMutation(mutation)) {
              continue;
            }

            mutationCount++;
            lastMutationTime = Date.now();
          }
        });

        // Start observing all DOM changes
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
          attributeOldValue: false,
          characterDataOldValue: false,
        });

        // Check for stability periodically
        const stabilityCheck = setInterval(() => {
          const timeSinceLastMutation = Date.now() - lastMutationTime;
          const totalElapsed = Date.now() - startCheck;

          // Check if stable
          if (timeSinceLastMutation >= config.stabilityWindow) {
            clearInterval(stabilityCheck);
            observer.disconnect();
            resolve({
              stable: true,
              duration: Date.now() - startCheck,
              mutationCount,
            });
            return;
          }

          // Check if timeout
          if (totalElapsed >= config.maxWaitTime) {
            clearInterval(stabilityCheck);
            observer.disconnect();
            resolve({
              stable: false,
              duration: totalElapsed,
              mutationCount,
              timedOut: true,
            });
            return;
          }
        }, config.checkInterval);
      });

      function shouldIgnoreMutation(mutation) {
        const element = mutation.target;

        // Ignore mutations in script/style tags
        if (element.tagName === 'SCRIPT' || element.tagName === 'STYLE') {
          return true;
        }

        // Ignore mutations in noscript
        if (element.tagName === 'NOSCRIPT') {
          return true;
        }

        // Ignore analytics/tracking elements
        const text = element.textContent || '';
        if (text.includes('gtag') || text.includes('analytics')) {
          return true;
        }

        return false;
      }
    }, { stabilityWindow, maxWaitTime, checkInterval, ignoreTextNodes });

    const duration = Date.now() - startTime;

    if (result.stable) {
      logger.info(
        `✓ DOM stabilized in ${result.duration}ms (${result.mutationCount} mutations)`
      );
    } else if (result.timedOut) {
      logger.warn(
        `⚠️ DOM stability timeout after ${result.duration}ms (${result.mutationCount} mutations), proceeding`
      );
    }

    return result;
  } catch (error) {
    logger.error(`DOM stability detection error: ${error.message}`);
    throw error;
  }
}

/**
 * Monitor DOM mutations during extraction
 * Returns count and types of mutations observed
 *
 * @param {object} page - Puppeteer page object
 * @param {Function} extractFn - Extraction function to call while monitoring
 * @returns {Promise<object>} {result: extractFn result, mutations: {count, types}}
 */
export async function extractWithMutationTracking(page, extractFn) {
  const startTime = Date.now();

  try {
    // Start mutation tracking
    const trackingPromise = page.evaluate(() => {
      return new Promise((resolve) => {
        const mutations = [];
        const typeCount = {};

        const observer = new MutationObserver((m) => {
          for (const mutation of m) {
            mutations.push(mutation.type);
            typeCount[mutation.type] = (typeCount[mutation.type] || 0) + 1;
          }
        });

        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });

        // Return mutations after extraction (signaled by global)
        let checkCount = 0;
        const checkInterval = setInterval(() => {
          if (window.__EXTRACTION_COMPLETE__ || checkCount > 300) {
            // 30 seconds max
            clearInterval(checkInterval);
            observer.disconnect();
            resolve({ totalMutations: mutations.length, typeCount });
          }
          checkCount++;
        }, 100);
      });
    });

    // Run extraction
    const result = await extractFn();

    // Signal completion
    await page.evaluate(() => {
      window.__EXTRACTION_COMPLETE__ = true;
    });

    // Get mutation tracking results
    const mutations = await Promise.race([
      trackingPromise,
      new Promise((resolve) => setTimeout(() => resolve(null), 35000)),
    ]);

    return {
      result,
      mutations: mutations || { totalMutations: 0, typeCount: {} },
      duration: Date.now() - startTime,
    };
  } catch (error) {
    logger.error(`Mutation tracking error: ${error.message}`);
    return { result: null, mutations: null, error: error.message };
  }
}

/**
 * Detect if page has ongoing animations
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {hasAnimations: boolean, animations: Array}
 */
export async function detectAnimations(page) {
  try {
    const animations = await page.evaluate(() => {
      const animatedElements = [];

      // Check for CSS animations
      for (const element of document.querySelectorAll('*')) {
        const styles = window.getComputedStyle(element);

        if (
          styles.animation !== 'none' ||
          styles.WebkitAnimation !== 'none' ||
          styles.transition !== 'none' ||
          styles.WebkitTransition !== 'none'
        ) {
          animatedElements.push({
            element: element.tagName,
            class: element.className,
            animation: styles.animation,
            transition: styles.transition,
          });
        }
      }

      // Check for requestAnimationFrame
      let hasRAF = false;
      const originalRAF = window.requestAnimationFrame;
      let rafCount = 0;

      window.requestAnimationFrame = function (...args) {
        rafCount++;
        return originalRAF.apply(this, args);
      };

      // Give it a tick to detect RAF
      return new Promise((resolve) => {
        setTimeout(() => {
          window.requestAnimationFrame = originalRAF;
          resolve({
            hasAnimations: animatedElements.length > 0 || rafCount > 0,
            elementCount: animatedElements.length,
            rafFrames: rafCount,
            elements: animatedElements.slice(0, 10), // Limit to first 10
          });
        }, 100);
      });
    });

    return animations;
  } catch (error) {
    logger.warn(`Animation detection error: ${error.message}`);
    return { hasAnimations: false, error: error.message };
  }
}

/**
 * Wait for all animations to complete
 *
 * @param {object} page - Puppeteer page object
 * @param {number} timeout - Max wait time (default: 10000ms)
 * @returns {Promise<object>} {complete: boolean, duration: number}
 */
export async function waitForAnimationsComplete(page, timeout = 10000) {
  const startTime = Date.now();

  try {
    const complete = await page.evaluate(async (timeoutMs) => {
      const start = Date.now();

      // Wait for all animations to complete
      while (Date.now() - start < timeoutMs) {
        // Get all animated elements
        let hasRunningAnimation = false;

        for (const element of document.querySelectorAll('*')) {
          const styles = window.getComputedStyle(element);

          // Check if animation is playing
          if (styles.animationPlayState === 'running') {
            hasRunningAnimation = true;
            break;
          }
        }

        if (!hasRunningAnimation) {
          return true;
        }

        // Wait a bit and check again
        await new Promise((r) => setTimeout(r, 100));
      }

      return false; // Timeout
    }, timeout);

    const duration = Date.now() - startTime;

    if (complete) {
      logger.info(`✓ Animations complete in ${duration}ms`);
    } else {
      logger.warn(`⚠️ Animations still running after ${duration}ms, proceeding`);
    }

    return { complete, duration };
  } catch (error) {
    logger.error(`Animation wait error: ${error.message}`);
    return { complete: false, error: error.message };
  }
}

export default {
  waitForDOMStability,
  extractWithMutationTracking,
  detectAnimations,
  waitForAnimationsComplete,
};
