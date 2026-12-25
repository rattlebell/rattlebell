import type { RequestListener } from 'node:http';

import { once } from 'node:events';
import { createServer } from 'node:http';

import { onTestFinished } from 'vitest';

// The URL of a server on a free port of this machine, closed with its open connections once the current test finished.
export const startLoopbackServer = async (answerRequest: RequestListener): Promise<string> =>
{
  const server = createServer(answerRequest);

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() =>
  {
    server.close();
    server.closeAllConnections();
  });

  const address = server.address();

  if (address === null || typeof address === 'string')
  {
    throw new Error('A server that listens on TCP has an address with a port.');
  }

  return `http://127.0.0.1:${address.port}/`;
};
