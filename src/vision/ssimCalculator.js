// src/vision/ssimCalculator.js
// Structural Similarity Index (SSIM) implementation
// Measures perceptual similarity between two images (0-1, where 1 = identical)

import { logger } from '../utils/logger.js';

/**
 * Calculate SSIM between two images
 * SSIM = Structural Similarity Index
 * Returns value 0-1 where 1 = identical, 0 = completely different
 *
 * @param {Buffer|Array} img1 - First image data (RGBA pixels)
 * @param {Buffer|Array} img2 - Second image data (RGBA pixels)
 * @param {object} options - {windowSize, k1, k2, sigmoidSlope}
 * @returns {number} SSIM value 0-1
 */
export function calculateSSIM(img1, img2, options = {}) {
  const {
    windowSize = 11,
    k1 = 0.01,
    k2 = 0.03,
    sigmoidSlope = 1.0,
    pixelDepth = 8,
  } = options;

  // Validate inputs
  if (!img1 || !img2) return 0;
  if (img1.length !== img2.length) {
    logger.warn('SSIM: Image sizes must match');
    return 0;
  }

  const numPixels = img1.length / 4; // RGBA = 4 bytes per pixel
  const width = Math.sqrt(numPixels);
  const height = width;

  if (width !== Math.floor(width)) {
    logger.warn('SSIM: Image must be square');
    return 0;
  }

  const L = (1 << pixelDepth) - 1; // Dynamic range
  const c1 = (k1 * L) ** 2;
  const c2 = (k2 * L) ** 2;

  // Extract luminance channel (grayscale)
  const lum1 = extractLuminance(img1, width, height);
  const lum2 = extractLuminance(img2, width, height);

  // Calculate SSIM at multiple windows and average
  const windowHalf = Math.floor(windowSize / 2);
  let ssimSum = 0;
  let windowCount = 0;

  for (let y = windowHalf; y < height - windowHalf; y++) {
    for (let x = windowHalf; x < width - windowHalf; x++) {
      const windowSSIM = calculateWindowSSIM(
        lum1,
        lum2,
        width,
        x,
        y,
        windowSize,
        c1,
        c2
      );

      ssimSum += windowSSIM;
      windowCount++;
    }
  }

  const meanSSIM = windowCount > 0 ? ssimSum / windowCount : 0;
  return Math.min(1, Math.max(0, meanSSIM));
}

/**
 * Extract luminance (grayscale) from RGBA image data
 *
 * @param {Buffer|Array} imageData - RGBA pixel data
 * @param {number} width - Image width
 * @param {number} height - Image height
 * @returns {Float32Array} Luminance values
 */
function extractLuminance(imageData, width, height) {
  const lum = new Float32Array(width * height);
  let pixelIndex = 0;

  for (let i = 0; i < imageData.length; i += 4) {
    const r = imageData[i];
    const g = imageData[i + 1];
    const b = imageData[i + 2];

    // ITU-R BT.709 luminance calculation
    lum[pixelIndex] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    pixelIndex++;
  }

  return lum;
}

/**
 * Calculate SSIM for a single window
 *
 * @param {Float32Array} lum1 - First image luminance
 * @param {Float32Array} lum2 - Second image luminance
 * @param {number} width - Image width
 * @param {number} centerX - Window center X
 * @param {number} centerY - Window center Y
 * @param {number} windowSize - Window size
 * @param {number} c1 - Constant 1
 * @param {number} c2 - Constant 2
 * @returns {number} Window SSIM
 */
function calculateWindowSSIM(
  lum1,
  lum2,
  width,
  centerX,
  centerY,
  windowSize,
  c1,
  c2
) {
  const windowHalf = Math.floor(windowSize / 2);

  // Calculate means
  let mean1 = 0;
  let mean2 = 0;
  const pixelCount = windowSize * windowSize;

  for (let dy = -windowHalf; dy <= windowHalf; dy++) {
    for (let dx = -windowHalf; dx <= windowHalf; dx++) {
      const idx = (centerY + dy) * width + (centerX + dx);
      mean1 += lum1[idx];
      mean2 += lum2[idx];
    }
  }

  mean1 /= pixelCount;
  mean2 /= pixelCount;

  // Calculate variances and covariance
  let var1 = 0;
  let var2 = 0;
  let covar = 0;

  for (let dy = -windowHalf; dy <= windowHalf; dy++) {
    for (let dx = -windowHalf; dx <= windowHalf; dx++) {
      const idx = (centerY + dy) * width + (centerX + dx);
      const diff1 = lum1[idx] - mean1;
      const diff2 = lum2[idx] - mean2;

      var1 += diff1 * diff1;
      var2 += diff2 * diff2;
      covar += diff1 * diff2;
    }
  }

  var1 /= pixelCount;
  var2 /= pixelCount;
  covar /= pixelCount;

  // SSIM formula
  const numerator = (2 * mean1 * mean2 + c1) * (2 * covar + c2);
  const denominator =
    (mean1 * mean1 + mean2 * mean2 + c1) *
    (var1 + var2 + c2);

  return denominator > 0 ? numerator / denominator : 1;
}

