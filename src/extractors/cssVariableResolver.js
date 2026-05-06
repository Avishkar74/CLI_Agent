// src/extractors/cssVariableResolver.js
// Resolves CSS custom properties (variables) and their computed values
// Handles variable inheritance, fallbacks, and scoping

import { logger } from '../utils/logger.js';

/**
 * Extract all CSS variables and their values from page
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {globalVariables: {...}, scopedVariables: {...}}
 */
export async function extractCSSVariables(page) {
  try {
    const variables = await page.evaluate(() => {
      const result = {
        global: {},
        scoped: {},
      };

      // Get global variables (from :root)
      const rootElement = document.documentElement;
      const rootComputed = window.getComputedStyle(rootElement);

      for (let i = 0; i < rootComputed.length; i++) {
        const prop = rootComputed[i];
        if (prop.startsWith('--')) {
          const value = rootComputed.getPropertyValue(prop).trim();
          result.global[prop] = value;
        }
      }

      // Get scoped variables (from other elements)
      const scopedVariables = {};
      const sample = 500; // Sample elements to avoid timeout
      const step = Math.max(1, Math.floor(document.querySelectorAll('*').length / sample));

      for (const elem of document.querySelectorAll('*')) {
        // Skip if step
        if (elem.offsetParent === null) continue; // Skip hidden elements

        const computed = window.getComputedStyle(elem);
        const elemVariables = {};

        for (let i = 0; i < computed.length; i++) {
          const prop = computed[i];
          if (prop.startsWith('--')) {
            const value = computed.getPropertyValue(prop).trim();
            if (value && !result.global[prop]) {
              elemVariables[prop] = value;
            }
          }
        }

        if (Object.keys(elemVariables).length > 0) {
          const selector = `${elem.tagName}.${elem.className}#${elem.id}`.replace(/\.$/g, '').replace(/#$/g, '');
          scopedVariables[selector] = elemVariables;
        }
      }

      result.scoped = scopedVariables;
      return result;
    });

    logger.info(`Found ${Object.keys(variables.global).length} global CSS variables`);
    return variables;
  } catch (error) {
    logger.error(`CSS variable extraction error: ${error.message}`);
    return { global: {}, scoped: {} };
  }
}

/**
 * Resolve CSS variable references
 * Handles var(--custom, fallback) syntax
 *
 * @param {object} page - Puppeteer page object
 * @param {string} cssText - CSS text with variables
 * @returns {Promise<string>} CSS with variables resolved
 */
export async function resolveCSSVariables(page, cssText) {
  try {
    const resolved = await page.evaluate((css) => {
      // Create a temporary element to evaluate variables in context
      const temp = document.createElement('div');
      document.head.appendChild(temp);
      const computed = window.getComputedStyle(temp);

      // Simple regex replacement for var() calls
      let result = css;
      const varPattern = /var\(--([a-zA-Z0-9-]+)(?:\s*,\s*([^)]+))?\)/g;

      result = result.replace(varPattern, (match, varName, fallback) => {
        const value = computed.getPropertyValue(`--${varName}`).trim();
        return value || fallback || 'initial';
      });

      document.head.removeChild(temp);
      return result;
    }, cssText);

    return resolved;
  } catch (error) {
    logger.warn(`CSS variable resolution error: ${error.message}`);
    return cssText;
  }
}

/**
 * Map variable dependencies
 * Shows which variables use other variables
 *
 * @param {object} variables - Variables object {global: {...}, scoped: {...}}
 * @returns {object} Dependency graph
 */
