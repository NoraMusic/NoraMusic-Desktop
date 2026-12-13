import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';

export async function mockShipHub(handler: (url: URL, response: ServerResponse) => void) {
  const directory = await realpath(tmpdir());
  const root = await mkdtemp(join(directory, 'nora-shiphub-test-'));
  const server = createServer((request, response) => handler(new URL(request.url!, origin), response));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (dirname(root) === directory) await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock ShipHub has no port');
  const origin = `http://127.0.0.1:${address.port}`;
  return { root, origin };
}

export function sendJson(response: ServerResponse, data: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, message: 'ok', data }));
}
