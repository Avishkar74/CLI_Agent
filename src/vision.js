// src/vision.js - Vision model integration (LLaVA via Ollama)
import fs from 'fs-extra';
import { analyzeCroppedScreenshots, analyzeViewport } from './models/visionClient.js';
import { PNG } from 'pngjs';

export async function analyzeScreenshots({ originalPath, clonePath, diffPath }) {
  try {
    const diffPng = diffPath ? PNG.sync.read(await fs.readFile(diffPath)) : null;
    const hotspots = diffPng ? findDiffHotspots(diffPng, { minArea: 100, maxRegions: 5 }) : [];

    const viewportResults = await analyzeViewport({ originalPath, clonePath });
    const hotspotResults = hotspots.length
      ? await analyzeCroppedScreenshots({ originalPath, clonePath, diffPngPath: diffPath, cropRegions: hotspots })
      : [];

    return {
      success: true,
      viewport: viewportResults.map((r) => normalizeVisionResponse(r.response?.content || '')),
      hotspots: hotspotResults.map((r) => ({
        region: r.region,
        result: normalizeVisionResponse(r.response?.content || ''),
      })),
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export function normalizeVisionResponse(text) {
  if (!text) return { text: '' };
  const trimmed = text.trim();
  try {
    const jsonStart = trimmed.indexOf('{');
    const jsonEnd = trimmed.lastIndexOf('}');
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      const jsonText = trimmed.slice(jsonStart, jsonEnd + 1);
      const parsed = JSON.parse(jsonText);
      return { ...parsed, text: trimmed };
    }
  } catch {}
  return { text: trimmed };
}

export function parseVisionResponse(text) {
  return normalizeVisionResponse(text);
}

function findDiffHotspots(diffPng, { minArea = 100, maxRegions = 5 } = {}) {
  const width = diffPng.width;
  const height = diffPng.height;
  const visited = new Uint8Array(width * height);
  const regions = [];

  function idx(x, y) {
    return y * width + x;
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = idx(x, y);
      if (visited[i]) continue;
      const offset = i * 4;
      const r = diffPng.data[offset];
      const g = diffPng.data[offset + 1];
      const b = diffPng.data[offset + 2];
      const isDiff = r > 100 && g < 80 && b < 80;
      if (!isDiff) {
        visited[i] = 1;
        continue;
      }

      const stack = [[x, y]];
      let minX = x;
      let minY = y;
      let maxX = x;
      let maxY = y;
      let area = 0;

      while (stack.length) {
        const [cx, cy] = stack.pop();
        const ci = idx(cx, cy);
        if (visited[ci]) continue;
        visited[ci] = 1;
        const co = ci * 4;
        const cr = diffPng.data[co];
        const cg = diffPng.data[co + 1];
        const cb = diffPng.data[co + 2];
        const cIsDiff = cr > 100 && cg < 80 && cb < 80;
        if (!cIsDiff) continue;
        area += 1;
        minX = Math.min(minX, cx);
        minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx);
        maxY = Math.max(maxY, cy);

        if (cx > 0) stack.push([cx - 1, cy]);
        if (cx < width - 1) stack.push([cx + 1, cy]);
        if (cy > 0) stack.push([cx, cy - 1]);
        if (cy < height - 1) stack.push([cx, cy + 1]);
      }

      if (area >= minArea) {
        regions.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 });
      }
    }
  }

  return regions.sort((a, b) => (b.w * b.h) - (a.w * a.h)).slice(0, maxRegions);
}
