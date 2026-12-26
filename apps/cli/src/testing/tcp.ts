import type { Server } from 'node:net';

import { once } from 'node:events';
import { connect, createServer } from 'node:net';

import { onTestFinished } from 'vitest';

// The free port of 127.0.0.1 the server listens on, until the current test finished.
export const listenOnSpecPort = async (server: Server): Promise<number> =>
{
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() =>
  {
    server.close();
  });

  const address = server.address();

  if (address === null || typeof address === 'string')
  {
    throw new Error('A server that listens on TCP has an address with a port.');
  }

  return address.port;
};

// A port of 127.0.0.1 nothing listens on.
export const findFreeSpecPort = async (): Promise<number> =>
{
  const server = createServer();
  const port = await listenOnSpecPort(server);
  server.close();
  await once(server, 'close');

  return port;
};

// Sends the text on a connection of its own, ends its side, and answers all that comes back.
export const exchangeSpecText = async (port: number, text: string): Promise<string> =>
{
  const socket = connect({ host: '127.0.0.1', port: port, allowHalfOpen: true });
  let answer = '';
  socket.on('data', (chunk: Buffer) =>
  {
    answer += chunk.toString();
  });
  socket.end(text);
  await once(socket, 'close');

  return answer;
};
