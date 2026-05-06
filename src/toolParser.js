// src/toolParser.js - Tool call parsing helpers

export function parseToolCallsFromText(text, toolNames = []) {
  if (!text) return [];
  const calls = [];
  const toolSet = new Set(toolNames);

  const candidates = [];

  const fencedPattern = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match;
  while ((match = fencedPattern.exec(text)) !== null) {
    candidates.push(match[1]);
  }

  const labeledPattern = /(TOOL_CALL|ACTION)\s*:\s*(\{[\s\S]*?\})/gi;
  while ((match = labeledPattern.exec(text)) !== null) {
    candidates.push(match[2]);
  }

  const inlineObjects = extractJsonLikeObjects(text);
  candidates.push(...inlineObjects);

  const seen = new Set();
  for (const candidate of candidates) {
    const parsed = tryParseToolCall(candidate);
    const normalized = normalizeToolCall(parsed);
    if (!normalized || !normalized.tool || !toolSet.has(normalized.tool)) continue;
    const key = JSON.stringify(normalized);
    if (!seen.has(key)) {
      calls.push(normalized);
      seen.add(key);
    }
  }

  return calls;
}

function normalizeToolCall(parsed) {
  if (!parsed) return null;
  if (parsed.tool) return parsed;
  if (parsed.step === 'TOOL' && parsed.tool_name) {
    return { tool: parsed.tool_name, args: parsed.tool_args || {} };
  }
  return null;
}

function extractJsonLikeObjects(text) {
  const results = [];
  let depth = 0;
  let start = -1;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        const chunk = text.slice(start, i + 1);
        if (chunk.includes('tool')) results.push(chunk);
        start = -1;
      }
    }
  }

  const toolIndex = text.indexOf('"tool"');
  if (toolIndex !== -1) {
    const braceIndex = text.lastIndexOf('{', toolIndex);
    if (braceIndex !== -1) {
      const partial = text.slice(braceIndex);
      if (partial.includes('tool') && !results.includes(partial)) {
        results.push(partial);
      }
    }
  }

  return results;
}

function tryParseToolCall(input) {
  if (!input) return null;
  let text = input.trim();

  const jsonStart = text.indexOf('{');
  const jsonEnd = text.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd !== -1 && jsonEnd > jsonStart) {
    text = text.slice(jsonStart, jsonEnd + 1);
  }

  const attempts = [
    text,
    normalizeJson(text),
  ];

  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {}
  }

  if (!text.trim().endsWith('}')) {
    try {
      return JSON.parse(normalizeJson(`${text}}`));
    } catch {}
  }

  return null;
}

function normalizeJson(text) {
  let fixed = text.trim();
  fixed = fixed.replace(/(\{|,)\s*([a-zA-Z_][\w-]*)\s*:/g, '$1 "$2":');
  fixed = fixed.replace(/'([^']*)'/g, '"$1"');
  fixed = fixed.replace(/"tool"\s*:\s*([a-zA-Z0-9_-]+)/g, '"tool":"$1"');
  fixed = fixed.replace(/"filename"\s*:\s*([a-zA-Z0-9_./-]+)/g, '"filename":"$1"');
  fixed = fixed.replace(/,\s*(\}|\])/g, '$1');
  return fixed;
}
