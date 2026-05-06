import test from 'node:test';
import assert from 'node:assert/strict';
import { parseToolCallsFromText } from '../src/toolParser.js';

test('parseToolCalls detects json tool blocks', () => {
  const input = '```json\n{"tool":"fetch_webpage","args":{"url":"https://example.com"}}\n```';
  const calls = parseToolCallsFromText(input, ['fetch_webpage']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'fetch_webpage');
});

test('parseToolCalls detects inline write_file', () => {
  const input = 'Call {"tool":"write_file","args":{"filename":"index.html","content":"<html/>"}} now';
  const calls = parseToolCallsFromText(input, ['write_file']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'write_file');
});

test('parseToolCalls recovers basic malformed tool call', () => {
  const input = '```json\n{tool:write_file,args:{filename:index.html,content:"<html/>"}}\n```';
  const calls = parseToolCallsFromText(input, ['write_file']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'write_file');
});

test('parseToolCalls detects TOOL step schema', () => {
  const input = '{"step":"TOOL","tool_name":"write_file","tool_args":{"filename":"index.html","content":"<html/>"}}';
  const calls = parseToolCallsFromText(input, ['write_file']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'write_file');
});
