import type { RequestListener } from 'node:http';

import { createServer } from 'node:http';

import { onTestFinished } from 'vitest';

import { listenOnFreePort } from './free-port.ts';

// The URL of a server on a free port of this machine, closed with its open connections once the current test finished.
export const startLoopbackServer = async (answerRequest: RequestListener): Promise<string> =>
{
  const server = createServer(answerRequest);
  const port = await listenOnFreePort(server);

  onTestFinished(() =>
  {
    server.close();
    server.closeAllConnections();
  });

  return `http://127.0.0.1:${port}/`;
};
