import { parseToolCallsFromText } from '../src/toolParser.js';

const samples = [
  {
    name: 'fenced write',
    text: '```json\n{"tool":"write_file","args":{"filename":"index.html","content":"<html>OK</html>"}}\n```'
  },
  {
    name: 'inline write',
    text: 'Here is the tool call: {"tool":"write_file","args":{"filename":"index.html","content":"<html>OK</html>"}} end'
  },
  {
    name: 'malformed',
    text: '```json\n{tool:write_file,args:{filename:"index.html",content:"<html>ok</html>"}}\n```'
  },
  {
    name: 'html only',
    text: 'Here is the html: ```html\n<!DOCTYPE html><html><body>Hello</body></html>\n```'
  },
  {
    name: 'no tool',
    text: 'Just some text, no tools.'
  }
];

for (const s of samples) {
  const calls = parseToolCallsFromText(s.text, ['write_file','fetch_webpage']);
  console.log('---', s.name, '---');
  console.log('calls:', JSON.stringify(calls, null, 2));
}
