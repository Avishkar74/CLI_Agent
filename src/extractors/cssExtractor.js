import axios from 'axios';
import * as csstree from 'css-tree';
import { extractCssUrls } from '../assets.js';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

export async function getComputedStyles(page, selectors) {
  return page.evaluate((sels) => {
    const out = {};
    for (const selector of sels) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const s = window.getComputedStyle(el);
      out[selector] = {
        backgroundColor: s.backgroundColor,
        color: s.color,
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        padding: s.padding,
        margin: s.margin,
        position: s.position,
        top: s.top,
        left: s.left,
        right: s.right,
        bottom: s.bottom,
        display: s.display,
      };
    }
    const vars = {};
    const root = document.documentElement;
    const computed = window.getComputedStyle(root);
    for (const prop of computed) {
      if (prop.startsWith('--')) {
        const val = computed.getPropertyValue(prop).trim();
        if (val) vars[prop] = val;
      }
    }
    return { elements: out, variables: vars };
  }, selectors);
}

export async function downloadStylesheets(urls) {
  const results = [];
  for (const url of urls) {
    try {
      const res = await axios.get(url, { headers: DEFAULT_HEADERS, timeout: 15000 });
      results.push({ url, css: String(res.data) });
    } catch (err) {
      results.push({ url, css: '', error: err.message });
    }
  }
  return results;
}

export function parseCssVariables(cssText) {
  const vars = new Map();
  const ast = csstree.parse(cssText, { parseValue: true, parseCustomProperty: true });
  csstree.walk(ast, (node) => {
    if (node.type === 'Declaration' && node.property?.startsWith('--')) {
      const value = csstree.generate(node.value);
      vars.set(node.property, value);
    }
  });
  return vars;
}

export function resolveCssVariables(varDeclarations) {
  const resolved = new Map();
  const pending = new Map(varDeclarations);
  let changed = true;
  let iterations = 0;
  while (changed && iterations < 20) {
    changed = false;
    iterations += 1;
    for (const [name, value] of Array.from(pending.entries())) {
      const referenced = value.match(/var\(--([\w-]+)\)/g);
      if (!referenced) {
        resolved.set(name, value);
        pending.delete(name);
        changed = true;
      } else {
        const allResolved = referenced.every((ref) => {
          const refName = ref.match(/var\(--([\w-]+)\)/)[1];
          return resolved.has(`--${refName}`);
        });
        if (allResolved) {
          const resolvedValue = value.replace(/var\(--([\w-]+)\)/g, (_, n) => resolved.get(`--${n}`) || '');
          resolved.set(name, resolvedValue);
          pending.delete(name);
          changed = true;
        }
      }
    }
  }
  return resolved;
}

export function extractCssUrlsFromSheets(stylesheets) {
  const urls = [];
  for (const sheet of stylesheets) {
    const base = sheet.url;
    for (const entry of extractCssUrls(sheet.css, base)) {
      urls.push(entry);
    }
  }
  return urls;
}
