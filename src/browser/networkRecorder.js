// src/browser/networkRecorder.js
// Records network requests and responses during page load
// Tracks resource sizes, timing, and dependencies

import { logger } from '../utils/logger.js';

/**
 * Network recorder that tracks all requests and responses
 */
export class NetworkRecorder {
  constructor() {
    this.requests = [];
    this.responses = new Map();
    this.timing = {};
    this.startTime = null;
  }

  /**
   * Start recording network activity
   * Must be called before page navigation
   *
   * @param {object} page - Puppeteer page object
   */
  async startRecording(page) {
    this.startTime = Date.now();
    this.requests = [];
    this.responses.clear();

    // Record request events
    page.on('request', (request) => {
      const url = request.url();
      const resourceType = request.resourceType();
      const method = request.method();

      this.requests.push({
        url,
        resourceType,
        method,
        timestamp: Date.now(),
        headers: request.headers(),
      });
    });

    // Record response events
    page.on('response', (response) => {
      const url = response.url();
      const status = response.status();
      const headers = response.headers();

      this.responses.set(url, {
        url,
        status,
        headers,
        timestamp: Date.now(),
      });
    });

    logger.info('Network recording started');
  }

  /**
   * Stop recording
   */
  stopRecording() {
    this.timing.duration = Date.now() - this.startTime;
    logger.info(`Network recording stopped (${this.requests.length} requests recorded)`);
  }

  /**
   * Get recorded requests filtered by type
   *
   * @param {string} resourceType - Filter by resource type (optional)
   * @returns {Array} Filtered requests
   */
  getRequests(resourceType = null) {
    if (!resourceType) {
      return this.requests;
    }

    return this.requests.filter((r) => r.resourceType === resourceType);
  }

  /**
   * Get recorded responses
   *
   * @returns {Array} Responses
   */
  getResponses() {
    return Array.from(this.responses.values());
  }

  /**
   * Get network statistics
   *
   * @returns {object} Statistics
   */
  getStats() {
    const stats = {
      totalRequests: this.requests.length,
      byType: {},
      byStatus: {},
      failedRequests: [],
      timing: this.timing,
    };

    for (const req of this.requests) {
      const type = req.resourceType;
      stats.byType[type] = (stats.byType[type] || 0) + 1;
    }

    for (const [url, resp] of this.responses) {
      const status = resp.status;
      stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;

      if (status >= 400) {
        stats.failedRequests.push({ url, status });
      }
    }

    return stats;
  }

  /**
   * Analyze request waterfall/dependencies
   *
   * @returns {object} Timeline analysis
   */
  analyzeTimeline() {
    if (this.requests.length === 0) return {};

    const minTime = Math.min(...this.requests.map((r) => r.timestamp));
    const maxTime = Math.max(...this.requests.map((r) => r.timestamp));

    const timeline = {
      startTime: minTime,
      endTime: maxTime,
      duration: maxTime - minTime,
      phases: {
        document: 0,
        stylesheets: 0,
        scripts: 0,
        images: 0,
        other: 0,
      },
    };

    for (const req of this.requests) {
      const relativeTime = req.timestamp - minTime;
      const type = req.resourceType;

      if (type === 'document') timeline.phases.document++;
      else if (type === 'stylesheet') timeline.phases.stylesheets++;
      else if (type === 'script') timeline.phases.scripts++;
      else if (type === 'image') timeline.phases.images++;
      else timeline.phases.other++;
    }

    return timeline;
  }

  /**
   * Get external domains contacted
   *
   * @returns {Set<string>} Domains
   */
  getExternalDomains() {
    const domains = new Set();

    for (const req of this.requests) {
      try {
        const url = new URL(req.url);
        domains.add(url.hostname);
      } catch (e) {}
    }

    return domains;
  }

  /**
   * Find blocked/failed requests
   *
   * @returns {Array} Failed requests
   */
  getFailedRequests() {
    const failed = [];

    for (const [url, resp] of this.responses) {
      if (resp.status >= 400) {
        failed.push({
          url,
          status: resp.status,
        });
      }
    }

    return failed;
  }

  /**
   * Clear recorded data
   */
  clear() {
    this.requests = [];
    this.responses.clear();
    this.timing = {};
    this.startTime = null;
  }

