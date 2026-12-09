'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chatOllamaStream } = require('../src/ollama-chat');

test('Ollama streaming client parses NDJSON and forwards tokens in order', async t => {
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/api/chat');
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      assert.equal(payload.stream, true);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ model: 'test-model', message: { content: 'Hello ' }, done: false })}\n`);
      res.write(`${JSON.stringify({ model: 'test-model', message: { content: 'world.' }, done: false })}\n`);
      res.end(`${JSON.stringify({ model: 'test-model', done: true, done_reason: 'stop' })}\n`);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const tokens = [];
  const result = await chatOllamaStream({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    model: 'test-model',
    messages: [{ role: 'user', content: 'Hi' }],
    timeoutMs: 3000,
    onToken: token => tokens.push(token)
  });
  assert.deepEqual(tokens, ['Hello ', 'world.']);
  assert.equal(result.text, 'Hello world.');
  assert.equal(result.model, 'test-model');
  assert.equal(result.doneReason, 'stop');
});
