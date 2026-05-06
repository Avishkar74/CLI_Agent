// src/extractors/fontExtractor.js
// Extracts font information and builds @font-face declarations
// Handles system fonts, web fonts, and font variants

import { logger } from '../utils/logger.js';

/**
 * Extract all fonts used on page
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} {systemFonts: [], webFonts: [], fontFaces: []}
 */
export async function extractFonts(page) {
  try {
    const fonts = await page.evaluate(() => {
      const systemFonts = new Set();
      const webFonts = new Set();
      const fontFaces = new Set();

      // Sample elements to find fonts
      const sample = 500;
      const step = Math.max(1, Math.floor(document.querySelectorAll('*').length / sample));

      for (let i = 0; i < document.querySelectorAll('*').length; i += step) {
        const elem = document.querySelectorAll('*')[i];
        if (!elem.textContent || elem.textContent.trim().length === 0) continue;

        const computed = window.getComputedStyle(elem);
        const fontFamily = computed.fontFamily;

        // Check if web font or system font
        if (fontFamily.includes('http') || fontFamily.includes('url')) {
          webFonts.add(fontFamily);
        } else {
          systemFonts.add(fontFamily);
        }
      }

      // Extract @font-face rules from stylesheets
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) {
            if (rule.type === 5) { // CSSFontFaceRule
              fontFaces.add({
                fontFamily: rule.style.fontFamily,
                fontWeight: rule.style.fontWeight,
                fontStyle: rule.style.fontStyle,
                src: rule.style.src,
              });
            }
          }
        } catch (e) {
          // Can't access cross-origin stylesheets
        }
      }

      return {
        systemFonts: Array.from(systemFonts),
        webFonts: Array.from(webFonts),
        fontFaces: Array.from(fontFaces),
      };
    });

    logger.info(`Found ${fonts.systemFonts.length} system fonts, ${fonts.webFonts.length} web fonts`);
    return fonts;
  } catch (error) {
    logger.error(`Font extraction error: ${error.message}`);
    return { systemFonts: [], webFonts: [], fontFaces: [] };
  }
}

/**
 * Detect font files loaded via @font-face or link tags
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of font file URLs
 */
