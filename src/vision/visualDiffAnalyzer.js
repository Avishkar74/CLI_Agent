// src/vision/visualDiffAnalyzer.js
// Visual difference detection and hotspot analysis
// Identifies areas where rendered output differs from expected

import { compareImagesDetailed, calculateSSIMMap } from './ssimCalculator.js';
import { logger } from '../utils/logger.js';

/**
 * Analyze visual differences between original and reconstructed
 */
export class VisualDiffAnalyzer {
  constructor(options = {}) {
    this.sensitivity = options.sensitivity || 0.95; // SSIM threshold
    this.regionSize = options.regionSize || 50;
    this.windowSize = options.windowSize || 11;
    this.results = null;
  }

  /**
   * Analyze two images for differences
   *
   * @param {Buffer|Array} originalImage - Original rendered image
   * @param {Buffer|Array} reconstructedImage - Reconstructed HTML render
   * @param {number} width - Image width
   * @param {number} height - Image height
   * @returns {object} Detailed diff analysis
   */
  analyze(originalImage, reconstructedImage, width, height) {
    if (!originalImage || !reconstructedImage) {
      logger.warn('VisualDiffAnalyzer: Missing image data');
      return null;
    }

    if (originalImage.length !== reconstructedImage.length) {
      logger.error('VisualDiffAnalyzer: Image sizes must match');
      return null;
    }

    try {
      const comparison = compareImagesDetailed(
        originalImage,
        reconstructedImage,
        width
      );

      const hotspots = this.detectHotspots(
        comparison.ssimMap,
        width,
        height
      );

      const pixelDifferences = this.analyzePixelDifferences(
        originalImage,
        reconstructedImage,
        width,
        height
      );

      const colorAnalysis = this.analyzeColorDifferences(
        originalImage,
        reconstructedImage,
        width,
        height
      );

      this.results = {
        ssimScore: comparison.ssim,
        msssimScore: comparison.msssim,
        isSimilar: comparison.similar,
        confidence: comparison.confidence,
        hotspots,
        pixelDifferences,
        colorAnalysis,
        report: this.generateReport(comparison, hotspots),
      };

      return this.results;
    } catch (error) {
      logger.error(`Visual diff analysis failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Detect hotspot regions (areas with high differences)
   *
   * @param {Float32Array} ssimMap - SSIM per-pixel values
   * @param {number} width - Width
   * @param {number} height - Height
   * @returns {Array} Hotspot regions
   */
  detectHotspots(ssimMap, width, height) {
    const hotspots = [];
    const threshold = this.sensitivity;
    const regionSize = this.regionSize;
    const visited = new Set();

    // Find pixels below threshold
    for (let y = 0; y < height; y += regionSize) {
      for (let x = 0; x < width; x += regionSize) {
        const startIdx = y * width + x;

        if (visited.has(startIdx)) continue;

        // Check if this region has differences
        let lowSSIMCount = 0;
        let totalSSIM = 0;

        for (let dy = 0; dy < Math.min(regionSize, height - y); dy++) {
          for (let dx = 0; dx < Math.min(regionSize, width - x); dx++) {
            const idx = (y + dy) * width + (x + dx);
            const ssim = ssimMap[idx];
            totalSSIM += ssim;

            if (ssim < threshold) lowSSIMCount++;
            visited.add(idx);
          }
        }

        const regionPixels = Math.min(regionSize, height - y) *
          Math.min(regionSize, width - x);
        const avgSSIM = totalSSIM / regionPixels;
        const diffPercentage = (lowSSIMCount / regionPixels) * 100;

        if (avgSSIM < threshold) {
          hotspots.push({
            x,
            y,
            width: Math.min(regionSize, width - x),
            height: Math.min(regionSize, height - y),
            avgSSIM,
            diffPercentage,
            severity: this.calculateSeverity(avgSSIM),
          });
        }
      }
    }

    return hotspots.sort((a, b) => a.avgSSIM - b.avgSSIM);
  }

  /**
   * Calculate severity of difference (critical/high/medium/low)
   *
   * @param {number} ssim - SSIM score
   * @returns {string} Severity level
   */
  calculateSeverity(ssim) {
    if (ssim < 0.8) return 'critical';
    if (ssim < 0.9) return 'high';
    if (ssim < 0.95) return 'medium';
    return 'low';
  }

  /**
   * Analyze per-pixel differences
   *
   * @param {Buffer|Array} img1 - Original
   * @param {Buffer|Array} img2 - Reconstructed
   * @param {number} width - Width
   * @param {number} height - Height
   * @returns {object} Pixel analysis
   */
  analyzePixelDifferences(img1, img2, width, height) {
    const analysis = {
      totalPixels: width * height,
      identicalPixels: 0,
      differingPixels: 0,
      maxDifference: 0,
      avgDifference: 0,
      differenceMap: new Uint8Array(width * height),
    };

    let diffSum = 0;

    for (let i = 0; i < img1.length; i += 4) {
      const r1 = img1[i];
      const g1 = img1[i + 1];
      const b1 = img1[i + 2];
      const a1 = img1[i + 3];

      const r2 = img2[i];
      const g2 = img2[i + 1];
      const b2 = img2[i + 2];
      const a2 = img2[i + 3];

      // Calculate color difference (CIE76)
      const deltaR = r1 - r2;
      const deltaG = g1 - g2;
      const deltaB = b1 - b2;
      const deltaA = a1 - a2;

      const diff = Math.sqrt(
        deltaR * deltaR +
          deltaG * deltaG +
          deltaB * deltaB +
          deltaA * deltaA
      );

      diffSum += diff;
      analysis.maxDifference = Math.max(analysis.maxDifference, diff);

      if (diff === 0) {
        analysis.identicalPixels++;
      } else {
        analysis.differingPixels++;
      }

      // Store difference magnitude (0-255)
      const pixelIdx = i / 4;
      analysis.differenceMap[pixelIdx] = Math.min(255, Math.round(diff));
    }

    analysis.avgDifference = diffSum / analysis.totalPixels;
    analysis.identicalPercentage =
      (analysis.identicalPixels / analysis.totalPixels) * 100;

    return analysis;
  }

  /**
   * Analyze color space differences
   *
   * @param {Buffer|Array} img1 - Original
   * @param {Buffer|Array} img2 - Reconstructed
   * @param {number} width - Width
   * @param {number} height - Height
   * @returns {object} Color analysis
   */
  analyzeColorDifferences(img1, img2, width, height) {
    const colors = {
      original: this.analyzeColorDistribution(img1),
      reconstructed: this.analyzeColorDistribution(img2),
      differences: {},
    };

    // Compare color distributions
    colors.differences.dominantColorMatch = this.compareColorPalettes(
      colors.original.dominantColors,
      colors.reconstructed.dominantColors
    );

    colors.differences.saturationDiff =
      Math.abs(colors.original.avgSaturation -
        colors.reconstructed.avgSaturation);

    colors.differences.brightnessDiff =
      Math.abs(colors.original.avgBrightness -
        colors.reconstructed.avgBrightness);

    return colors;
  }

  /**
   * Analyze color distribution in image
   *
   * @param {Buffer|Array} imageData - RGBA image data
   * @returns {object} Color analysis
   */
  analyzeColorDistribution(imageData) {
    const colorBins = new Map();
    let saturationSum = 0;
    let brightnessSum = 0;
    let pixelCount = 0;

    for (let i = 0; i < imageData.length; i += 4) {
      const r = imageData[i];
      const g = imageData[i + 1];
      const b = imageData[i + 2];

      // Skip transparent pixels
      if (imageData[i + 3] < 128) continue;

      // Quantize to 8x8x8 color cube
      const rBin = Math.floor(r / 32);
      const gBin = Math.floor(g / 32);
      const bBin = Math.floor(b / 32);
      const key = `${rBin},${gBin},${bBin}`;

      colorBins.set(key, (colorBins.get(key) || 0) + 1);

      // Calculate HSL
      const [, saturation, lightness] = rgbToHsl(r, g, b);
      saturationSum += saturation;
      brightnessSum += lightness;

      pixelCount++;
    }

    const dominantColors = Array.from(colorBins.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map((entry) => ({
        color: entry[0],
        frequency: entry[1] / pixelCount,
      }));

    return {
      colorBinCount: colorBins.size,
      dominantColors,
      avgSaturation: saturationSum / pixelCount,
      avgBrightness: brightnessSum / pixelCount,
    };
  }

  /**
   * Convert RGB to HSL
   *
   * @param {number} r - Red (0-255)
   * @param {number} g - Green (0-255)
   * @param {number} b - Blue (0-255)
   * @returns {Array} [hue, saturation, lightness] (0-1 scale)
   */
  compareColorPalettes(colors1, colors2) {
    if (!colors1 || !colors2 || colors1.length === 0 || colors2.length === 0) {
      return 0;
    }

    // Simple matching: find common colors in top 5
    const set1 = new Set(colors1.map((c) => c.color));
    const matches = colors2.filter((c) => set1.has(c.color)).length;

    return matches / Math.max(colors1.length, colors2.length);
  }

  /**
   * Generate human-readable report
   *
   * @param {object} comparison - Comparison results
   * @param {Array} hotspots - Hotspot regions
   * @returns {string} Report text
   */
  generateReport(comparison, hotspots) {
    let report = `# Visual Difference Report\n\n`;

    report += `## SSIM Scores\n`;
    report += `- SSIM: ${comparison.ssim.toFixed(4)}\n`;
    report += `- MS-SSIM: ${comparison.msssim.toFixed(4)}\n`;
    report += `- Overall Match: ${
      comparison.similar ? 'PASS (>95%)' : 'FAIL (<95%)'
    }\n\n`;

    report += `## Visual Differences\n`;
    report += `- Similar: ${comparison.similar}\n`;
    report += `- Confidence: ${(comparison.confidence * 100).toFixed(1)}%\n\n`;

    if (hotspots && hotspots.length > 0) {
      report += `## Detected Hotspots (${hotspots.length})\n`;

      for (const hotspot of hotspots.slice(0, 5)) {
        report += `- Region at (${hotspot.x}, ${hotspot.y}): `;
        report += `${hotspot.severity.toUpperCase()} `;
        report += `(SSIM: ${hotspot.avgSSIM.toFixed(3)}, `;
        report += `${hotspot.diffPercentage.toFixed(1)}% different)\n`;
      }

      if (hotspots.length > 5) {
        report += `- ... and ${hotspots.length - 5} more hotspots\n`;
      }
    } else {
      report += `## Detected Hotspots\n- No significant differences detected\n`;
    }

    return report;
  }

  /**
   * Get results from last analysis
   *
   * @returns {object} Results
   */
  getResults() {
    return this.results;
  }

  /**
   * Export results as JSON
   *
   * @returns {string} JSON string
   */
  toJSON() {
    return JSON.stringify(this.results, null, 2);
  }
}

/**
 * Helper to convert RGB to HSL
 *
 * @param {number} r - Red
 * @param {number} g - Green
 * @param {number} b - Blue
 * @returns {Array} [hue, saturation, lightness]
 */
function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h;
  let s;
  const l = (max + min) / 2;

  if (max === min) {
    h = s = 0;
  } else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        break;
      case g:
        h = ((b - r) / d + 2) / 6;
        break;
      case b:
        h = ((r - g) / d + 4) / 6;
        break;
    }
  }

  return [h, s, l];
}

export default {
  VisualDiffAnalyzer,
  rgbToHsl,
};
