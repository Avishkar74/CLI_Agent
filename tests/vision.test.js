import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVisionResponse } from '../src/vision.js';

test('parseVisionResponse extracts JSON when present', () => {
  const input = '{"summary":"ok","layout":"good"}';
  const result = parseVisionResponse(input);
  assert.equal(result.summary, 'ok');
  assert.equal(result.layout, 'good');
});

test('parseVisionResponse falls back to text', () => {
  const input = 'No JSON here.';
  const result = parseVisionResponse(input);
  assert.equal(result.text, 'No JSON here.');
});
