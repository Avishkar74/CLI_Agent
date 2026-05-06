// src/tools/assets.js - Downloads images, CSS, fonts, and other assets

import axios from 'axios';
import fs from 'fs-extra';
import path from 'path';
import { URL } from 'url';
import mime from 'mime-types';
import crypto from 'crypto';
import { resolveUrl } from './utils/url.js';
import { retryWithBackoff, RETRY_POLICIES } from './core/retryPolicy.js';
import { agentLogger } from './agentLogger.js';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://www.google.com/',
};

const OUTPUT_DIR = path.resolve(process.cwd(), 'output');

export async function download_file(url, local_path) {
  try {
    if (!url || url.startsWith('data:')) {
      return { success: false, error: 'Invalid URL (data URI or empty)' };
    }

    const absolutePath = local_path.startsWith('/')
      ? local_path
      : path.join(OUTPUT_DIR, local_path);

    if (await fs.pathExists(absolutePath)) {
      return { success: true, url, local_path: absolutePath, cached: true };
    }

    await fs.ensureDir(path.dirname(absolutePath));

    const response = await retryWithBackoff(
      async () =>
        axios({
          method: 'GET',
          url,
          responseType: 'arraybuffer',
          headers: DEFAULT_HEADERS,
          timeout: 30000,
          maxRedirects: 5,
          validateStatus: (s) => s < 400,
        }),
      {
        ...RETRY_POLICIES.network,
        onRetry: ({ attempt, nextDelayMs, error }) => {
          agentLogger.retry('Asset download retry', { url, attempt: attempt + 1, nextDelayMs: Math.round(nextDelayMs), error: error?.message });
        },
      }
    );

    const contentType = response.headers['content-type']?.split(';')[0]?.trim();
    let finalPath = absolutePath;
    if (!path.extname(absolutePath) && contentType) {
      const ext = mime.extension(contentType);
      if (ext) finalPath = `${absolutePath}.${ext}`;
    }

    await fs.writeFile(finalPath, response.data);

    return {
      success: true,
      url,
      local_path: finalPath,
      relative_path: local_path,
      size_bytes: response.data.byteLength,
      content_type: contentType,
    };
  } catch (error) {
    return { success: false, url, local_path, error: error.message };
  }
}

export async function download_assets_batch(assets, { perDomain = 4, concurrency = 8 } = {}) {
  const normalizedAssets = (Array.isArray(assets) ? assets : [])
    .map((asset) => {
      if (!asset) return null;
      if (typeof asset === 'string') {
        return { url: asset, local_path: urlToLocalPath(asset, 'assets') };
      }

      const candidateUrl = asset.url || asset.resolved || asset.href || '';
      if (!candidateUrl || typeof candidateUrl !== 'string') return null;

      return {
        url: candidateUrl,
        local_path: asset.local_path || asset.localPath || urlToLocalPath(candidateUrl, 'assets'),
      };
    })
    .filter(Boolean);

  const results = [];
  const inFlight = new Set();
  const domainCounts = new Map();
  let completed = 0;
  const total = normalizedAssets.length;
  if (total > 0) agentLogger.progressStart(total, 'assets');

  async function enqueue(task) {
    while (inFlight.size >= concurrency) {
      await Promise.race(inFlight);
    }
    const p = task().finally(() => inFlight.delete(p));
    inFlight.add(p);
    return p;
  }

  const queue = [];
  for (const asset of normalizedAssets) {
    queue.push(async () => {
      let origin = '';
      try {
        origin = new URL(asset.url).origin;
        while ((domainCounts.get(origin) || 0) >= perDomain) {
          await new Promise((r) => setTimeout(r, 50));
        }
        domainCounts.set(origin, (domainCounts.get(origin) || 0) + 1);
        const res = await download_file(asset.url, asset.local_path);
        results.push(res);
        completed += 1;
        agentLogger.progressUpdate(completed, `${completed}/${total}`);
      } catch (err) {
        results.push({ success: false, url: asset.url, local_path: asset.local_path, error: err.message });
        completed += 1;
        agentLogger.progressUpdate(completed, `${completed}/${total} (errors)`);
      } finally {
        if (origin) {
          domainCounts.set(origin, Math.max(0, (domainCounts.get(origin) || 1) - 1));
        }
      }
    });
  }

  for (const task of queue) {
    await enqueue(task);
  }
  await Promise.allSettled(inFlight);

  return {
    total: normalizedAssets.length,
    succeeded: results.filter((r) => r.success).length,
    failed: results.filter((r) => !r.success).length,
    results,
  };
}

export function extractCssUrls(cssText, baseUrl) {
  const urls = [];
  const regex = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let match;
  while ((match = regex.exec(cssText)) !== null) {
    const raw = match[2].trim();
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('#')) continue;
    const resolved = resolveUrl(raw, baseUrl);
    urls.push({ raw, resolved });
  }
  return urls;
}

export function rewriteCssUrls(cssText, replacements) {
  let result = cssText;
  for (const [rawUrl, localPath] of replacements.entries()) {
    const escaped = rawUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'g'), localPath);
  }
  return result;
}

export function urlToLocalPath(url, subdir = 'assets') {
  try {
    const normalized = normalizeAssetUrl(url);
    const parsed = new URL(normalized);
    let filename = path.basename(parsed.pathname);
    filename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');

    if (!path.extname(filename)) {
      const ext = mime.extension(
        normalized.includes('.css') ? 'text/css'
          : normalized.includes('.js') ? 'application/javascript'
          : normalized.includes('.png') ? 'image/png'
          : normalized.includes('.jpg') || normalized.includes('.jpeg') ? 'image/jpeg'
          : normalized.includes('.svg') ? 'image/svg+xml'
          : normalized.includes('.woff2') ? 'font/woff2'
          : normalized.includes('.woff') ? 'font/woff'
          : 'application/octet-stream'
      );
      if (ext) filename += `.${ext}`;
    }

    const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 8);
    filename = `${hash}_${filename}`;
    return path.join('assets', subdir, filename);
  } catch {
    const hash = crypto.createHash('sha256').update(normalizeAssetUrl(String(url))).digest('hex').slice(0, 8);
    return path.join('assets', subdir, `file_${hash}`);
  }
}

function normalizeAssetUrl(url) {
  try {
    const u = new URL(String(url || ''));
    u.search = '';
    u.hash = '';
    return u.href;
  } catch {
    return String(url || '').split('?')[0];
  }
}

export function rewriteAssetUrls(html, urlMap) {
  let result = html;
  const entries = Array.from(urlMap.entries()).sort((a, b) => b[0].length - a[0].length);
  for (const [originalUrl, localPath] of entries) {
    const escaped = originalUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'g'), localPath);
    if (originalUrl.startsWith('https://')) {
      const noProto = originalUrl.replace('https://', '//');
      const escapedNoProto = noProto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result.replace(new RegExp(escapedNoProto, 'g'), localPath);
    }
  }
  return result;
}


export async function download_images(images, outputDir = OUTPUT_DIR) {
  const downloaded = [];
  const urlMap = new Map();

  for (const img of images) {
    if (!img.url || img.url.startsWith('data:')) continue;
    const localPath = urlToLocalPath(img.url, 'images');
    const result = await download_file(img.url, localPath);
    if (result.success) {
      downloaded.push({ ...result, local_path: localPath });
      urlMap.set(img.url, localPath);
    }
  }

  return { downloaded, urlMap };
}

// simpleHash removed in favor of SHA-256