export async function detectFontFiles(page) {
  try {
    const fontFiles = await page.evaluate(() => {
      const files = [];

      // From link tags
      for (const link of document.querySelectorAll('link[rel*="font"], link[href*=".woff"], link[href*=".ttf"], link[href*=".otf"]')) {
        if (link.href) files.push({
          type: 'link',
          url: link.href,
          format: link.href.split('.').pop(),
        });
      }

      // From stylesheets @font-face
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) {
            if (rule.type === 5) { // @font-face
              const src = rule.style.src;
              const urlMatches = src.match(/url\(['"]?([^'"()]+)['"]?\)/g);
              if (urlMatches) {
                for (const match of urlMatches) {
                  const url = match.replace(/url\(['"]?|['"]?\)/g, '');
                  files.push({
                    type: 'fontface',
                    url,
                    format: url.split('.').pop(),
                    fontFamily: rule.style.fontFamily,
                  });
                }
              }
            }
          }
        } catch (e) {}
      }

      // From style attributes
      for (const elem of document.querySelectorAll('[style*="font"]')) {
        const style = elem.getAttribute('style');
        const urlMatches = style.match(/url\(['"]?([^'"()]+)['"]?\)/g);
        if (urlMatches) {
          for (const match of urlMatches) {
            const url = match.replace(/url\(['"]?|['"]?\)/g, '');
            files.push({
              type: 'inline',
              url,
              format: url.split('.').pop(),
            });
          }
        }
      }

      // Deduplicate
      const seen = new Set();
      return files.filter((f) => {
        if (seen.has(f.url)) return false;
        seen.add(f.url);
        return true;
      });
    });

    logger.info(`Found ${fontFiles.length} font files`);
    return fontFiles;
  } catch (error) {
    logger.warn(`Font file detection error: ${error.message}`);
    return [];
  }
}

/**
 * Detect Google Fonts usage
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of Google Font names
 */
export async function detectGoogleFonts(page) {
  try {
    const googleFonts = await page.evaluate(() => {
      const fonts = new Set();

      // Check link tags for Google Fonts
      for (const link of document.querySelectorAll('link[href*="fonts.googleapis.com"]')) {
        const href = link.href;
        // Extract font names from query params
        const match = href.match(/family=([^&]+)/);
        if (match) {
          const fontParams = decodeURIComponent(match[1]);
          const fontNames = fontParams.split('|').map((f) => f.split(':')[0]);
          fontNames.forEach((f) => fonts.add(f));
        }
      }

      // Check for preconnect hints
      for (const link of document.querySelectorAll('link[href*="fonts.gstatic.com"]')) {
        // Indicates Google Fonts usage
        fonts.add('Google Fonts');
      }

      return Array.from(fonts);
    });

    if (googleFonts.length > 0) {
      logger.info(`Detected Google Fonts: ${googleFonts.join(', ')}`);
    }

    return googleFonts;
  } catch (error) {
    logger.warn(`Google Fonts detection error: ${error.message}`);
    return [];
  }
}

/**
 * Generate @font-face CSS rules from extracted fonts
 *
 * @param {Array} fontFiles - Array of font file objects
 * @returns {string} CSS with @font-face rules
 */
export function generateFontFaceRules(fontFiles) {
  if (!Array.isArray(fontFiles) || fontFiles.length === 0) {
    return '';
  }

  let css = '/* Generated @font-face declarations */\n\n';

  // Group by font family
  const byFamily = {};
  for (const file of fontFiles) {
    const family = file.fontFamily || `'Font-${Object.keys(byFamily).length}'`;
    if (!byFamily[family]) {
      byFamily[family] = [];
    }
    byFamily[family].push(file);
  }

  for (const [family, files] of Object.entries(byFamily)) {
    css += `@font-face {\n`;
    css += `  font-family: ${family};\n`;

    // Build src declaration with all formats
    const sources = [];
    for (const file of files) {
      const format = getFormatFromExtension(file.format || file.url.split('.').pop());
      sources.push(`url('${file.url}') format('${format}')`);
    }

    css += `  src: ${sources.join(',\n       ')};\n`;

    if (files[0].fontWeight) {
      css += `  font-weight: ${files[0].fontWeight};\n`;
    }
    if (files[0].fontStyle) {
      css += `  font-style: ${files[0].fontStyle};\n`;
    }

    css += `}\n\n`;
  }

  return css;
}

/**
 * Map format to CSS font format name
 *
 * @param {string} ext - File extension
 * @returns {string} CSS format name
 */
function getFormatFromExtension(ext) {
  const formatMap = {
    woff2: 'woff2',
    woff: 'woff',
    ttf: 'truetype',
    otf: 'opentype',
    eot: 'embedded-opentype',
    svg: 'svg',
  };
  return formatMap[ext.toLowerCase()] || ext;
}

/**
 * Extract font metrics (weight, style variants)
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Font variants by family
 */
export async function extractFontVariants(page) {
  try {
    const variants = await page.evaluate(() => {
      const variantsByFamily = {};

      // Sample elements
      const sample = 500;
      const step = Math.max(1, Math.floor(document.querySelectorAll('*').length / sample));

      for (let i = 0; i < document.querySelectorAll('*').length; i += step) {
        const elem = document.querySelectorAll('*')[i];
        if (!elem.textContent || elem.textContent.trim().length === 0) continue;

        const computed = window.getComputedStyle(elem);
        const fontFamily = computed.fontFamily.split(',')[0].replace(/['"]/g, '');
        const fontWeight = computed.fontWeight;
        const fontStyle = computed.fontStyle;
        const fontSize = computed.fontSize;

        if (!variantsByFamily[fontFamily]) {
          variantsByFamily[fontFamily] = {
            weights: new Set(),
            styles: new Set(),
            sizes: new Set(),
          };
        }

        variantsByFamily[fontFamily].weights.add(fontWeight);
        variantsByFamily[fontFamily].styles.add(fontStyle);
        variantsByFamily[fontFamily].sizes.add(fontSize);
      }

      // Convert Sets to Arrays
      const result = {};
      for (const [family, data] of Object.entries(variantsByFamily)) {
        result[family] = {
          weights: Array.from(data.weights).sort(),
          styles: Array.from(data.styles),
          sizes: Array.from(data.sizes),
        };
      }

      return result;
    });

    return variants;
  } catch (error) {
    logger.warn(`Font variants extraction error: ${error.message}`);
    return {};
  }
}

/**
 * Create fallback font stack
 *
 * @param {string} primaryFont - Primary font family
 * @returns {string} Complete font stack with fallbacks
 */
export function createFontFallbackStack(primaryFont = 'system-ui') {
  const stacks = {
    serif: `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Droid Serif', Georgia, serif`,
    'sans-serif': `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif`,
    monospace: `'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace`,
    'system-ui': `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`,
  };

  if (primaryFont && stacks[primaryFont.toLowerCase()]) {
    return stacks[primaryFont.toLowerCase()];
  }

  // Generic fallback
  return `${primaryFont}, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
}

/**
 * Analyze font loading strategy (preload, preconnect, etc.)
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<object>} Font loading hints
 */
export async function analyzeFontLoadingStrategy(page) {
  try {
    const strategy = await page.evaluate(() => {
      const hints = {
        preload: [],
        preconnect: [],
        dnsPrefetch: [],
        fontDisplay: [],
      };

      // Check link hints
      for (const link of document.querySelectorAll('link')) {
        const rel = link.rel;
        if (rel.includes('preload')) {
          hints.preload.push({
            href: link.href,
            as: link.as,
          });
        } else if (rel.includes('preconnect')) {
          hints.preconnect.push(link.href);
        } else if (rel.includes('dns-prefetch')) {
          hints.dnsPrefetch.push(link.href);
        }
      }

      // Check @font-face font-display values
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) {
            if (rule.type === 5) {
              const fontDisplay = rule.style.fontDisplay;
              if (fontDisplay) {
                hints.fontDisplay.push({
                  family: rule.style.fontFamily,
                  display: fontDisplay,
                });
              }
            }
          }
        } catch (e) {}
      }

      return hints;
    });

    return strategy;
  } catch (error) {
    logger.warn(`Font loading strategy analysis error: ${error.message}`);
    return {};
  }
}

export default {
  extractFonts,
  detectFontFiles,
  detectGoogleFonts,
  generateFontFaceRules,
  extractFontVariants,
  createFontFallbackStack,
  analyzeFontLoadingStrategy,
};
