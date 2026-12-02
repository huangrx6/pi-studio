'use strict';

/**
 * Lightweight MCP stdio-to-loopback forwarder spawned by external CLI agents.
 * Reads newline-delimited JSON-RPC 2.0 messages on stdin and forwards them to
 * Pi Studio's loopback team MCP bridge using a task-scoped Bearer token.
 */

const readline = require('node:readline');

const bridgeUrl = process.env.PI_TEAM_BRIDGE_URL || '';
const bridgeToken = process.env.PI_TEAM_BRIDGE_TOKEN || '';

if (!bridgeUrl || !bridgeToken) {
  process.stderr.write('Missing PI_TEAM_BRIDGE_URL or PI_TEAM_BRIDGE_TOKEN\n');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('close', () => process.exit(0));

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const res = await fetch(bridgeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bridgeToken}`,
      },
      body: trimmed,
    });
    if (res.status === 204) return;
    const text = await res.text();
    if (text.trim()) {
      process.stdout.write(`${text.trim()}\n`);
    }
  } catch (err) {
    let id = null;
    try {
      id = JSON.parse(trimmed).id ?? null;
    } catch {
      // ignore parse failure
    }
    if (id !== null) {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      })}\n`);
    }
  }
});
