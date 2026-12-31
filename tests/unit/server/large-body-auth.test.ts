/** A large MCP body is read only for a caller whose credentials were verified. Real sockets: what counts is the reading. */
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { startHttpServer } from '../../../src/server/http.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';

afterEach(() => vi.restoreAllMocks());
const MIB = 1024 * 1024;

async function start(config: Partial<ServerConfig> = {}) {
  let app!: express.Express;
  vi.spyOn(express.application, 'listen').mockImplementation(function (this: express.Express) {
    app = this;
    return { on: vi.fn(), once: vi.fn(), close: vi.fn(), address: () => null } as never;
  } as never);
  const connected = vi.fn();
  await startHttpServer((() => ({ connect: connected })) as never, {
    ...DEFAULT_CONFIG,
    maxHttpRequestBytes: 6 * MIB,
    apiKeys: [{ key: 'right', profile: 'viewer' }],
    authRateLimit: 0,
    mcpHttpRateLimit: 0,
    ...config,
  });
  vi.restoreAllMocks();
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, connected, port: (server.address() as AddressInfo).port };
}

/** Send the headers and only the first bytes: an answer now means that the rest was not waited for. */
async function firstLine(port: number, headers: string[], path = '/mcp'): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    const timer = setTimeout(() => {
      socket.destroy();
      resolve('still reading');
    }, 400);
    socket.once('data', (data) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(data.toString().split('\r\n')[0]!);
    });
    const start = headers.includes('Transfer-Encoding: chunked') ? 'b\r\n{"jsonrpc":\r\n' : '{"jsonrpc":';
    socket.write(
      [`POST ${path} HTTP/1.1`, 'Host: x', 'Content-Type: application/json', ...headers, '', start].join('\r\n'),
    );
  });
}

const large = `Content-Length: ${5 * MIB}`;
it.each([
  ['no credentials', [large], '/mcp', 'HTTP/1.1 401 Unauthorized'],
  ['a wrong key', [large, 'Authorization: Bearer wrong'], '/mcp', 'HTTP/1.1 401 Unauthorized'],
  ['no credentials and no length', ['Transfer-Encoding: chunked'], '/mcp', 'HTTP/1.1 401 Unauthorized'],
  ['another spelling of the path', [large], '/MCP/', 'HTTP/1.1 401 Unauthorized'],
  ['a right key', [large, 'Authorization: Bearer right'], '/mcp', 'still reading'],
  ['a right key and no length', ['Transfer-Encoding: chunked', 'Authorization: Bearer right'], '/mcp', 'still reading'],
])('with %s', async (_name, headers, path, expected) => {
  const { server, port } = await start();
  try {
    expect(await firstLine(port, headers, path)).toBe(expected);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

it('counts a refused large body, and an accepted one only once', async () => {
  const { server, port } = await start({ mcpHttpRateLimit: 2 });
  const post = (key: string) =>
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ pad: 'a'.repeat(200 * 1024) }),
    });
  try {
    expect((await post('wrong')).status).toBe(401);
    const accepted = await post('right');
    expect(accepted.status).not.toBe(429);
    expect((await post('right')).status).toBe(429);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

it('without authentication nothing changes', async () => {
  const { server, port } = await start({ apiKeys: undefined });
  try {
    expect(await firstLine(port, [large])).toBe('still reading');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