  /**
   * Export recording as JSON
   *
   * @returns {object} Exportable data
   */
  toJSON() {
    return {
      requests: this.requests,
      responses: Array.from(this.responses.values()),
      stats: this.getStats(),
      timeline: this.analyzeTimeline(),
      domains: Array.from(this.getExternalDomains()),
    };
  }
}

/**
 * Legacy asset collection function (kept for backward compatibility)
 * Collects resources during page load
 */
export function attachNetworkRecorder(page, collectedAssets) {
  const handler = (req) => {
    const u = req.url();
    const rt = req.resourceType();
    if (rt === 'stylesheet') collectedAssets.stylesheets.push(u);
    else if (rt === 'script') collectedAssets.scripts.push(u);
    else if (rt === 'image') collectedAssets.images.push({ url: u, alt: '' });
    else if (rt === 'font') collectedAssets.fonts.push(u);

    const blockList = ['analytics', 'gtag', 'hotjar', 'facebook', 'doubleclick'];
    if (blockList.some((b) => u.includes(b))) req.abort().catch(() => {});
    else req.continue().catch(() => {});
  };

  page.on('request', handler);
  return handler;
}

/**
 * Record network activity for a page load
 * Convenience function for simple use case
 *
 * @param {object} page - Puppeteer page object
 * @param {string} url - URL to load
 * @param {object} options - Navigation options
 * @returns {Promise<NetworkRecorder>} Recorder with results
 */
export async function recordPageLoad(
  page,
  url,
  options = {}
) {
  const recorder = new NetworkRecorder();

  await recorder.startRecording(page);

  try {
    await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 60000,
      ...options,
    });
  } finally {
    recorder.stopRecording();
  }

  const stats = recorder.getStats();
  logger.info(
    `Page loaded: ${stats.totalRequests} requests, ${stats.failedRequests.length} failed`
  );

  return recorder;
}

/**
 * Analyze network HAR (HTTP Archive) format
 * Converts recorded data to HAR format
 *
 * @param {NetworkRecorder} recorder - Recorder instance
 * @param {string} pageUrl - Main page URL
 * @returns {object} HAR format data
 */
export function convertToHAR(recorder, pageUrl) {
  const har = {
    log: {
      version: '1.2',
      creator: {
        name: 'CodingAgent NetworkRecorder',
        version: '1.0',
      },
      pages: [
        {
          id: pageUrl,
          title: pageUrl,
          startedDateTime: new Date(recorder.startTime).toISOString(),
        },
      ],
      entries: [],
    },
  };

  // Convert requests and responses to HAR entries
  for (const req of recorder.requests) {
    const resp = recorder.responses.get(req.url);

    const entry = {
      pageref: pageUrl,
      startedDateTime: new Date(req.timestamp).toISOString(),
      time: resp ? resp.timestamp - req.timestamp : 0,
      request: {
        method: req.method,
        url: req.url,
        httpVersion: 'HTTP/1.1',
        headers: Object.entries(req.headers).map(([name, value]) => ({
          name,
          value,
        })),
        queryString: [],
        cookies: [],
        headersSize: -1,
        bodySize: -1,
      },
      response: resp
        ? {
            status: resp.status,
            statusText: getStatusText(resp.status),
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(resp.headers).map(([name, value]) => ({
              name,
              value,
            })),
            cookies: [],
            content: {
              size: -1,
              compression: 0,
              mimeType: resp.headers['content-type'] || '',
            },
            redirectURL: '',
            headersSize: -1,
            bodySize: -1,
          }
        : null,
      cache: {},
      timings: {
        wait: -1,
        receive: -1,
      },
    };

    har.log.entries.push(entry);
  }

  return har;
}

/**
 * Get HTTP status text
 *
 * @param {number} status - Status code
 * @returns {string} Status text
 */
function getStatusText(status) {
  const statusTexts = {
    200: 'OK',
    201: 'Created',
    204: 'No Content',
    301: 'Moved Permanently',
    302: 'Found',
    304: 'Not Modified',
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
  };

  return statusTexts[status] || 'Unknown';
}

export default {
  NetworkRecorder,
  attachNetworkRecorder,
  recordPageLoad,
  convertToHAR,
};
