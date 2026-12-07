#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { toggleFromEnvironment } from './config.ts';
import { createToggleMcpServer } from './server.ts';

try {
  const toggle = await toggleFromEnvironment();
  const server = createToggleMcpServer({ toggle, cwd: process.cwd() });
  await server.connect(new StdioServerTransport());
} catch (err) {
  // stdout carries the protocol, so diagnostics go to stderr.
  process.stderr.write(`toggle-mcp: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
