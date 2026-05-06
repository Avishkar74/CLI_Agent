// src/core/htmlReconstructor.js
// HTML reconstruction engine
// Generates clean, deterministic HTML from extracted components

import { logger } from '../utils/logger.js';

/**
 * HTML reconstructor - converts extracted data back to HTML
 */
export class HTMLReconstructor {
  constructor(extractedData = {}) {
    this.data = extractedData;
    this.html = '';
    this.metadata = extractedData.metadata || {};
    this.resources = extractedData.resources || {};
    this.styles = extractedData.styles || {};
    this.scripts = extractedData.scripts || [];
    this.dom = extractedData.dom || {};
    this.cssVariables = extractedData.cssVariables || {};
  }

  /**
   * Reconstruct complete HTML document
   *
   * @returns {string} Generated HTML
   */
  reconstructHTML() {
    this.html = '';

    this.html += this.generateDoctype();
    this.html += this.generateHTMLOpenTag();
    this.html += this.generateHead();
    this.html += this.generateBody();
    this.html += this.generateHTMLCloseTag();

    return this.html;
  }

  /**
   * Generate DOCTYPE
   *
   * @returns {string} DOCTYPE declaration
   */
  generateDoctype() {
    return '<!DOCTYPE html>\n';
  }

  /**
   * Generate opening HTML tag
   *
   * @returns {string} HTML tag
   */
  generateHTMLOpenTag() {
    const lang = this.metadata.lang || 'en';
    return `<html lang="${lang}">\n`;
  }

  /**
   * Generate closing HTML tag
   *
   * @returns {string} HTML tag
   */
  generateHTMLCloseTag() {
    return '</html>\n';
  }

  /**
   * Generate HEAD section
   *
   * @returns {string} Complete HEAD
   */
  generateHead() {
    let head = '<head>\n';

    // Meta tags
    head += '  <meta charset="UTF-8">\n';
    head += '  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n';

    // Title
    const title = this.metadata.title || 'Reconstructed Page';
    head += `  <title>${this.escapeHTML(title)}</title>\n`;

    // Meta description
    if (this.metadata.description) {
      head += `  <meta name="description" content="${this.escapeHTML(
        this.metadata.description
      )}">\n`;
    }

    // OG tags
    if (this.metadata.ogImage) {
      head += `  <meta property="og:image" content="${this.metadata.ogImage}">\n`;
    }

    // Favicon
    if (this.metadata.favicon) {
      head += `  <link rel="icon" href="${this.metadata.favicon}">\n`;
    }

    // CSS imports
    if (this.resources.stylesheets && Array.isArray(this.resources.stylesheets)) {
      for (const sheet of this.resources.stylesheets) {
        const url = typeof sheet === 'string' ? sheet : sheet.url;
        head += `  <link rel="stylesheet" href="${url}">\n`;
      }
    }

    // Google Fonts (if detected)
    if (this.metadata.googleFonts && this.metadata.googleFonts.length > 0) {
      const fontParams = this.metadata.googleFonts.join('|');
      head += `  <link rel="preconnect" href="https://fonts.googleapis.com">\n`;
      head += `  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n`;
      head += `  <link href="https://fonts.googleapis.com/css2?family=${fontParams}&display=swap" rel="stylesheet">\n`;
    }

    // CSS variables (theme)
    if (Object.keys(this.cssVariables).length > 0) {
      head += this.generateCSSVariablesStyle();
    }

    // Inline styles if present
    if (this.styles.inline) {
      head += '<style>\n';
      head += this.styles.inline;
      head += '\n</style>\n';
    }

    head += '</head>\n';
    return head;
  }

  /**
   * Generate CSS variables as style block
   *
   * @returns {string} Style block with CSS variables
   */
  generateCSSVariablesStyle() {
    let style = '<style>\n:root {\n';

    for (const [name, value] of Object.entries(this.cssVariables)) {
      style += `  ${name}: ${value};\n`;
    }

    style += '}\n</style>\n';
    return style;
  }

