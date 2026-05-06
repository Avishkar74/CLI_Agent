import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import path from 'path';
import { PNG } from 'pngjs';
import { compareScreenshots } from '../src/compare.js';

const TMP_DIR = path.resolve(process.cwd(), 'tests', 'tmp');

function writePng(filePath, color) {
  const png = new PNG({ width: 2, height: 2 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = color[0];
    png.data[i + 1] = color[1];
    png.data[i + 2] = color[2];
    png.data[i + 3] = 255;
  }
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

test('compareScreenshots returns zero diff for identical images', async () => {
  await fs.ensureDir(TMP_DIR);
  const original = path.join(TMP_DIR, 'original.png');
  const clone = path.join(TMP_DIR, 'clone.png');
  const diff = path.join(TMP_DIR, 'diff.png');

  writePng(original, [10, 20, 30]);
  writePng(clone, [10, 20, 30]);

  const result = await compareScreenshots(original, clone, diff);
  assert.equal(result.success, true);
  assert.equal(result.diff_ratio, 0);
});

test('compareScreenshots detects differences', async () => {
  await fs.ensureDir(TMP_DIR);
  const original = path.join(TMP_DIR, 'original2.png');
  const clone = path.join(TMP_DIR, 'clone2.png');
  const diff = path.join(TMP_DIR, 'diff2.png');

  writePng(original, [0, 0, 0]);
  writePng(clone, [255, 255, 255]);

  const result = await compareScreenshots(original, clone, diff);
  assert.equal(result.success, true);
  assert.ok(result.diff_ratio > 0);
});
