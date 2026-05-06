// src/tools/compare.js - Visual diff utilities
import fs from 'fs-extra';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

export async function compareScreenshots(originalPath, clonePath, diffPath) {
  const originalExists = await fs.pathExists(originalPath);
  const cloneExists = await fs.pathExists(clonePath);
  if (!originalExists || !cloneExists) {
    return { success: false, error: 'Missing screenshot(s)' };
  }

  const originalPng = PNG.sync.read(await fs.readFile(originalPath));
  const clonePng = PNG.sync.read(await fs.readFile(clonePath));

  let note = '';
  let workingOriginal = originalPng;
  let workingClone = clonePng;

  const targetHeight = Math.min(900, originalPng.height, clonePng.height);
  if (originalPng.width !== clonePng.width || originalPng.height !== clonePng.height || targetHeight < originalPng.height || targetHeight < clonePng.height) {
    const cropWidth = Math.min(originalPng.width, clonePng.width);
    const cropHeight = targetHeight;
    workingOriginal = cropPng(originalPng, cropWidth, cropHeight);
    workingClone = cropPng(clonePng, cropWidth, cropHeight);
    note = `Cropped to ${cropWidth}x${cropHeight} from original ${originalPng.width}x${originalPng.height}, clone ${clonePng.width}x${clonePng.height}`;
  }

  const { width, height } = workingOriginal;
  const diffPng = new PNG({ width, height });
  const diffPixels = pixelmatch(
    workingOriginal.data,
    workingClone.data,
    diffPng.data,
    width,
    height,
    { threshold: 0.1 }
  );

  const totalPixels = width * height;
  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 1;

  const similarity = computeSsimSimilarity(workingOriginal, workingClone);
  const hotspots = findDiffHotspots(diffPng, width, height);

  await fs.writeFile(diffPath, PNG.sync.write(diffPng));

  return {
    success: true,
    diff_pixels: diffPixels,
    total_pixels: totalPixels,
    diff_ratio: diffRatio,
    ssim: similarity,
    hotspots,
    note,
  };
}

function cropPng(png, width, height) {
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    const srcStart = y * png.width * 4;
    const srcEnd = srcStart + width * 4;
    const destStart = y * width * 4;
    png.data.copy(out.data, destStart, srcStart, srcEnd);
  }
  return out;
}

function computeSsimSimilarity(a, b) {
  const total = a.width * a.height;
  if (total === 0) return 0;

  // Global SSIM over luminance channel. This is stable for non-square images.
  let sumX = 0;
  let sumY = 0;
  let sumX2 = 0;
  let sumY2 = 0;
  let sumXY = 0;

  for (let i = 0; i < a.data.length; i += 4) {
    const x = 0.2126 * a.data[i] + 0.7152 * a.data[i + 1] + 0.0722 * a.data[i + 2];
    const y = 0.2126 * b.data[i] + 0.7152 * b.data[i + 1] + 0.0722 * b.data[i + 2];

    sumX += x;
    sumY += y;
    sumX2 += x * x;
    sumY2 += y * y;
    sumXY += x * y;
  }

  const meanX = sumX / total;
  const meanY = sumY / total;
  const varX = sumX2 / total - meanX * meanX;
  const varY = sumY2 / total - meanY * meanY;
  const covXY = sumXY / total - meanX * meanY;

  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const numerator = (2 * meanX * meanY + c1) * (2 * covXY + c2);
  const denominator = (meanX * meanX + meanY * meanY + c1) * (varX + varY + c2);

  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return 0;
  }

  const ssim = numerator / denominator;
  return Number(Math.max(0, Math.min(1, ssim)).toFixed(6));
}

function findDiffHotspots(diffPng, width, height) {
  const grid = [];
  const tile = 80;
  for (let y = 0; y < height; y += tile) {
    for (let x = 0; x < width; x += tile) {
      const w = Math.min(tile, width - x);
      const h = Math.min(tile, height - y);
      let diffCount = 0;
      for (let yy = y; yy < y + h; yy += 1) {
        for (let xx = x; xx < x + w; xx += 1) {
          const i = (yy * width + xx) * 4;
          if (diffPng.data[i] || diffPng.data[i + 1] || diffPng.data[i + 2]) diffCount += 1;
        }
      }
      if (diffCount > 0) grid.push({ x, y, w, h, diffCount });
    }
  }
  return grid.sort((a, b) => b.diffCount - a.diffCount).slice(0, 3);
}