  /**
   * Generate BODY section
   *
   * @returns {string} Complete BODY
   */
  generateBody() {
    let body = '<body>\n';

    // Reconstruct DOM structure
    if (this.dom && this.dom.html) {
      body += this.dom.html;
    } else {
      body += this.reconstructDOMFromNodes(this.dom.nodes || []);
    }

    // Scripts
    if (this.resources.scripts && Array.isArray(this.resources.scripts)) {
      for (const script of this.resources.scripts) {
        const url = typeof script === 'string' ? script : script.url;
        const async = script.async ? ' async' : '';
        const defer = script.defer ? ' defer' : '';
        body += `  <script src="${url}"${async}${defer}><\/script>\n`;
      }
    }

    // Inline scripts if present
    if (this.scripts && this.scripts.length > 0) {
      for (const scriptContent of this.scripts) {
        body += '<script>\n';
        body += scriptContent;
        body += '\n<\/script>\n';
      }
    }

    body += '</body>\n';
    return body;
  }

  /**
   * Reconstruct DOM from node tree
   *
   * @param {Array} nodes - Node array
   * @param {number} indent - Indentation level
   * @returns {string} Generated HTML
   */
  reconstructDOMFromNodes(nodes, indent = 1) {
    let html = '';
    const indentStr = '  '.repeat(indent);

    for (const node of nodes) {
      if (node.type === 'text') {
        html += indentStr + this.escapeHTML(node.content) + '\n';
      } else if (node.type === 'element') {
        // Opening tag
        html += indentStr + `<${node.tag}`;

        // Attributes
        if (node.attributes) {
          for (const [name, value] of Object.entries(node.attributes)) {
            const escapedValue = this.escapeHTML(String(value));
            html += ` ${name}="${escapedValue}"`;
          }
        }

        if (node.selfClosing) {
          html += ' />\n';
        } else {
          html += '>\n';

          // Recursive children
          if (node.children && node.children.length > 0) {
            html += this.reconstructDOMFromNodes(node.children, indent + 1);
          }

          // Closing tag
          html += indentStr + `</${node.tag}>\n`;
        }
      }
    }

    return html;
  }

  /**
   * Generate minimum viable HTML (simplified/sanitized)
   *
   * @returns {string} Minimal HTML
   */
  generateMinimalHTML() {
    let html = '<!DOCTYPE html>\n<html>\n<head>\n';

    html += '  <meta charset="UTF-8">\n';
    html += '  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n';
    html += `  <title>${this.escapeHTML(this.metadata.title || 'Page')}</title>\n`;

    // Essential CSS only
    if (this.styles.critical) {
      html += '<style>\n' + this.styles.critical + '\n</style>\n';
    }

    html += '</head>\n<body>\n';

    // Essential content only
    if (this.dom.html) {
      html += this.dom.html;
    }

    html += '</body>\n</html>\n';

    return html;
  }

  /**
   * Generate semantic HTML structure
   * Uses better semantic elements
   *
   * @returns {string} Semantic HTML
   */
  generateSemanticHTML() {
    let html = this.generateDoctype();
    html += this.generateHTMLOpenTag();
    html += this.generateHead();

    let body = '<body>\n';

    // Header
    if (this.dom.header) {
      body += '<header>\n' + this.dom.header + '</header>\n';
    }

    // Main content
    body += '<main>\n';
    if (this.dom.html) {
      body += this.dom.html;
    }
    body += '</main>\n';

    // Footer
    if (this.dom.footer) {
      body += '<footer>\n' + this.dom.footer + '</footer>\n';
    }

    // Scripts
    if (this.resources.scripts && this.resources.scripts.length > 0) {
      for (const script of this.resources.scripts) {
        const url = typeof script === 'string' ? script : script.url;
        body += `<script src="${url}" defer><\/script>\n`;
      }
    }

    body += '</body>\n';
    html += body;
    html += this.generateHTMLCloseTag();

    return html;
  }

