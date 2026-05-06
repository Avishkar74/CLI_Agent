import { LRUCache } from 'lru-cache';

export function createHtmlCache({ maxEntries = 50, maxSize = 50 * 1024 * 1024 } = {}) {
  return new LRUCache({
    max: maxEntries,
    maxSize,
    sizeCalculation: (value) => (typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0),
  });
}
