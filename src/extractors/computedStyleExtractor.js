// src/extractors/computedStyleExtractor.js
// Extracts computed CSS styles for elements
// Gets actual browser-computed values, not just stylesheet declarations

import * as cheerio from 'cheerio';
import { logger } from '../utils/logger.js';

/**
 * Extract computed styles for specific selectors
 * Returns real browser-computed values
 *
 * @param {object} page - Puppeteer page object
 * @param {Array<string>} selectors - CSS selectors to extract styles for
 * @returns {Promise<object>} {selector: {property: value, ...}, ...}
 */
export async function extractComputedStyles(page, selectors = []) {
  // Default selectors if none provided
  if (selectors.length === 0) {
    selectors = [
      'body',
      'header',
      'nav',
      'main',
      'footer',
      'h1',
      'h2',
      'h3',
      'p',
      'a',
      'button',
      '[class*="container"]',
      '[class*="hero"]',
      '[class*="btn"]',
      '[class*="button"]',
    ];
  }

  try {
    const styles = await page.evaluate((sels) => {
      const result = {};

      for (const selector of sels) {
        try {
          const elem = document.querySelector(selector);
          if (!elem) continue;

          const computed = window.getComputedStyle(elem);

          // Get all computed properties
          const props = {};
          const importantProps = [
            'backgroundColor',
            'color',
            'fontSize',
            'fontFamily',
            'fontWeight',
            'lineHeight',
            'padding',
            'margin',
            'border',
            'borderRadius',
            'boxShadow',
            'textAlign',
            'display',
            'position',
            'width',
            'height',
            'minHeight',
            'maxHeight',
            'opacity',
            'zIndex',
            'gap',
            'flexDirection',
            'justifyContent',
            'alignItems',
            'textDecoration',
            'textTransform',
            'letterSpacing',
            'wordSpacing',
          ];

          for (const prop of importantProps) {
            const value = computed.getPropertyValue(prop);
            if (value) {
              props[prop] = value;
            }
          }

          result[selector] = {
            found: true,
            elementCount: document.querySelectorAll(selector).length,
            tagName: elem.tagName,
            className: elem.className,
            styles: props,
          };
        } catch (e) {
          result[selector] = { found: false, error: e.message };
        }
      }

      return result;
    }, selectors);

    return styles;
  } catch (error) {
    logger.error(`Computed style extraction error: ${error.message}`);
    return {};
  }
}

/**
 * Extract color palette from page
 * Finds all unique colors actually used
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {colors: {[colorValue]: count}, prominent: Array}
 */
export async function extractColorPalette(page) {
  try {
    const palette = await page.evaluate(() => {
      const colors = {};
      const rgbRegex = /rgb\([^)]+\)/g;

      // Sample elements
      const elements = document.querySelectorAll('body *');
      const sample = Math.min(elements.length, 1000);
      const step = Math.max(1, Math.floor(elements.length / sample));

      for (let i = 0; i < elements.length; i += step) {
        const elem = elements[i];
        const computed = window.getComputedStyle(elem);

        const props = ['backgroundColor', 'color', 'borderTopColor', 'borderRightColor'];

        for (const prop of props) {
          const value = computed.getPropertyValue(prop);
          if (value && value !== 'transparent' && value !== 'rgba(0, 0, 0, 0)') {
            colors[value] = (colors[value] || 0) + 1;
          }
        }
      }

      // Sort by frequency
      const sorted = Object.entries(colors)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 20)
        .map(([color, count]) => ({ color, count }));

      return {
        totalUnique: Object.keys(colors).length,
        colors,
        prominent: sorted,
      };
    });

    logger.info(`Found ${palette.totalUnique} unique colors, ${palette.prominent.length} prominent`);
    return palette;
  } catch (error) {
    logger.warn(`Color palette extraction error: ${error.message}`);
    return { totalUnique: 0, colors: {}, prominent: [] };
  }
}

/**
 * Extract typography information
 * Font families, sizes, weights used on page
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Typography metrics
 */
export async function extractTypography(page) {
  try {
    const typography = await page.evaluate(() => {
      const fonts = {};
      const sizes = {};
      const weights = {};

      // Sample elements
      const elements = document.querySelectorAll('body *');
      const sample = Math.min(elements.length, 500);
      const step = Math.max(1, Math.floor(elements.length / sample));

      for (let i = 0; i < elements.length; i += step) {
        const elem = elements[i];
        if (elem.textContent.trim().length === 0) continue;

        const computed = window.getComputedStyle(elem);

        const fontFamily = computed.fontFamily;
        fonts[fontFamily] = (fonts[fontFamily] || 0) + 1;

        const fontSize = computed.fontSize;
        sizes[fontSize] = (sizes[fontSize] || 0) + 1;

        const fontWeight = computed.fontWeight;
        weights[fontWeight] = (weights[fontWeight] || 0) + 1;
      }

      return {
        fonts,
        sizes,
        weights,
        primaryFont: Object.entries(fonts).sort(([, a], [, b]) => b - a)[0]?.[0],
        primarySize: Object.entries(sizes).sort(([, a], [, b]) => b - a)[0]?.[0],
        primaryWeight: Object.entries(weights).sort(([, a], [, b]) => b - a)[0]?.[0],
      };
    });

    return typography;
  } catch (error) {
    logger.warn(`Typography extraction error: ${error.message}`);
    return {};
  }
}

