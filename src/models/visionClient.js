import fs from 'fs-extra';
import path from 'path';
import { chat } from './ollamaClient.js';
import { PNG } from 'pngjs';

const DEFAULT_VISION_MODEL = process.env.OLLAMA_VISION_MODEL || 'llava:7b';

export async function analyzeCroppedScreenshots({ originalPath, clonePath, diffPngPath, cropRegions }) {
  const crops = [];

  const original = PNG.sync.read(await fs.readFile(originalPath));
  const clone = PNG.sync.read(await fs.readFile(clonePath));

  for (const region of cropRegions) {
    const crop = {
      x: Math.max(0, region.x),
      y: Math.max(0, region.y),
      w: Math.max(1, region.w),
      h: Math.max(1, region.h),
    };

    const origCrop = cropPng(original, crop);
    const cloneCrop = cropPng(clone, crop);

    const origPath = `${stripExt(originalPath)}_crop_${crop.x}_${crop.y}_${crop.w}_${crop.h}.png`;
    const clonePathOut = `${stripExt(clonePath)}_crop_${crop.x}_${crop.y}_${crop.w}_${crop.h}.png`;

    await fs.writeFile(origPath, PNG.sync.write(origCrop));
    await fs.writeFile(clonePathOut, PNG.sync.write(cloneCrop));

    const [origBase64, cloneBase64] = await Promise.all([
      readImageBase64(origPath),
      readImageBase64(clonePathOut),
    ]);

    const prompt = buildVisionPrompt(`Diff region at ${crop.x},${crop.y}`);
    const response = await chat(
      [{ role: 'user', content: prompt, images: [origBase64, cloneBase64] }],
      DEFAULT_VISION_MODEL,
      { temperature: 0.2, num_predict: 1500, timeoutMs: 15000 }
    );

    crops.push({
      region: crop,
      response,
    });
  }

  if (diffPngPath) {
    await fs.ensureDir(path.dirname(diffPngPath));
  }

  return crops;
}

export async function analyzeViewport({ originalPath, clonePath }) {
  const crop = { x: 0, y: 0, w: 1440, h: 900 };
  return analyzeCroppedScreenshots({ originalPath, clonePath, cropRegions: [crop] });
}

function buildVisionPrompt(context) {
  return `You are a UI visual QA assistant. You will be given two images: ORIGINAL and CLONE.\n\nReturn a single valid JSON object ONLY that matches this schema:\n\n{\n  \"summary\": \"short overall summary (<=200 chars)\",\n  \"layout\": \"short note about layout differences or similarities\",\n  \"spacing\": \"short note about spacing/position differences\",\n  \"colors\": \"short note about color mismatches\",\n  \"typography\": \"short note about font-family/size differences\",\n  \"missing_elements\": [ { \"selector\": \"optional CSS selector or description\", \"description\": \"what's missing/incorrect\" } ],\n  \"css_fixes\": [ { \"selector\": \"css selector to change\", \"suggestion\": \"small CSS snippet or property change\" } ],\n  \"metrics\": { \"layout_similarity\": 0.0, \"color_difference\": 0.0, \"text_diff_estimate\": 0.0 },\n  \"confidence\": 0.0,\n  \"notes\": \"optional additional short notes\"\n}\n\nGuidelines:\n- Keep each text field <=200 characters.\n- Metrics are numbers between 0.0 and 1.0.\n- If you cannot analyze images, return { \"error\": \"reason\" } only.\n- Output JSON only (no markdown).\n\nContext: ${context}`;
}

function cropPng(png, crop) {
  const out = new PNG({ width: crop.w, height: crop.h });
  for (let y = 0; y < crop.h; y += 1) {
    for (let x = 0; x < crop.w; x += 1) {
      const srcX = Math.min(png.width - 1, crop.x + x);
      const srcY = Math.min(png.height - 1, crop.y + y);
      const srcIdx = (srcY * png.width + srcX) * 4;
      const destIdx = (y * crop.w + x) * 4;
      out.data[destIdx] = png.data[srcIdx];
      out.data[destIdx + 1] = png.data[srcIdx + 1];
      out.data[destIdx + 2] = png.data[srcIdx + 2];
      out.data[destIdx + 3] = png.data[srcIdx + 3];
    }
  }
  return out;
}

async function readImageBase64(filePath) {
  const buffer = await fs.readFile(filePath);
  return buffer.toString('base64');
}

function stripExt(p) {
  const ext = path.extname(p);
  return ext ? p.slice(0, -ext.length) : p;
}
