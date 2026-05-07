const fs = require('fs');
const s = fs.readFileSync('src/pipeline/pipelineRunner.js', 'utf8');
console.log('{ count:', (s.match(/{/g)||[]).length, '} count:', (s.match(/}/g)||[]).length);
console.log('( count:', (s.match(/\(/g)||[]).length, ') count:', (s.match(/\)/g)||[]).length);
console.log('backticks count:', (s.match(/`/g)||[]).length);
console.log('file length lines:', s.split('\n').length);
