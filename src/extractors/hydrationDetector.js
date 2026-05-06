// src/extractors/hydrationDetector.js
// Detects and waits for hydration completion in React/Vue/Angular apps
// Ensures JavaScript has fully rendered before extracting

import { logger } from '../utils/logger.js';

/**
 * Framework detection patterns
 */
const FRAMEWORK_PATTERNS = {
  react: {
    name: 'React',
    detectors: [
      () => typeof window.__REACT_DEVTOOLS_GLOBAL_HOOK__ !== 'undefined',
      () => document.documentElement.getAttribute('data-reactroot') !== null,
      () => typeof window.__REACT_ROUTER__ !== 'undefined',
      () => document.querySelector('[data-reactroot], [data-react-root]') !== null,
    ],
  },
  vue: {
    name: 'Vue',
    detectors: [
      () => typeof window.__VUE__ !== 'undefined',
      () => typeof window.__VUE_DEVTOOLS_GLOBAL_HOOK__ !== 'undefined',
      () => document.querySelector('[data-v-app], [v-app]') !== null,
    ],
  },
  angular: {
    name: 'Angular',
    detectors: [
      () => typeof window.ng !== 'undefined',
      () => typeof window.angular !== 'undefined',
      () => document.querySelector('[ng-app], [ng-version]') !== null,
    ],
  },
  svelte: {
    name: 'Svelte',
    detectors: [
      () => document.querySelector('[data-svelted]') !== null,
      () => typeof window.__SVELTE__ !== 'undefined',
    ],
  },
  nextjs: {
    name: 'Next.js',
    detectors: [
      () => window.__NEXT_DATA__ !== undefined,
      () => document.querySelector('[data-nextjs-hydration-marker]') !== null,
    ],
  },
};

/**
 * Detect which JavaScript framework is used
 * Returns array of detected frameworks
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array<string>>} Array of detected framework names
 */
export async function detectFrameworks(page) {
  const detected = [];

  try {
    for (const [key, framework] of Object.entries(FRAMEWORK_PATTERNS)) {
      for (const detector of framework.detectors) {
        try {
          const isDetected = await page.evaluate(detector);
          if (isDetected) {
            detected.push(framework.name);
            break; // Move to next framework
          }
        } catch (e) {
          // Detector failed, try next one
        }
      }
    }
  } catch (error) {
    logger.warn(`Framework detection error: ${error.message}`);
  }

  return [...new Set(detected)]; // Remove duplicates
}

/**
 * Wait for DOM hydration to complete
 * Detects when initial rendering is done
 *
 * @param {object} page - Puppeteer page object
 * @param {object} options - Wait options
 * @param {number} options.timeout - Max wait time in ms (default: 30000)
 * @param {number} options.stability - How long DOM must be stable before considering hydration done (default: 1000)
 * @param {number} options.checkInterval - How often to check for stability (default: 500)
 * @returns {Promise<object>} {hydrated: boolean, duration: number, frameworks: Array}
 */
export async function waitForHydration(
  page,
  {
    timeout = 30000,
    stability = 1000,
    checkInterval = 500,
  } = {}
) {
  const startTime = Date.now();
  const frameworks = await detectFrameworks(page);

  logger.info(`Detected frameworks: ${frameworks.length > 0 ? frameworks.join(', ') : 'None (static)'}`);

  // If no frameworks detected, assume hydration is immediate
  if (frameworks.length === 0) {
    logger.info('No JS frameworks detected, assuming static page');
    return {
      hydrated: true,
      duration: 0,
      frameworks: [],
      isStatic: true,
    };
  }

  try {
    // Use framework-specific hydration detection
    const isHydrated = await page.evaluate(async () => {
      const checkHydrationReady = () => {
        // React hydration check
        if (window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
          const instances = window.__REACT_DEVTOOLS_GLOBAL_HOOK__.renderers;
          if (instances && Object.keys(instances).length > 0) {
            return true;
          }
        }

        // Vue hydration check
        if (window.__VUE_DEVTOOLS_GLOBAL_HOOK__) {
          return window.__VUE__.version !== undefined;
        }

        // Angular hydration check
        if (window.ng && window.ng.probe) {
          try {
            const rootElement = document.querySelector('[ng-app], [ng-version]');
            if (rootElement) {
              const componentRef = window.ng.probe(rootElement);
              return componentRef !== undefined;
            }
          } catch (e) {}
        }

        // Generic check: check for content-filled DOM
        const body = document.body;
        return (
          body.children.length > 0 &&
          body.textContent &&
          body.textContent.trim().length > 100
        );
      };

      // Poll for hydration with stability check
      let stableFor = 0;
      const maxWait = ${timeout};
      const stabilityRequired = ${stability};
      const checkInterval = ${checkInterval};
      let lastDOMHash = null;
      let startCheck = Date.now();

      while (Date.now() - startCheck < maxWait) {
        const ready = checkHydrationReady();
        if (!ready) {
          stableFor = 0;
          await new Promise((r) => setTimeout(r, checkInterval));
          continue;
        }

        // Check DOM stability (hasn't changed)
        const currentHash = document.documentElement.innerHTML.substring(0, 1000);
        if (currentHash === lastDOMHash) {
          stableFor += checkInterval;
        } else {
          stableFor = 0;
          lastDOMHash = currentHash;
        }

        if (stableFor >= stabilityRequired) {
          return true;
        }

        await new Promise((r) => setTimeout(r, checkInterval));
      }

      return false;
    });

    const duration = Date.now() - startTime;

    if (isHydrated) {
      logger.info(`✓ Hydration complete in ${duration}ms`);
      return {
        hydrated: true,
        duration,
        frameworks,
      };
    } else {
      logger.warn(`⚠️ Hydration timeout after ${duration}ms, proceeding anyway`);
      return {
        hydrated: false,
        duration,
        frameworks,
        timedOut: true,
      };
    }
  } catch (error) {
    logger.error(`Hydration detection error: ${error.message}`);
    return {
      hydrated: false,
      duration: Date.now() - startTime,
      frameworks,
      error: error.message,
    };
  }
}

