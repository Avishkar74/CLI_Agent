import { WebsiteClonerAgent } from '../src/agent.js';

const url = process.argv[2] || 'https://example.com';
const agent = new WebsiteClonerAgent(process.env.OLLAMA_MODEL || 'qwen2.5:7b');

console.log(`[smoke] Cloning ${url}`);
const outputPath = await agent.cloneWebsite(url);
if (!outputPath) {
  console.error('[smoke] Clone failed');
  process.exit(1);
}
console.log(`[smoke] Clone complete: ${outputPath}`);
