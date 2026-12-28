import type { Server } from 'node:net';

import { once } from 'node:events';
import { connect, createServer } from 'node:net';

import { listenOnFreePort } from '@rattlebell/child-process/free-port';
import { onTestFinished } from 'vitest';

// The free port of 127.0.0.1 the server listens on, until the current test finished.
export const listenOnSpecPort = async (server: Server): Promise<number> =>
{
  const port = await listenOnFreePort(server);

  onTestFinished(() =>
  {
    server.close();
  });

  return port;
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
