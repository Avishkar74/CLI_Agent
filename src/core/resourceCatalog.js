// src/core/resourceCatalog.js
// Central catalog of all resources extracted from website
// Tracks images, stylesheets, scripts, fonts, and metadata

import { logger } from '../utils/logger.js';

/**
 * Catalog for managing extracted resources
 */
export class ResourceCatalog {
  constructor() {
    this.images = new Map(); // url -> {url, alt, size, format}
    this.stylesheets = new Map(); // url -> {url, size, hash}
    this.scripts = new Map(); // url -> {url, size, async, defer}
    this.fonts = new Map(); // url -> {url, format, family, weight}
    this.metadata = {
      title: '',
      description: '',
      favicon: null,
      ogImage: null,
    };
    this.inlineStyles = [];
    this.inlineScripts = [];
    this.cssVariables = {};
  }

  /**
   * Add image resource
   *
   * @param {object} image - {url, alt, width, height}
   */
  addImage(image) {
    if (!image.url) return;
    this.images.set(image.url, {
      url: image.url,
      alt: image.alt || '',
      width: image.width,
      height: image.height,
      format: this.getImageFormat(image.url),
      addedAt: Date.now(),
    });
  }

  /**
   * Add stylesheet
   *
   * @param {string} url - Stylesheet URL
   * @param {object} metadata - Additional metadata
   */
  addStylesheet(url, metadata = {}) {
    if (!url) return;
    this.stylesheets.set(url, {
      url,
      mediaType: 'text/css',
      ...metadata,
      addedAt: Date.now(),
    });
  }

  /**
   * Add script
   *
   * @param {string} url - Script URL
   * @param {object} metadata - {async, defer, type}
   */
  addScript(url, metadata = {}) {
    if (!url) return;
    this.scripts.set(url, {
      url,
      async: metadata.async || false,
      defer: metadata.defer || false,
      type: metadata.type || 'text/javascript',
      ...metadata,
      addedAt: Date.now(),
    });
  }

  /**
   * Add font resource
   *
   * @param {string} url - Font URL
   * @param {object} metadata - {family, weight, style}
   */
  addFont(url, metadata = {}) {
    if (!url) return;
    this.fonts.set(url, {
      url,
      format: this.getFontFormat(url),
      family: metadata.family,
      weight: metadata.weight || '400',
      style: metadata.style || 'normal',
      ...metadata,
      addedAt: Date.now(),
    });
  }

  /**
   * Get image format from URL
   *
   * @param {string} url - Image URL
   * @returns {string} Format (jpg, png, svg, webp, etc.)
   */
  getImageFormat(url) {
    const ext = url.split('.').pop()?.toLowerCase();
    return ext || 'unknown';
  }

  /**
   * Get font format from URL
   *
   * @param {string} url - Font URL
   * @returns {string} Format (woff2, woff, ttf, otf)
   */
  getFontFormat(url) {
    const ext = url.split('.').pop()?.toLowerCase();
    const formatMap = {
      woff2: 'woff2',
      woff: 'woff',
      ttf: 'truetype',
      otf: 'opentype',
      eot: 'embedded-opentype',
      svg: 'svg',
    };
    return formatMap[ext] || ext || 'unknown';
  }

  /**
   * Add inline CSS
   *
   * @param {string} css - CSS content
   * @param {object} metadata - Optional metadata
   */
  addInlineStyle(css, metadata = {}) {
    this.inlineStyles.push({
      content: css,
      hash: this.hashContent(css),
      length: css.length,
      ...metadata,
      addedAt: Date.now(),
    });
  }

  /**
   * Add inline JavaScript
   *
   * @param {string} js - JavaScript content
   * @param {object} metadata - Optional metadata
   */
  addInlineScript(js, metadata = {}) {
    this.inlineScripts.push({
      content: js,
      hash: this.hashContent(js),
      length: js.length,
      ...metadata,
      addedAt: Date.now(),
    });
  }

  /**
   * Simple hash for content deduplication
   *
   * @param {string} content - Content to hash
   * @returns {string} Hash
   */
  hashContent(content) {
    let hash = 0;
    for (let i = 0; i < content.length; i++) {
      const char = content.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32bit integer
    }
    return hash.toString(16);
  }

  /**
   * Set page metadata
   *
   * @param {object} data - {title, description, favicon, ogImage}
   */
  setMetadata(data) {
    this.metadata = { ...this.metadata, ...data };
  }

  /**
   * Set CSS variables
   *
   * @param {object} variables - CSS variable map
   */
  setCSSVariables(variables) {
    this.cssVariables = variables;
  }

  /**
   * Get catalog statistics
   *
   * @returns {object} Stats
   */
  getStats() {
    return {
      images: this.images.size,
      stylesheets: this.stylesheets.size,
      scripts: this.scripts.size,
      fonts: this.fonts.size,
      inlineStyles: this.inlineStyles.length,
      inlineScripts: this.inlineScripts.length,
      cssVariables: Object.keys(this.cssVariables).length,
      totalResources:
        this.images.size +
        this.stylesheets.size +
        this.scripts.size +
        this.fonts.size,
    };
  }

