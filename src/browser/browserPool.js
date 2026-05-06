import puppeteer from 'puppeteer';
import { Mutex } from 'async-mutex';

const DEFAULT_LAUNCH = {
  headless: 'new',
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--window-size=1440,900',
  ],
};

const NAV_TIMEOUT = 60000;

class BrowserPool {
  constructor({ max = 2, launch = {} } = {}) {
    this.max = max;
    this.launchOptions = {
      ...DEFAULT_LAUNCH,
      ...launch,
      args: [...DEFAULT_LAUNCH.args, ...(Array.isArray(launch.args) ? launch.args : [])],
    };
    this.mutex = new Mutex();
    this.pool = [];
    this.inUse = new Set();
    this.pendingPages = new Set();
  }

  async acquire() {
    return this.mutex.runExclusive(async () => {
      // Try to find healthy available browser
      for (const browser of this.pool) {
        try {
          if (browser?.isConnected?.() && !this.inUse.has(browser)) {
            this.inUse.add(browser);
            return browser;
          }
        } catch {
          // Stale browser, remove it
          await this._closeBrowser(browser);
        }
      }

      // Launch new browser if under limit
      if (this.pool.length < this.max) {
        try {
          const browser = await puppeteer.launch(this.launchOptions);
          browser.on('disconnected', () => {
            this.pool = this.pool.filter((b) => b !== browser);
            this.inUse.delete(browser);
            this._drainPendingPages();
          });
          this.pool.push(browser);
          this.inUse.add(browser);
          return browser;
        } catch (err) {
          throw new Error(`Failed to launch browser: ${err.message}`);
        }
      }

      // All in use, throw error (caller should retry)
      throw new Error('Browser pool exhausted; all browsers in use');
    });
  }

  release(browser) {
    this.inUse.delete(browser);
    // Prevent page-handle buildup during long sessions.
    const pages = Array.from(this.pendingPages);
    for (const page of pages) {
      try {
        if (page.browser && page.browser() === browser) {
          this.pendingPages.delete(page);
        }
      } catch {
        this.pendingPages.delete(page);
      }
    }
  }

  trackPage(page) {
    if (!page || typeof page.once !== 'function') return;
    this.pendingPages.add(page);
    page.once('close', () => this.pendingPages.delete(page));
  }

  _drainPendingPages() {
    const pages = Array.from(this.pendingPages);
    for (const page of pages) {
      try {
        page.close().catch(() => {});
      } catch {}
    }
    this.pendingPages.clear();
  }

  async _closeBrowser(browser) {
    try {
      await browser.close();
    } catch {}
    this.pool = this.pool.filter((b) => b !== browser);
  }

  async resetAll() {
    return this.mutex.runExclusive(async () => {
      this._drainPendingPages();
      const browsers = [...this.pool];
      this.pool = [];
      this.inUse.clear();
      await Promise.all(browsers.map((b) => this._closeBrowser(b)));
    });
  }

  async closeAll() {
    await this.resetAll();
  }
}

export const browserPool = new BrowserPool({ max: 2 });
export { BrowserPool };