  /**
   * Add metadata to reconstruction
   *
   * @param {object} metadata - Metadata object
   */
  addMetadata(metadata) {
    this.metadata = { ...this.metadata, ...metadata };
  }

  /**
   * Add CSS rules
   *
   * @param {string} css - CSS content
   * @param {string} type - 'inline' or 'critical'
   */
  addStyles(css, type = 'inline') {
    if (!this.styles[type]) {
      this.styles[type] = '';
    }
    this.styles[type] += css + '\n';
  }

  /**
   * Add script
   *
   * @param {string} url - Script URL
   * @param {object} attributes - Script attributes
   */
  addScript(url, attributes = {}) {
    if (!this.resources.scripts) {
      this.resources.scripts = [];
    }
    this.resources.scripts.push({ url, ...attributes });
  }

  /**
   * Add stylesheet link
   *
   * @param {string} url - Stylesheet URL
   */
  addStylesheet(url) {
    if (!this.resources.stylesheets) {
      this.resources.stylesheets = [];
    }
    this.resources.stylesheets.push(url);
  }

  /**
   * Escape HTML special characters
   *
   * @param {string} text - Text to escape
   * @returns {string} Escaped text
   */
  escapeHTML(text) {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;',
    };
    return String(text).replace(/[&<>"']/g, (char) => map[char]);
  }

  /**
   * Validate HTML structure
   *
   * @returns {Array} Validation errors
   */
  validate() {
    const errors = [];

    // Check required elements
    if (!this.metadata.title) {
      errors.push('Missing page title');
    }

    if (!this.dom || !this.dom.html) {
      errors.push('No DOM content');
    }

    // Check for self-closing tags
    const selfClosingTags = ['meta', 'link', 'br', 'hr', 'img', 'input'];
    const domStr = this.dom.html || '';

    for (const tag of selfClosingTags) {
      const pattern = new RegExp(`<${tag}[^>]*[^/]>`, 'gi');
      if (pattern.test(domStr)) {
        errors.push(`Incorrect use of self-closing tag: ${tag}`);
      }
    }

    return errors;
  }

  /**
   * Export reconstructed data
   *
   * @returns {object} Export data
   */
  export() {
    return {
      html: this.reconstructHTML(),
      metadata: this.metadata,
      resources: this.resources,
      stats: {
        htmlSize: this.html.length,
        stylesheets: (this.resources.stylesheets || []).length,
        scripts: (this.resources.scripts || []).length,
        validationErrors: this.validate(),
      },
    };
  }
}

/**
 * Create reconstructor from extracted data
 *
 * @param {object} extractedData - Extracted page data
 * @returns {HTMLReconstructor} Reconstructor instance
 */
export function createReconstructor(extractedData) {
  return new HTMLReconstructor(extractedData);
}

/**
 * Merge multiple reconstructions
 * Combines CSS, scripts from multiple reconstructions
 *
 * @param {Array<HTMLReconstructor>} reconstructors - Multiple reconstructors
 * @returns {HTMLReconstructor} Merged reconstructor
 */
export function mergeReconstructions(reconstructors) {
  if (!reconstructors || reconstructors.length === 0) {
    return new HTMLReconstructor();
  }

  const merged = new HTMLReconstructor(reconstructors[0].export());

  for (let i = 1; i < reconstructors.length; i++) {
    const data = reconstructors[i].export();

    // Merge stylesheets
    if (data.resources.stylesheets) {
      for (const sheet of data.resources.stylesheets) {
        merged.addStylesheet(sheet);
      }
    }

    // Merge scripts
    if (data.resources.scripts) {
      for (const script of data.resources.scripts) {
        merged.addScript(script.url || script, script);
      }
    }
  }

  return merged;
}

export default {
  HTMLReconstructor,
  createReconstructor,
  mergeReconstructions,
};
