import test from 'node:test';
import assert from 'node:assert/strict';
import { inferNextActionFromHistory } from '../src/pipeline/pipelineRunner.js';

test('inferNextActionFromHistory returns next missing phase', () => {
  const snapshot = JSON.stringify({
    completed_actions: [{ action: 'analyze', success: true }],
    repair_count: 0,
    validation: null,
  });
  const res = inferNextActionFromHistory(snapshot);
  assert.equal(res.next_action, 'extract');
});

test('inferNextActionFromHistory picks repair for low ssim', () => {
  const snapshot = JSON.stringify({
    completed_actions: [
      { action: 'analyze', success: true },
      { action: 'extract', success: true },
      { action: 'download', success: true },
      { action: 'generate', success: true },
      { action: 'validate', success: false },
    ],
    repair_count: 1,
    validation: { ssim: 0.42 },
  });
  const res = inferNextActionFromHistory(snapshot);
  assert.equal(res.next_action, 'repair');
});

test('inferNextActionFromHistory returns done when repaired enough', () => {
  const snapshot = JSON.stringify({
    completed_actions: [
      { action: 'analyze', success: true },
      { action: 'extract', success: true },
      { action: 'download', success: true },
      { action: 'generate', success: true },
      { action: 'validate', success: true },
    ],
    repair_count: 2,
    validation: { ssim: 0.7 },
  });
  const res = inferNextActionFromHistory(snapshot);
  assert.equal(res.next_action, 'done');
});