/**
 * Extract layout properties (flexbox, grid)
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Layout information
 */
export async function extractLayoutProperties(page) {
  try {
    const layout = await page.evaluate(() => {
      const layouts = {
        flexbox: 0,
        grid: 0,
        absolute: 0,
        relative: 0,
        fixed: 0,
      };

      for (const elem of document.querySelectorAll('*')) {
        const computed = window.getComputedStyle(elem);
        const display = computed.display;
        const position = computed.position;

        if (display === 'flex') layouts.flexbox++;
        if (display === 'grid') layouts.grid++;
        if (position === 'absolute') layouts.absolute++;
        if (position === 'relative') layouts.relative++;
        if (position === 'fixed') layouts.fixed++;
      }

      return layouts;
    });

    logger.info(`Layout: flexbox=${layout.flexbox}, grid=${layout.grid}, positioned=${layout.absolute + layout.fixed}`);
    return layout;
  } catch (error) {
    logger.warn(`Layout extraction error: ${error.message}`);
    return {};
  }
}

/**
 * Extract box model (padding, margin, border) for elements
 *
 * @param {object} page - Puppeteer page object
 * @param {Array<string>} selectors - Selectors to extract box model for
 * @returns {Promise<object>} Box model info per selector
 */
export async function extractBoxModel(page, selectors = ['body', 'header', 'main', 'footer']) {
  try {
    const boxModels = await page.evaluate((sels) => {
      const result = {};

      for (const selector of sels) {
        const elem = document.querySelector(selector);
        if (!elem) continue;

        const computed = window.getComputedStyle(elem);
        const rect = elem.getBoundingClientRect();

        result[selector] = {
          padding: computed.padding,
          margin: computed.margin,
          border: computed.border,
          width: rect.width,
          height: rect.height,
          top: rect.top,
          left: rect.left,
        };
      }

      return result;
    }, selectors);

    return boxModels;
  } catch (error) {
    logger.warn(`Box model extraction error: ${error.message}`);
    return {};
  }
}

/**
 * Extract responsive breakpoints from CSS
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of breakpoints
 */
export async function extractResponsiveBreakpoints(page) {
  try {
    const breakpoints = await page.evaluate(() => {
      const bps = new Set();

      // Look for media queries in stylesheets
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) {
            if (rule.media) {
              const mediaText = rule.media.mediaText;
              // Extract pixel values from media query
              const matches = mediaText.match(/(\d+)px/g);
              if (matches) {
                matches.forEach((m) => bps.add(parseInt(m)));
              }
            }
          }
        } catch (e) {
          // Can't access cross-origin stylesheets
        }
      }

      // Common breakpoints if none found
      if (bps.size === 0) {
        [320, 480, 768, 1024, 1280, 1920].forEach((bp) => bps.add(bp));
      }

      return Array.from(bps).sort((a, b) => a - b);
    });

    logger.info(`Found ${breakpoints.length} responsive breakpoints`);
    return breakpoints;
  } catch (error) {
    logger.warn(`Breakpoint extraction error: ${error.message}`);
    return [];
  }
}

/**
 * Compare computed styles between two pages/states
 * Useful for detecting CSS changes
 *
 * @param {object} page1Styles - Styles from first page
 * @param {object} page2Styles - Styles from second page
 * @returns {object} Differences
 */
export function compareComputedStyles(page1Styles, page2Styles) {
  const differences = {};

  const allSelectors = new Set([
    ...Object.keys(page1Styles),
    ...Object.keys(page2Styles),
  ]);

  for (const selector of allSelectors) {
    const styles1 = page1Styles[selector]?.styles || {};
    const styles2 = page2Styles[selector]?.styles || {};

    const diff = {};
    const allProps = new Set([...Object.keys(styles1), ...Object.keys(styles2)]);

    for (const prop of allProps) {
      if (styles1[prop] !== styles2[prop]) {
        diff[prop] = {
          before: styles1[prop],
          after: styles2[prop],
        };
      }
    }

    if (Object.keys(diff).length > 0) {
      differences[selector] = diff;
    }
  }

  return differences;
}

/**
 * Format computed styles for CSS reconstruction
 * Converts computed styles to CSS rule format
 *
 * @param {object} styles - Computed styles object
 * @returns {string} CSS text
 */
export function formatStylesToCSS(styles) {
  let css = '';

  for (const [selector, styleObj] of Object.entries(styles)) {
    if (!styleObj.styles || typeof styleObj.styles !== 'object') continue;

    css += `/* Computed styles for: ${selector} (${styleObj.elementCount || 1} elements) */\n`;
    css += `${selector} {\n`;

    for (const [prop, value] of Object.entries(styleObj.styles)) {
      // Convert camelCase to kebab-case
      const cssProp = prop.replace(/([A-Z])/g, '-$1').toLowerCase();
      css += `  ${cssProp}: ${value};\n`;
    }

    css += '}\n\n';
  }

  return css;
}

export default {
  extractComputedStyles,
  extractColorPalette,
  extractTypography,
  extractLayoutProperties,
  extractBoxModel,
  extractResponsiveBreakpoints,
  compareComputedStyles,
  formatStylesToCSS,
};