  /**
   * Get all resources of a type
   *
   * @param {string} type - 'images'|'stylesheets'|'scripts'|'fonts'
   * @returns {Array} Resources
   */
  getResourcesByType(type) {
    const map = {
      images: this.images,
      stylesheets: this.stylesheets,
      scripts: this.scripts,
      fonts: this.fonts,
    };

    return map[type] ? Array.from(map[type].values()) : [];
  }

  /**
   * Find duplicate resources
   *
   * @returns {object} Duplicates by type
   */
  findDuplicates() {
    const duplicates = {
      images: [],
      stylesheets: [],
      scripts: [],
      fonts: [],
    };

    // Find duplicate images
    const imageUrls = {};
    for (const [url, img] of this.images) {
      imageUrls[url] = (imageUrls[url] || 0) + 1;
    }
    duplicates.images = Object.entries(imageUrls)
      .filter(([, count]) => count > 1)
      .map(([url]) => url);

    // Similar logic for other types
    const styleUrls = {};
    for (const [url] of this.stylesheets) {
      styleUrls[url] = (styleUrls[url] || 0) + 1;
    }
    duplicates.stylesheets = Object.entries(styleUrls)
      .filter(([, count]) => count > 1)
      .map(([url]) => url);

    return duplicates;
  }

  /**
   * Generate resource manifest
   * Lists all resources for reference
   *
   * @returns {object} Manifest
   */
  getManifest() {
    return {
      metadata: this.metadata,
      resources: {
        images: Array.from(this.images.values()),
        stylesheets: Array.from(this.stylesheets.values()),
        scripts: Array.from(this.scripts.values()),
        fonts: Array.from(this.fonts.values()),
      },
      inline: {
        styles: this.inlineStyles.length,
        scripts: this.inlineScripts.length,
      },
      cssVariables: this.cssVariables,
      stats: this.getStats(),
    };
  }

  /**
   * Export to JSON
   *
   * @returns {string} JSON string
   */
  toJSON() {
    return JSON.stringify(this.getManifest(), null, 2);
  }

  /**
   * Import from JSON
   *
   * @param {string} json - JSON string
   */
  fromJSON(json) {
    try {
      const data = JSON.parse(json);

      if (data.metadata) this.setMetadata(data.metadata);

      if (data.resources?.images) {
        for (const img of data.resources.images) {
          this.addImage(img);
        }
      }

      if (data.resources?.stylesheets) {
        for (const sheet of data.resources.stylesheets) {
          this.addStylesheet(sheet.url, sheet);
        }
      }

      if (data.resources?.scripts) {
        for (const script of data.resources.scripts) {
          this.addScript(script.url, script);
        }
      }

      if (data.resources?.fonts) {
        for (const font of data.resources.fonts) {
          this.addFont(font.url, font);
        }
      }

      if (data.cssVariables) {
        this.setCSSVariables(data.cssVariables);
      }
    } catch (error) {
      logger.error(`Could not import catalog: ${error.message}`);
    }
  }

  /**
   * Find missing resources (failed downloads)
   * Compares URLs referenced in HTML vs successfully cataloged
   *
   * @param {string} html - HTML content to scan
   * @returns {Array} Missing resource URLs
   */
  findMissingResources(html) {
    const missing = [];

    // Find img src
    const imgMatches = html.match(/src=['"]([^'"]+)['"]/g) || [];
    for (const match of imgMatches) {
      const url = match.replace(/src=['"]|['"]/g, '');
      if (!this.images.has(url)) {
        missing.push({ type: 'image', url });
      }
    }

    // Find link href stylesheets
    const linkMatches = html.match(/href=['"]([^'"]+)['"]/g) || [];
    for (const match of linkMatches) {
      const url = match.replace(/href=['"]|['"]/g, '');
      if (url.includes('.css') && !this.stylesheets.has(url)) {
        missing.push({ type: 'stylesheet', url });
      }
    }

    return missing;
  }

  /**
   * Clear catalog
   */
  clear() {
    this.images.clear();
    this.stylesheets.clear();
    this.scripts.clear();
    this.fonts.clear();
    this.inlineStyles = [];
    this.inlineScripts = [];
    this.metadata = {
      title: '',
      description: '',
      favicon: null,
      ogImage: null,
    };
    this.cssVariables = {};
  }
}

/**
 * Create catalog from extracted resources
 * Convenience function
 *
 * @param {object} resources - Resources object {images, stylesheets, scripts, fonts}
 * @param {object} metadata - Page metadata
 * @returns {ResourceCatalog} Populated catalog
 */
export function createCatalogFromResources(resources, metadata = {}) {
  const catalog = new ResourceCatalog();

  if (metadata) catalog.setMetadata(metadata);

  if (resources.images) {
    for (const img of resources.images) {
      catalog.addImage(img);
    }
  }

  if (resources.stylesheets) {
    for (const sheet of resources.stylesheets) {
      catalog.addStylesheet(sheet);
    }
  }

  if (resources.scripts) {
    for (const script of resources.scripts) {
      catalog.addScript(script);
    }
  }

  if (resources.fonts) {
    for (const font of resources.fonts) {
      catalog.addFont(font);
    }
  }

  return catalog;
}

export default {
  ResourceCatalog,
  createCatalogFromResources,
};
