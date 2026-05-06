import path from 'path';
import fs from 'fs-extra';
import { fetch_webpage, parse_html_section } from './fetcher.js';
import { chatStructured } from './ollama.js';
import { buildHtmlFromSections } from './template.js';
import { atomicWriteFile, safeResolveOutputPath } from './utils/fileSystem.js';
import { puppeteer_fetch } from './puppeteer.js';

export async function fetchHtml(url) {
  const rendered = await puppeteer_fetch(url);
  if (rendered?.success && rendered.html) return rendered.html;
  const fetched = await fetch_webpage(url);
  return fetched?.html || '';
}

export function parseSections(html) {
  return {
    headerText: extractSectionText(html, ['header', 'nav', '.header', '.navbar']),
    heroText: extractSectionText(html, ['.hero', '[class*="hero"]', 'section:first-of-type']),
    footerText: extractSectionText(html, ['footer', '.footer']),
  };
}

export async function generateContentWithOllama({ url, headerText, heroText, footerText, model }) {
  const response = await chatStructured(
    [{ role: 'user', content: `Produce concise content hints for a website clone. URL: ${url}\nHEADER: ${headerText}\nHERO: ${heroText}\nFOOTER: ${footerText}` }],
    {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        cta: { type: 'string' },
        footerNote: { type: 'string' },
      },
      required: [],
    },
    model
  );

  return response.success ? response.data : {};
}

export async function generateFullFilesWithOllama({ url, headerText, heroText, footerText, model }) {
  const response = await chatStructured(
    [{ role: 'user', content: `Generate a full website clone as JSON with index, styles, and script for ${url}.\nHEADER: ${headerText}\nHERO: ${heroText}\nFOOTER: ${footerText}` }],
    {
      type: 'object',
      properties: {
        index: { type: 'string' },
        styles: { type: 'string' },
        script: { type: 'string' },
      },
      required: ['index', 'styles'],
    },
    model,
    { num_predict: 4096 }
  );

  return response.success ? response.data : null;
}

export async function writeFiles(outputPath, files) {
  await fs.ensureDir(outputPath);
  const results = [];
  for (const [name, content] of Object.entries(files)) {
    const safePath = safeResolveOutputPath(outputPath, name);
    await atomicWriteFile(safePath, content, 'utf8');
    results.push({ path: safePath, size: Buffer.byteLength(content, 'utf8') });
  }
  return results;
}

export { buildHtmlFromSections };

function extractSectionText(html, selectors) {
  if (!html) return '';
  const lower = String(html);
  for (const selector of selectors) {
    const regex = new RegExp(`<(${escapeRegex(selector)})([\\s>][\\s\\S]*?)<\\/\\1>`, 'i');
    const match = lower.match(regex);
    if (match) return stripTags(match[0]).slice(0, 1000);
  }
  return stripTags(lower).slice(0, 1000);
}

function stripTags(text) {
  return String(text).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeRegex(input) {
  return String(input).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
