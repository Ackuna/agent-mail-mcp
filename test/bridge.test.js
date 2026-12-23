// Drives bin/agent-mail-mcp.js the way a stdio MCP client would, against a local
// stand-in for the hosted server that insists on the bearer key.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';

const KEY = 'ak_test_bridge_key_123456';
const bridge = fileURLToPath(new URL('../bin/agent-mail-mcp.js', import.meta.url));
const seen = { authorization: new Set(), protocolVersions: new Set(), userAgents: new Set() };
const sessions = new Map();
let server;
let url;

function standIn() {
  const mcp = new McpServer({ name: 'stand-in', version: '0.0.0' });
  mcp.registerTool(
    'whoami',
    { description: 'Echo who is asking', inputSchema: { greeting: z.string().optional() } },
    async ({ greeting }) => ({ content: [{ type: 'text', text: `${greeting ?? 'hello'} from the stand-in` }] }),
  );
  return mcp;
}

before(async () => {
  server = createServer(async (req, res) => {
    seen.authorization.add(req.headers.authorization);
    seen.userAgents.add(req.headers['user-agent']);
    if (req.headers['mcp-protocol-version']) seen.protocolVersions.add(req.headers['mcp-protocol-version']);
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":{"code":"unauthenticated"}}');
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const sessionId = req.headers['mcp-session-id'];
    let transport = sessionId ? sessions.get(sessionId) : undefined;
    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => sessions.set(id, transport),
      });
      await standIn().connect(transport);
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}/mcp`;
});

after(() => server.close());

function connect(env) {
  const client = new Client({ name: 'bridge-test', version: '0.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bridge],
    env: { PATH: process.env.PATH, ACKUNA_MCP_URL: url, ...env },
    stderr: 'pipe',
  });
  return { client, transport };
}

test('lists and calls tools through the bridge with the key attached', async () => {
  const { client, transport } = connect({ ACKUNA_API_KEY: KEY });
  await client.connect(transport);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['whoami']);

  const result = await client.callTool({ name: 'whoami', arguments: { greeting: 'hi' } });
  assert.equal(result.content[0].text, 'hi from the stand-in');

  assert.deepEqual([...seen.authorization], [`Bearer ${KEY}`]);
  assert.ok([...seen.userAgents].every((ua) => ua.startsWith('agent-mail-mcp/')));
  // After the handshake every request carried the negotiated protocol version.
  assert.equal(seen.protocolVersions.size, 1);

  await client.close();
});

test('a wrong key surfaces as an error instead of hanging', async () => {
  const { client, transport } = connect({ ACKUNA_API_KEY: 'ak_wrong' });
  await assert.rejects(client.connect(transport));
  await client.close().catch(() => {});
});

test('it refuses to start without a key', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(process.execPath, [bridge], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /set ACKUNA_API_KEY/);
});
