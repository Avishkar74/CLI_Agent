import { URL } from 'url';

export function resolveUrl(href, base) {
  try {
    if (!href) return href;
    if (href.startsWith('//')) return `https:${href}`;
    if (href.startsWith('http')) return href;
    const baseUrl = typeof base === 'string' ? new URL(base) : base;
    return new URL(href, baseUrl).href;
  } catch {
    return href;
  }
}
