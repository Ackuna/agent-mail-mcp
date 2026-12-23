#!/usr/bin/env node
// Ackuna Agent Mail MCP: a stdio bridge to the hosted server.
//
// MCP clients that only launch local commands (stdio) run this; it forwards every
// JSON-RPC message, unchanged, to https://agentmail.ackuna.com/mcp with your API key
// and passes the answers back. There is no logic here: the tools, their checks and
// their limits all live in the hosted server.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const apiKey = process.env.ACKUNA_API_KEY;
if (!apiKey) {
  process.stderr.write(
    'agent-mail-mcp: set ACKUNA_API_KEY to your Ackuna Agent Mail API key (ak_...).\n' +
      'Get one at https://agentmail.ackuna.com/docs/signup\n',
  );
  process.exit(1);
}

const url = new URL(process.env.ACKUNA_MCP_URL || 'https://agentmail.ackuna.com/mcp');

const remote = new StreamableHTTPClientTransport(url, {
  requestInit: {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'User-Agent': `agent-mail-mcp/${version}`,
    },
  },
});
const local = new StdioServerTransport();

// The HTTP transport must send the negotiated protocol version on every request
// after the handshake. A full MCP client does this itself; a bridge learns it
// from the initialize answer as it passes through.
const pendingInitialize = new Set();

local.onmessage = (message) => {
  if (message.method === 'initialize' && message.id !== undefined) {
    pendingInitialize.add(message.id);
  }
  remote.send(message).catch((error) => {
    if (message.id === undefined) return; // a notification has no one to answer
    local.send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32603, message: `Ackuna Agent Mail is unreachable: ${error.message}` },
    });
  });
};

remote.onmessage = (message) => {
  if (message.id !== undefined && pendingInitialize.delete(message.id) && message.result?.protocolVersion) {
    remote.setProtocolVersion(message.result.protocolVersion);
  }
  local.send(message);
};

remote.onerror = (error) => process.stderr.write(`agent-mail-mcp: ${error.message}\n`);

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await Promise.allSettled([remote.close(), local.close()]);
  process.exit(0);
};
local.onclose = shutdown;
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await remote.start();
await local.start();
