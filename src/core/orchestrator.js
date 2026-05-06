import { buildCloneGraph } from './taskGraph.js';
import { checkpoint } from './stateStore.js';
import { logEvent } from '../utils/logger.js';
import { agentLogger } from '../agentLogger.js';

export async function runPipeline(session, phases, context) {
  const graph = buildCloneGraph();
  const results = {};

  for (const phase of graph) {
    const runner = phases[phase];
    if (!runner) continue;
    await logEvent('INFO', 'phase_start', { phase, sessionId: session.sessionId });
    const started = Date.now();
    const result = await runner(context, results);
    results[phase] = result;
    await checkpoint(session.sessionId, phase, { url: session.url, summary: result?.summary || phase });
    await logEvent('INFO', 'phase_complete', { phase, sessionId: session.sessionId, ok: result?.success !== false });
    agentLogger.info(`Step completed in ${Date.now() - started}ms`, result?.summary || '');
  }

  return results;
}
