// Runs both webhook examples against a stand-in for the Agent Mail API: a correctly
// signed event must produce exactly one reply, keyed on the event id; an unsigned
// one must be refused before any API call.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SECRET = 'whsec_test_secret';
const calls = [];
let api;
let apiBase;

before(async () => {
  api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({
      method: req.method,
      path: req.url,
      auth: req.headers.authorization,
      idempotencyKey: req.headers['idempotency-key'],
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null,
    });
    const data = req.method === 'GET'
      ? { id: 'msg_1', object: 'message', from: { email: 'alice@example.test', name: 'Alice' } }
      : { id: 'msg_2', object: 'message' };
    res.writeHead(req.method === 'GET' ? 200 : 202, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  apiBase = `http://127.0.0.1:${api.address().port}/api/v1`;
});

after(() => api.close());

const event = JSON.stringify({
  id: 'evt_test_1',
  type: 'inbox.message.received',
  data: { message: { id: 'msg_1', inbox_id: 'inb_1', from: { email: 'alice@example.test' } } },
});

function sign(body, secret = SECRET) {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

async function startExample(command, args, port) {
  const child = spawn(command, args, {
    env: { ...process.env, PORT: String(port), ACKUNA_API_BASE: apiBase, ACKUNA_API_KEY: 'ak_example', ACKUNA_WEBHOOK_SECRET: SECRET },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`example did not start: ${stderr}`)), 10000);
      child.stdout.on('data', (d) => {
        if (d.toString().includes('Listening')) { clearTimeout(timer); resolve(); }
      });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`example exited ${code}: ${stderr}`)); });
    });
  } catch (error) {
    child.kill();
    throw error;
  }
  return child;
}

async function post(port, body, signature) {
  const response = await fetch(`http://127.0.0.1:${port}/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(signature ? { 'X-Ackuna-Signature': signature } : {}) },
    body,
  });
  return response.status;
}

const examples = [
  ['python', 'python3', [fileURLToPath(new URL('../examples/python/reply_webhook.py', import.meta.url))], 18771],
  ['node', process.execPath, [fileURLToPath(new URL('../examples/node/reply-webhook.mjs', import.meta.url))], 18772],
];

for (const [label, command, args, port] of examples) {
  test(`${label} example: verifies the signature and replies once`, async () => {
    calls.length = 0;
    const child = await startExample(command, args, port);
    try {
      assert.equal(await post(port, event, null), 401);
      assert.equal(await post(port, event, sign(event, 'whsec_wrong')), 401);
      assert.equal(calls.length, 0, 'a refused event must not reach the API');

      assert.equal(await post(port, event, sign(event)), 204);
      assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['GET /api/v1/messages/msg_1', 'POST /api/v1/inboxes/inb_1/messages']);
      const reply = calls[1];
      assert.equal(reply.auth, 'Bearer ak_example');
      assert.equal(reply.idempotencyKey, 'evt_test_1');
      assert.equal(reply.body.reply_to_message_id, 'msg_1');
      assert.match(reply.body.text_body, /^Hi Alice,/);
    } finally {
      child.kill();
    }
  });
}
