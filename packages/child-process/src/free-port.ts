import type { Server } from 'node:net';

import { once } from 'node:events';

// The free port of 127.0.0.1 the server listens on from now on. The caller closes the server.
export const listenOnFreePort = async (server: Server): Promise<number> =>
{
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  if (address === null || typeof address === 'string')
  {
    throw new Error('A server that listens on TCP has an address with a port.');
  }

  return address.port;
};
