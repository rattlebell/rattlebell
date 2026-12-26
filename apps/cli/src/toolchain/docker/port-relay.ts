import type { Server, Socket } from 'node:net';

import { connect, createServer } from 'node:net';
import { setTimeout as waitFor } from 'node:timers/promises';

const LOOPBACK_ADDRESS = '127.0.0.1';

const PORT_MAX = 65_535;

// A program opens its port soon after it starts, so bell asks often then.
const FAST_ASK_COUNT = 40;
const FAST_ASK_INTERVAL_MS = 150;
const ASK_INTERVAL_MS = 1000;

const ASK_TIMEOUT_MS = 2000;

// How long the connections of a program that ended have to hand over what it still answered.
const LAST_ANSWER_GRACE_MS = 500;

export type RelayedPort = {
  containerPort: number;
  // On 127.0.0.1 of this machine; the same port, or the next free one where that is taken.
  hostPort: number;
};

// The ports something listens on in the container; null while the launcher does not answer.
export const loadListeningPorts = (launcherHostPort: number): Promise<number[] | null> =>
{
  return new Promise((resolve) =>
  {
    let answer = '';
    const socket = connect({ host: LOOPBACK_ADDRESS, port: launcherHostPort });

    socket.setEncoding('utf8');
    socket.setTimeout(ASK_TIMEOUT_MS, () => socket.destroy());
    socket.on('data', (chunk: string) =>
    {
      answer += chunk;
    });
    // The close follows.
    socket.on('error', () => undefined);
    socket.on('close', () =>
    {
      // Docker accepts a connection before the launcher listens, and closes it without an answer.
      resolve(answer.endsWith('\n') ? answer.split(/\s+/u).filter((text) => text !== '').map(Number) : null);
    });
    socket.write('LIST\n');
  });
};

const isPortRefusal = (error: NodeJS.ErrnoException): boolean =>
{
  // EACCES stands for a port only the administrator may listen on, such as 80.
  return error.code === 'EADDRINUSE' || error.code === 'EACCES';
};

const listenOnPort = (server: Server, port: number): Promise<boolean> =>
{
  return new Promise((resolve, reject) =>
  {
    const settleListening = (): void =>
    {
      server.off('error', settleRefused);
      resolve(true);
    };

    const settleRefused = (error: NodeJS.ErrnoException): void =>
    {
      server.off('listening', settleListening);

      if (isPortRefusal(error))
      {
        resolve(false);
      }
      else
      {
        reject(error);
      }
    };

    server.once('listening', settleListening);
    server.once('error', settleRefused);
    server.listen({ host: LOOPBACK_ADDRESS, port: port });
  });
};

// The first free port from the given one on; null when none is left above it.
const listenOnNextFreePort = async (server: Server, firstPort: number): Promise<number | null> =>
{
  for (let port = firstPort; port <= PORT_MAX; port += 1)
  {
    if (await listenOnPort(server, port))
    {
      return port;
    }
  }

  return null;
};

export type PortRelay = {
  // Whether the launcher answered once, so the container ran.
  hasAnswered: () => boolean;
  stop: () => Promise<void>;
};

// Asks the launcher which ports the program listens on, and opens each on this machine too, so the address the program
// knows is the one that works here. Reports each port once.
export const startPortRelay = (params: {
  // Finds the port of this machine that leads to the launcher; null while the container does not run yet.
  findLauncherHostPort: () => Promise<number | null>;
  reportPort: (port: RelayedPort) => void;
}): PortRelay =>
{
  const stopController = new AbortController();
  const servers: Server[] = [];
  const sockets = new Set<Socket>();
  const seenPorts = new Set<number>();
  let launcherHostPort: number | null = null;
  let answered = false;

  const trackSocket = (socket: Socket): void =>
  {
    sockets.add(socket);
    // The close follows.
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
  };

  const relayConnection = (client: Socket, relayHostPort: number, containerPort: number): void =>
  {
    const program = connect({ host: LOOPBACK_ADDRESS, port: relayHostPort, allowHalfOpen: true });

    trackSocket(client);
    trackSocket(program);
    client.on('close', () => program.destroy());
    program.on('close', () => client.destroy());
    program.write(`OPEN ${containerPort}\n`);
    client.pipe(program);
    program.pipe(client);
  };

  const openPort = async (relayHostPort: number, containerPort: number): Promise<void> =>
  {
    const server = createServer({ allowHalfOpen: true }, (client) =>
    {
      relayConnection(client, relayHostPort, containerPort);
    });
    const hostPort = await listenOnNextFreePort(server, containerPort);

    if (hostPort === null)
    {
      return;
    }

    if (stopController.signal.aborted)
    {
      server.close();

      return;
    }

    servers.push(server);
    params.reportPort({ containerPort: containerPort, hostPort: hostPort });
  };

  const askOnce = async (): Promise<void> =>
  {
    launcherHostPort ??= await params.findLauncherHostPort();

    if (launcherHostPort === null)
    {
      return;
    }

    const ports = await loadListeningPorts(launcherHostPort);

    if (ports === null)
    {
      return;
    }

    answered = true;

    for (const port of ports.filter((candidate) => !seenPorts.has(candidate)))
    {
      seenPorts.add(port);
      await openPort(launcherHostPort, port);
    }
  };

  const askUntilStopped = async (): Promise<void> =>
  {
    for (let askCount = 1; !stopController.signal.aborted; askCount += 1)
    {
      await askOnce();
      await waitFor(askCount < FAST_ASK_COUNT ? FAST_ASK_INTERVAL_MS : ASK_INTERVAL_MS, null, {
        signal: stopController.signal,
      }).catch(() => null);
    }
  };

  const asking = askUntilStopped();

  return {
    hasAnswered: () => answered,
    stop: async () =>
    {
      stopController.abort();
      await asking;

      const closed = servers.map((server) => new Promise((resolve) => server.close(resolve)));
      const destroyTimer = setTimeout(() =>
      {
        for (const socket of sockets)
        {
          socket.destroy();
        }
      }, LAST_ANSWER_GRACE_MS);

      await Promise.all(closed);
      clearTimeout(destroyTimer);
    },
  };
};