/**
 * Calculate MS-SSIM (Multi-Scale SSIM)
 * More robust perceptual similarity metric
 *
 * @param {Buffer|Array} img1 - First image
 * @param {Buffer|Array} img2 - Second image
 * @param {object} options - Configuration
 * @returns {number} MS-SSIM value 0-1
 */
export function calculateMSSSIM(img1, img2, options = {}) {
  const { scales = [1, 2, 4, 8], weights = [0.0448, 0.2856, 0.3001, 0.3693] } =
    options;

  let msSSIM = 1;

  for (let i = 0; i < scales.length; i++) {
    const ssim = calculateSSIM(img1, img2, {
      ...options,
      windowSize: 11 / scales[i],
    });
    msSSIM *= Math.pow(ssim, weights[i]);
  }

  return msSSIM;
}

/**
 * Calculate SSIM map (per-pixel SSIM values)
 * Useful for identifying problem areas
 *
 * @param {Buffer|Array} img1 - First image
 * @param {Buffer|Array} img2 - Second image
 * @param {number} width - Image width
 * @returns {Float32Array} SSIM map
 */
export function calculateSSIMMap(img1, img2, width) {
  const numPixels = img1.length / 4;
  const height = width;

  const lum1 = extractLuminance(img1, width, height);
  const lum2 = extractLuminance(img2, width, height);

  const ssimMap = new Float32Array(width * height);
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      ssimMap[y * width + x] = calculateWindowSSIM(
        lum1,
        lum2,
        width,
        x,
        y,
        3,
        c1,
        c2
      );
    }
  }

  return ssimMap;
}

/**
 * Find regions of low SSIM (difference hotspots)
 *
 * @param {Float32Array} ssimMap - SSIM map
 * @param {number} width - Image width
 * @param {number} threshold - Threshold for "different" (default 0.95)
 * @param {number} regionSize - Region clustering size (pixels)
 * @returns {Array} Array of difference regions
 */
export function findSSIMHotspots(
  ssimMap,
  width,
  threshold = 0.95,
  regionSize = 20
) {
  const height = ssimMap.length / width;
  const visited = new Set();
  const regions = [];

  for (let i = 0; i < ssimMap.length; i++) {
    if (visited.has(i) || ssimMap[i] >= threshold) continue;

    // BFS to find connected region of low SSIM
    const region = {
      startX: i % width,
      startY: Math.floor(i / width),
      pixels: [],
      avgSSIM: 0,
    };

    const queue = [i];
    let ssimSum = 0;

    while (queue.length > 0) {
      const idx = queue.shift();
      if (visited.has(idx)) continue;
      if (ssimMap[idx] >= threshold) continue;

      visited.add(idx);
      region.pixels.push(idx);
      ssimSum += ssimMap[idx];

      // Check neighbors
      const x = idx % width;
      const y = Math.floor(idx / width);

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            const nidx = ny * width + nx;
            if (!visited.has(nidx)) {
              queue.push(nidx);
            }
          }
        }
      }
    }

    region.avgSSIM = ssimSum / region.pixels.length;
    regions.push(region);
  }

  return regions;
}

/**
 * Compare two images and get detailed analysis
 * Returns comprehensive comparison results
 *
 * @param {Buffer|Array} img1 - First image
 * @param {Buffer|Array} img2 - Second image
 * @param {number} width - Image width
 * @returns {object} Comparison result
 */
export function compareImagesDetailed(img1, img2, width) {
  const ssim = calculateSSIM(img1, img2);
  const msssim = calculateMSSSIM(img1, img2);
  const ssimMap = calculateSSIMMap(img1, img2, width);
  const hotspots = findSSIMHotspots(ssimMap, width);

  return {
    ssim,
    msssim,
    similar: ssim > 0.95,
    confidence: ssim,
    hotspots,
    ssimMap,
    stats: {
      ssimMin: Math.min(...Array.from(ssimMap)),
      ssimMax: Math.max(...Array.from(ssimMap)),
      ssimMean:
        Array.from(ssimMap).reduce((a, b) => a + b, 0) / ssimMap.length,
    },
  };
}

export default {
  calculateSSIM,
  calculateMSSSIM,
  calculateSSIMMap,
  findSSIMHotspots,
  compareImagesDetailed,
};
