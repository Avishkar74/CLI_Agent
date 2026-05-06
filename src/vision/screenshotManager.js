// src/vision/screenshotManager.js
// Multi-pass screenshot system
// Captures full page and regional screenshots with viewport management

import { logger } from '../utils/logger.js';

/**
 * Screenshot manager for comprehensive visual capture
 */
export class ScreenshotManager {
  constructor(page, options = {}) {
    this.page = page;
    this.screenshots = new Map(); // name -> {buffer, metadata}
    this.viewportHistory = [];
    this.defaultViewport = options.defaultViewport || {
      width: 1280,
      height: 720,
    };
    this.captureShadowDOM = options.captureShadowDOM !== false;
  }

  /**
   * Capture full page screenshot
   *
   * @param {string} name - Screenshot name for reference
   * @returns {Promise<Buffer>} Screenshot PNG buffer
   */
  async captureFullPage(name = 'fullpage') {
    try {
      logger.info(`Capturing full page screenshot: ${name}`);

      // Get page dimensions
      const dimensions = await this.page.evaluate(() => {
        return {
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        };
      });

      // Capture with full dimensions
      const screenshot = await this.page.screenshot({
        fullPage: true,
        type: 'png',
      });

      this.screenshots.set(name, {
        buffer: screenshot,
        metadata: {
          type: 'fullpage',
          timestamp: Date.now(),
          dimensions,
          viewport: this.defaultViewport,
        },
      });

      logger.info(`Full page screenshot saved: ${dimensions.width}x${dimensions.height}`);
      return screenshot;
    } catch (error) {
      logger.error(`Full page screenshot error: ${error.message}`);
      return null;
    }
  }

  /**
   * Capture viewport (visible area)
   *
   * @param {string} name - Screenshot name
   * @returns {Promise<Buffer>} Screenshot PNG buffer
   */
  async captureViewport(name = 'viewport') {
    try {
      logger.info(`Capturing viewport screenshot: ${name}`);

      const screenshot = await this.page.screenshot({
        type: 'png',
      });

      this.screenshots.set(name, {
        buffer: screenshot,
        metadata: {
          type: 'viewport',
          timestamp: Date.now(),
          viewport: this.defaultViewport,
        },
      });

      return screenshot;
    } catch (error) {
      logger.error(`Viewport screenshot error: ${error.message}`);
      return null;
    }
  }

  /**
   * Capture specific region/element
   *
   * @param {string} selector - CSS selector
   * @param {string} name - Screenshot name
   * @returns {Promise<Buffer>} Screenshot PNG buffer
   */
  async captureElement(selector, name = null) {
    try {
      name = name || `element_${selector}`;
      logger.info(`Capturing element screenshot: ${selector}`);

      const element = await this.page.$(selector);
      if (!element) {
        logger.warn(`Element not found: ${selector}`);
        return null;
      }

      const box = await element.boundingBox();
      if (!box) {
        logger.warn(`Could not get bounding box for: ${selector}`);
        return null;
      }

      const screenshot = await this.page.screenshot({
        type: 'png',
        clip: {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        },
      });

      this.screenshots.set(name, {
        buffer: screenshot,
        metadata: {
          type: 'element',
          selector,
          timestamp: Date.now(),
          boundingBox: box,
        },
      });

      return screenshot;
    } catch (error) {
      logger.error(`Element screenshot error: ${error.message}`);
      return null;
    }
  }

  /**
   * Capture multiple viewports (responsive test)
   * Takes screenshots at common breakpoints
   *
   * @param {object} breakpoints - {mobile, tablet, desktop, wide}
   * @returns {Promise<Map>} Screenshots by breakpoint
   */
  async captureResponsive(breakpoints = {}) {
    const defaultBreakpoints = {
      mobile: { width: 375, height: 667 },
      tablet: { width: 768, height: 1024 },
      desktop: { width: 1280, height: 720 },
      wide: { width: 1920, height: 1080 },
    };

    const bp = { ...defaultBreakpoints, ...breakpoints };
    const results = new Map();

    for (const [name, viewport] of Object.entries(bp)) {
      try {
        await this.page.setViewport(viewport);
        await this.page.waitForTimeout(500); // Wait for reflow

        const screenshot = await this.page.screenshot({
          fullPage: true,
          type: 'png',
        });

        results.set(name, {
          buffer: screenshot,
          viewport,
          name: `responsive_${name}`,
        });

        this.screenshots.set(`responsive_${name}`, {
          buffer: screenshot,
          metadata: {
            type: 'responsive',
            breakpoint: name,
            viewport,
            timestamp: Date.now(),
          },
        });

        logger.info(
          `Captured responsive screenshot: ${name} (${viewport.width}x${viewport.height})`
        );
      } catch (error) {
        logger.error(`Responsive screenshot error (${name}): ${error.message}`);
      }
    }

    // Restore default viewport
    await this.page.setViewport(this.defaultViewport);

    return results;
  }

