import fs from 'fs-extra';
import path from 'path';
import { analyzeScreenshots } from './vision.js';

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 3) {
    console.error('Usage: node src/test_llava.js <original.png> <clone.png> <diff.png>');
    process.exit(2);
  }

  const [origRel, cloneRel, diffRel] = args;
  const original = path.resolve(origRel);
  const clone = path.resolve(cloneRel);
  const diff = path.resolve(diffRel);

  for (const fp of [original, clone, diff]) {
    if (!(await fs.pathExists(fp))) {
      console.error(`File not found: ${fp}`);
      process.exit(3);
    }
  }

  console.log('Vision model:', process.env.OLLAMA_VISION_MODEL || 'llava:7b');
  console.log('Calling analyzeScreenshots with:');
  console.log('  original:', original);
  console.log('  clone:   ', clone);
  console.log('  diff:    ', diff);

  const result = await analyzeScreenshots({ originalPath: original, clonePath: clone, diffPath: diff });

  console.log('\n=== Vision Result ===');
  console.log(JSON.stringify(result, null, 2));
}

main().catch(err => {
  console.error('Error running vision test:', err);
  process.exit(1);
});