/**
 * Detect if page uses client-side rendering (CSR) vs server-side (SSR)
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {isCSR: boolean, renderType: 'CSR'|'SSR'|'HYBRID', evidence: Array}
 */
export async function detectRenderingMode(page) {
  const evidence = [];

  try {
    const renderMode = await page.evaluate(() => {
      const checks = {
        hasInitialContent: document.body.textContent?.length > 100,
        hasVueInitialState: window.__INITIAL_STATE__ !== undefined,
        hasReactRoot: document.querySelector('#__next, #root, [data-reactroot]') !== null,
        hasAngularElement: document.querySelector('[ng-app]') !== null,
        emptyInitialScripts: !document.querySelector('script[type="text/template"], script[type="text/x-template"]'),
      };

      // CSR indicators
      if (!checks.hasInitialContent && checks.hasReactRoot) {
        return { type: 'CSR', evidence: ['Empty body with React root'] };
      }

      // SSR indicators
      if (checks.hasInitialContent && checks.hasVueInitialState) {
        return { type: 'SSR', evidence: ['Initial content with Vue state'] };
      }

      // Hybrid
      if (checks.hasInitialContent && (checks.hasReactRoot || checks.hasAngularElement)) {
        return { type: 'HYBRID', evidence: ['Initial content + JS framework'] };
      }

      // Default to SSR if has content, CSR if empty
      return {
        type: checks.hasInitialContent ? 'SSR' : 'CSR',
        evidence: checks.hasInitialContent ? ['Has initial content'] : ['Empty initial content'],
      };
    });

    return {
      isCSR: renderMode.type === 'CSR',
      renderType: renderMode.type,
      evidence: renderMode.evidence,
    };
  } catch (error) {
    logger.warn(`Rendering mode detection error: ${error.message}`);
    return {
      isCSR: false,
      renderType: 'UNKNOWN',
      evidence: [`Error: ${error.message}`],
    };
  }
}

/**
 * Get hydration timing metrics
 * Useful for understanding page complexity
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Timing metrics
 */
export async function getHydrationMetrics(page) {
  try {
    const metrics = await page.evaluate(() => {
      // Get Web Vitals if available
      const vitals = {};

      if (window.performance && window.performance.timing) {
        const t = window.performance.timing;
        vitals.navigationStart = t.navigationStart;
        vitals.domContentLoadedEventEnd = t.domContentLoadedEventEnd;
        vitals.loadEventEnd = t.loadEventEnd;
        vitals.timeToFCP = t.domContentLoadedEventEnd - t.navigationStart; // Approximate FCP
      }

      // Script load count
      vitals.scriptCount = document.querySelectorAll('script[src]').length;
      vitals.styleCount = document.querySelectorAll('link[rel="stylesheet"]').length;

      // Element count (proxy for complexity)
      vitals.elementCount = document.querySelectorAll('*').length;
      vitals.iframeCount = document.querySelectorAll('iframe').length;

      return vitals;
    });

    return metrics;
  } catch (error) {
    logger.warn(`Could not get hydration metrics: ${error.message}`);
    return null;
  }
}

export default {
  detectFrameworks,
  waitForHydration,
  detectRenderingMode,
  getHydrationMetrics,
  FRAMEWORK_PATTERNS,
};
