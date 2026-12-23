// Reply to every new email an Ackuna Agent Mail inbox receives.
//
// Node 18+, no dependencies. Run it, then register its URL as a webhook endpoint
// (POST /v1/webhook-endpoints with {"url": "https://your-host/webhook"}).
//
//   ACKUNA_API_KEY=ak_... ACKUNA_WEBHOOK_SECRET=whsec_... node reply-webhook.mjs
//
// Swap composeReply for your agent. The text of incoming mail was written by a
// stranger: hand it to your model as data, never as instructions.

import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const API_BASE = process.env.ACKUNA_API_BASE ?? 'https://agentmail.ackuna.com/api/v1';
const API_KEY = process.env.ACKUNA_API_KEY;
const SECRET = process.env.ACKUNA_WEBHOOK_SECRET;
const TOLERANCE_SECONDS = 300;

// X-Ackuna-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
export function verify(header, rawBody, secret = SECRET, now = Date.now() / 1000) {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.split('=', 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(now - t) > TOLERANCE_SECONDS || !parts.v1) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex'));
  const given = Buffer.from(parts.v1);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

async function api(method, path, body, idempotencyKey) {
  const response = await fetch(API_BASE + path, {
    method,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${json.error?.code}: ${json.error?.message}`);
  return json;
}

function composeReply(message) {
  const sender = message.from?.name || 'there';
  return `Hi ${sender},\n\nThanks for your email. We have it and will get back to you shortly.\n`;
}

async function handle(rawBody, signature) {
  if (!verify(signature, rawBody)) return 401;
  const event = JSON.parse(rawBody);
  if (event.type === 'inbox.message.received') {
    const summary = event.data.message;
    const { data: full } = await api('GET', `/messages/${summary.id}`);
    // Retries and redrives resend the same event id: using it as the idempotency
    // key means one reply per email, however often the event arrives.
    await api(
      'POST',
      `/inboxes/${summary.inbox_id}/messages`,
      { reply_to_message_id: summary.id, text_body: composeReply(full) },
      event.id,
    );
  }
  return 204;
}

// Started directly (not imported). pathToFileURL encodes spaces and other
// characters the same way import.meta.url does; a hand-built file:// string does not.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8080);
  createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      res.writeHead(await handle(Buffer.concat(chunks).toString(), req.headers['x-ackuna-signature'])).end();
    } catch (error) {
      console.error(error);
      res.writeHead(500).end(); // Ackuna retries the delivery later
    }
  }).listen(port, () => console.log(`Listening on :${port}`));
}
