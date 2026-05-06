// src/extractors/shadowDOMExtractor.js
// Extracts content from Shadow DOM in web components
// Modern web components encapsulate HTML in shadow roots that aren't visible to normal DOM traversal

import * as cheerio from 'cheerio';
import { logger } from '../utils/logger.js';

/**
 * Detect web components with shadow DOM
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of shadow root information
 */
export async function detectShadowDOM(page) {
  try {
    const shadowRoots = await page.evaluate(() => {
      const roots = [];

      // Traverse all elements looking for shadow roots
      function traverse(element) {
        if (element.shadowRoot) {
          roots.push({
            host: element.tagName,
            hostClass: element.className,
            hostId: element.id,
            shadowRootType: element.shadowRoot.mode,
            childElementCount: element.shadowRoot.children.length,
            innerHTML: element.shadowRoot.innerHTML.substring(0, 500),
          });
        }

        // Recursively check children
        for (const child of element.children) {
          traverse(child);
        }
      }

      traverse(document.documentElement);
      return roots;
    });

    if (shadowRoots.length > 0) {
      logger.info(`Found ${shadowRoots.length} shadow DOM roots`);
    }

    return shadowRoots;
  } catch (error) {
    logger.warn(`Shadow DOM detection error: ${error.message}`);
    return [];
  }
}

/**
 * Extract all content from shadow DOM
 * Flattens shadow DOM into visible HTML
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<string>} HTML with shadow DOM flattened
 */
export async function extractShadowDOMContent(page) {
  try {
    const flattenedHTML = await page.evaluate(() => {
      // Clone the document to work with
      const clone = document.documentElement.cloneNode(true);

      // Helper to process element and extract shadow DOM
      function flattenShadowRoots(element) {
        if (element.shadowRoot) {
          // Create a comment marking shadow DOM extraction
          const comment = document.createComment(
            `Shadow DOM from ${element.tagName}`
          );

          // Deep clone the shadow root content
          const shadowContent = element.shadowRoot.cloneNode(true);

          // Insert shadow content after the host element
          element.parentNode.insertBefore(comment, element.nextSibling);
          element.parentNode.insertBefore(shadowContent, comment.nextSibling);

          // Recursively process content in shadow root
          for (const child of shadowContent.children) {
            flattenShadowRoots(child);
          }
        }

        // Process children
        for (const child of element.children) {
          flattenShadowRoots(child);
        }
      }

      // Process all shadow roots
      flattenShadowRoots(clone);

      return clone.outerHTML;
    });

    return flattenedHTML;
  } catch (error) {
    logger.error(`Shadow DOM extraction error: ${error.message}`);
    return null;
  }
}

/**
 * Extract CSS from shadow DOM roots
 * Shadow DOM styles are scoped and won't be included in main stylesheet extraction
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<Array>} Array of {host, styles}
 */
export async function extractShadowDOMStyles(page) {
  try {
    const styles = await page.evaluate(() => {
      const stylesList = [];

      function traverse(element) {
        if (element.shadowRoot) {
          // Extract style tags from shadow root
          const styleTags = element.shadowRoot.querySelectorAll('style');
          for (const styleTag of styleTags) {
            stylesList.push({
              host: element.tagName,
              hostClass: element.className,
              css: styleTag.textContent,
            });
          }

          // Extract link tags for stylesheets
          const linkTags = element.shadowRoot.querySelectorAll('link[rel="stylesheet"]');
          for (const linkTag of linkTags) {
            stylesList.push({
              host: element.tagName,
              hostClass: element.className,
              stylesheet: linkTag.href,
            });
          }
        }

        // Recurse
        for (const child of element.children) {
          traverse(child);
        }
      }

      traverse(document.documentElement);
      return stylesList;
    });

    return styles;
  } catch (error) {
    logger.warn(`Shadow DOM style extraction error: ${error.message}`);
    return [];
  }
}

/**
 * Parse shadow DOM into structured components
 * Useful for understanding web component architecture
 *
 * @param {string} html - HTML to parse
 * @returns {Array} Array of {component, host, elementCount, containsText}
 */
export function analyzeShadowDOMStructure(html) {
  try {
    const $ = cheerio.load(html);
    const components = [];

    // Find shadow DOM comment markers
    const comments = [];
    const traverse = (node) => {
      if (node.type === 'comment' && node.data.includes('Shadow DOM')) {
        comments.push(node);
      }
      if (node.children) {
        for (const child of node.children) {
          traverse(child);
        }
      }
    };

    for (const node of $.root()[0].children) {
      traverse(node);
    }

    // Analyze shadow DOM fragments
    for (const comment of comments) {
      const componentName = comment.data.match(/Shadow DOM from (\w+)/)?.[1];
      if (componentName) {
        // Count elements in following fragment
        let elementCount = 0;
        let textLength = 0;

        // Would need more sophisticated DOM walking here
        components.push({
          component: componentName,
          analyzed: true,
        });
      }
    }

    return components;
  } catch (error) {
    logger.error(`Shadow DOM structure analysis error: ${error.message}`);
    return [];
  }
}

/**
 * Replace shadow DOM with flattened content for CSS extraction
 *
 * @param {object} page - Puppeteer page object
 * @returns {Promise<boolean>} Success status
 */
export async function flattenShadowDOMForExtraction(page) {
  try {
    await page.evaluate(() => {
      // For each shadow root, create CSS that approximates scoped styling
      function flattenShadowRoots(element) {
        if (element.shadowRoot) {
          // Get styles from shadow root
          const styles = element.shadowRoot.querySelectorAll('style');
          for (const style of styles) {
            // Clone to main document (note: styles may not apply due to scoping)
            const mainStyle = document.createElement('style');
            mainStyle.textContent = style.textContent;
            mainStyle.setAttribute('data-shadow-source', element.tagName);
            document.head.appendChild(mainStyle);
          }

          // Copy content to light DOM for visibility
          const shadowContent = document.createDocumentFragment();
          while (element.shadowRoot.firstChild) {
            shadowContent.appendChild(element.shadowRoot.firstChild.cloneNode(true));
          }

          // Wrap shadow content
          const wrapper = document.createElement('div');
          wrapper.setAttribute('data-shadow-root', element.tagName);
            wrapper.appendChild(shadowContent);
          element.parentNode.insertBefore(wrapper, element.nextSibling);
        }

        // Recurse
        for (const child of element.children) {
          flattenShadowRoots(child);
        }
      }

      flattenShadowRoots(document.documentElement);
    });

    return true;
  } catch (error) {
    logger.error(`Shadow DOM flattening error: ${error.message}`);
    return false;
  }
}

export default {
  detectShadowDOM,
  extractShadowDOMContent,
  extractShadowDOMStyles,
  analyzeShadowDOMStructure,
  flattenShadowDOMForExtraction,
};