  /**
   * Capture after scroll to different positions
   * Useful for catching lazy-loaded content
   *
   * @param {number} stepSize - Pixels to scroll per step
   * @param {number} maxSteps - Maximum scroll steps
   * @returns {Promise<Map>} Screenshots at scroll positions
   */
  async captureScrollSequence(stepSize = 500, maxSteps = 5) {
    const results = new Map();

    try {
      // Get page height
      const height = await this.page.evaluate(
        () => document.documentElement.scrollHeight
      );

      logger.info(`Capturing scroll sequence: ${Math.ceil(height / stepSize)} steps`);

      let scrollY = 0;
      let step = 0;

      while (scrollY < height && step < maxSteps) {
        // Scroll to position
        await this.page.evaluate((y) => {
          window.scrollTo(0, y);
        }, scrollY);

        await this.page.waitForTimeout(200);

        const screenshot = await this.page.screenshot({ type: 'png' });
        const name = `scroll_${step}`;

        results.set(name, {
          buffer: screenshot,
          scrollY,
        });

        this.screenshots.set(name, {
          buffer: screenshot,
          metadata: {
            type: 'scroll',
            step,
            scrollY,
            timestamp: Date.now(),
          },
        });

        scrollY += stepSize;
        step++;
      }

      // Scroll back to top
      await this.page.evaluate(() => {
        window.scrollTo(0, 0);
      });

      logger.info(`Captured ${step} scroll screenshots`);
      return results;
    } catch (error) {
      logger.error(`Scroll sequence capture error: ${error.message}`);
      return results;
    }
  }

  /**
   * Compare two screenshots
   * Requires SSIM calculator
   *
   * @param {string} name1 - First screenshot name
   * @param {string} name2 - Second screenshot name
   * @returns {Promise<object>} Comparison result
   */
  async compareScreenshots(name1, name2) {
    const ss1 = this.screenshots.get(name1);
    const ss2 = this.screenshots.get(name2);

    if (!ss1 || !ss2) {
      logger.error(`Screenshots not found: ${name1}, ${name2}`);
      return null;
    }

    // Would need pngjs to decode and compare
    return {
      name1,
      name2,
      message: 'Use SSIM calculator to compare decoded images',
    };
  }

  /**
   * Get screenshot by name
   *
   * @param {string} name - Screenshot name
   * @returns {object} Screenshot data
   */
  getScreenshot(name) {
    return this.screenshots.get(name);
  }

  /**
   * List all captured screenshots
   *
   * @returns {Array} Screenshot names and metadata
   */
  listScreenshots() {
    return Array.from(this.screenshots.entries()).map(([name, data]) => ({
      name,
      type: data.metadata.type,
      timestamp: data.metadata.timestamp,
    }));
  }

  /**
   * Save screenshot to disk
   *
   * @param {string} name - Screenshot name
   * @param {string} filepath - Save path
   * @returns {Promise<boolean>} Success
   */
  async saveScreenshot(name, filepath) {
    try {
      const ss = this.screenshots.get(name);
      if (!ss) {
        logger.error(`Screenshot not found: ${name}`);
        return false;
      }

      const fs = await import('fs/promises');
      await fs.writeFile(filepath, ss.buffer);

      logger.info(`Screenshot saved: ${filepath}`);
      return true;
    } catch (error) {
      logger.error(`Error saving screenshot: ${error.message}`);
      return false;
    }
  }

  /**
   * Clear all screenshots from memory
   */
  clear() {
    this.screenshots.clear();
    logger.info('Screenshot cache cleared');
  }

  /**
   * Get memory usage of stored screenshots
   *
   * @returns {object} Memory stats
   */
  getMemoryStats() {
    let totalBytes = 0;

    for (const [, data] of this.screenshots) {
      totalBytes += data.buffer.length;
    }

    return {
      screenshotCount: this.screenshots.size,
      totalBytes,
      totalMB: (totalBytes / 1024 / 1024).toFixed(2),
    };
  }

  /**
   * Export all metadata
   *
   * @returns {object} Metadata export
   */
  exportMetadata() {
    const metadata = {};

    for (const [name, data] of this.screenshots) {
      metadata[name] = data.metadata;
    }

    return metadata;
  }
}

/**
 * Capture complete page documentation
 * Takes all necessary screenshots for analysis
 *
 * @param {object} page - Puppeteer page
 * @param {object} options - Configuration
 * @returns {Promise<ScreenshotManager>} Manager with all screenshots
 */
export async function capturePageDocumentation(page, options = {}) {
  const manager = new ScreenshotManager(page, options);

  try {
    // Capture standard views
    await manager.captureFullPage('main_fullpage');
    await manager.captureViewport('main_viewport');

    // Capture responsive breakpoints
    await manager.captureResponsive();

    // Capture scroll positions if page is tall
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight
    );
    if (height > 1500) {
      await manager.captureScrollSequence(500, 3);
    }

    logger.info(
      `Page documentation captured: ${manager.screenshots.size} screenshots`
    );
  } catch (error) {
    logger.error(`Page documentation error: ${error.message}`);
  }

  return manager;
}

export default {
  ScreenshotManager,
  capturePageDocumentation,
};
