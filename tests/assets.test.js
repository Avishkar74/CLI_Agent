import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { urlToLocalPath, rewriteAssetUrls } from '../src/assets.js';

test('urlToLocalPath generates stable asset path', () => {
  const input = 'https://example.com/assets/logo.png';
  const result = urlToLocalPath(input, 'images');
  assert.ok(result.startsWith(path.join('assets', 'images')));
  assert.ok(result.endsWith('.png'));
});

test('rewriteAssetUrls replaces original URLs with local paths', () => {
  const html = '<img src="https://example.com/a.png" />';
  const urlMap = new Map([
    ['https://example.com/a.png', 'assets/images/a.png'],
  ]);
  const result = rewriteAssetUrls(html, urlMap);
  assert.equal(result.includes('assets/images/a.png'), true);
});