export function mapVariableDependencies(variables) {
  const dependencies = {};
  const varPattern = /var\(--([a-zA-Z0-9-]+)/g;

  const allVars = { ...variables.global };
  for (const scoped of Object.values(variables.scoped)) {
    Object.assign(allVars, scoped);
  }

  for (const [varName, value] of Object.entries(allVars)) {
    const deps = [];
    let match;

    while ((match = varPattern.exec(value)) !== null) {
      deps.push(match[1]);
    }

    if (deps.length > 0) {
      dependencies[varName] = deps;
    }
  }

  return dependencies;
}

/**
 * Detect theme variables (color variables with naming patterns)
 *
 * @param {object} variables - Variables object
 * @returns {object} {primary: Array, secondary: Array, neutral: Array, semantic: Array}
 */
export function detectThemeVariables(variables) {
  const theme = {
    primary: [],
    secondary: [],
    neutral: [],
    semantic: [],
    custom: [],
  };

  const allVars = { ...variables.global, ...Object.values(variables.scoped).reduce((a, b) => ({ ...a, ...b }), {}) };

  for (const [name, value] of Object.entries(allVars)) {
    const lower = name.toLowerCase();

    if (lower.includes('primary') || lower.includes('brand')) {
      theme.primary.push({ name, value });
    } else if (lower.includes('secondary')) {
      theme.secondary.push({ name, value });
    } else if (lower.includes('neutral') || lower.includes('gray') || lower.includes('grey')) {
      theme.neutral.push({ name, value });
    } else if (
      lower.includes('success') ||
      lower.includes('error') ||
      lower.includes('warning') ||
      lower.includes('info')
    ) {
      theme.semantic.push({ name, value });
    } else {
      theme.custom.push({ name, value });
    }
  }

  return theme;
}

/**
 * Generate CSS with variable declarations
 * Creates :root rules for all variables
 *
 * @param {object} variables - Variables object
 * @returns {string} CSS text with :root declarations
 */
export function generateCSSVariableDeclarations(variables) {
  let css = ':root {\n';

  for (const [name, value] of Object.entries(variables.global)) {
    css += `  ${name}: ${value};\n`;
  }

  css += '}\n\n';

  // Add scoped variables if few enough
  let scopeCount = 0;
  for (const [selector, vars] of Object.entries(variables.scoped)) {
    if (scopeCount > 10) break; // Limit to prevent massive CSS

    css += `${selector} {\n`;
    for (const [name, value] of Object.entries(vars)) {
      css += `  ${name}: ${value};\n`;
    }
    css += '}\n\n';

    scopeCount++;
  }

  return css;
}

/**
 * Replace variable usage with computed values
 * Useful for browsers that don't support CSS variables
 *
 * @param {object} page - Puppeteer page object
 * @param {string} cssText - CSS with variables
 * @returns {Promise<string>} CSS with variables replaced
 */
export async function replaceVariablesWithValues(page, cssText) {
  try {
    // Get all variable values from page
    const variables = await extractCSSVariables(page);
    const allVars = { ...variables.global };

    let result = cssText;
    const varPattern = /var\(--([a-zA-Z0-9-]+)(?:\s*,\s*([^)]+))?\)/g;

    result = result.replace(varPattern, (match, varName, fallback) => {
      const value = allVars[`--${varName}`];
      return value || fallback || 'inherit';
    });

    return result;
  } catch (error) {
    logger.warn(`Variable replacement error: ${error.message}`);
    return cssText;
  }
}

/**
 * Analyze variable usage patterns
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Usage statistics
 */
export async function analyzeVariableUsage(page) {
  try {
    const stats = await page.evaluate(() => {
      const usageCount = {};
      const varPattern = /var\(--([a-zA-Z0-9-]+)/g;

      // Scan all stylesheets
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) {
            const text = rule.cssText;
            let match;
            while ((match = varPattern.exec(text)) !== null) {
              const varName = `--${match[1]}`;
              usageCount[varName] = (usageCount[varName] || 0) + 1;
            }
          }
        } catch (e) {
          // Skip cross-origin stylesheets
        }
      }

      // Also check inline styles
      for (const elem of document.querySelectorAll('[style]')) {
        const style = elem.getAttribute('style');
        if (style) {
          let match;
          while ((match = varPattern.exec(style)) !== null) {
            const varName = `--${match[1]}`;
            usageCount[varName] = (usageCount[varName] || 0) + 1;
          }
        }
      }

      return usageCount;
    });

    const sorted = Object.entries(stats)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 20);

    logger.info(`Most used variables: ${sorted.map(([v, c]) => `${v}(${c})`).join(', ')}`);

    return {
      totalUnique: Object.keys(stats).length,
      mostUsed: sorted,
      all: stats,
    };
  } catch (error) {
    logger.warn(`Variable usage analysis error: ${error.message}`);
    return { totalUnique: 0, mostUsed: [], all: {} };
  }
}

/**
 * Detect if page uses CSS-in-JS (styled-components, emotion, etc.)
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {usesCSSinJS: boolean, library: string|null, evidence: Array}
 */
export async function detectCSSinJS(page) {
  try {
    const result = await page.evaluate(() => {
      const evidence = [];

      // Check for styled-components
      if (window.__styled_components_version__ !== undefined) {
        return { usesCSSinJS: true, library: 'styled-components', evidence: ['Found __styled_components_version__'] };
      }

      // Check for emotion
      if (window.__EMOTION_VERSION__ !== undefined) {
        return { usesCSSinJS: true, library: 'emotion', evidence: ['Found __EMOTION_VERSION__'] };
      }

      // Check for Tailwind
      if (document.documentElement.className.includes('_') || document.querySelectorAll('[class*="tw-"]').length > 100) {
        evidence.push('Found Tailwind-like class patterns');
        return { usesCSSinJS: true, library: 'tailwind', evidence };
      }

      // Check for computed style injections (common in CSS-in-JS)
      const styles = document.querySelectorAll('style[data-emotion], style[data-styled]');
      if (styles.length > 0) {
        for (const style of styles) {
          if (style.hasAttribute('data-emotion')) {
            return { usesCSSinJS: true, library: 'emotion', evidence: ['Found data-emotion attribute'] };
          }
          if (style.hasAttribute('data-styled')) {
            return { usesCSSinJS: true, library: 'styled-components', evidence: ['Found data-styled attribute'] };
          }
        }
      }

      return { usesCSSinJS: false, library: null, evidence };
    });

    return result;
  } catch (error) {
    logger.warn(`CSS-in-JS detection error: ${error.message}`);
    return { usesCSSinJS: false, library: null, evidence: [] };
  }
}

export default {
  extractCSSVariables,
  resolveCSSVariables,
  mapVariableDependencies,
  detectThemeVariables,
  generateCSSVariableDeclarations,
  replaceVariablesWithValues,
  analyzeVariableUsage,
  detectCSSinJS,
};
