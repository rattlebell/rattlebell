import type { Socket } from 'node:net';

import { once } from 'node:events';
import { connect, createServer, Server } from 'node:net';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { PortRelay, RelayedPort } from './port-relay.ts';

import { exchangeSpecText, findFreeSpecPort, listenOnSpecPort } from '../../testing/tcp.ts';
import { loadListeningPorts, startPortRelay } from './port-relay.ts';

const WAIT_LIMIT_MS = 5000;

// Answers once the client ended its side, so an answer proves that the end reached it and the way back stayed open.
const startSpecProgram = (): Promise<number> =>
{
  return listenOnSpecPort(createServer({ allowHalfOpen: true }, (socket) =>
  {
    let question = '';
    socket.on('data', (chunk: Buffer) =>
    {
      question += chunk.toString();
    });
    socket.on('error', () => undefined);
    socket.on('end', () => socket.end(`answer to ${question}`));
  }));
};

const answerLauncherRequest = (ports: Map<number, number>, client: Socket, request: string): void =>
{
  if (request === 'LIST')
  {
    client.end(`${[...ports.keys()].join(' ')}\n`);

    return;
  }

  const programPort = ports.get(Number(/^OPEN (\d+)$/u.exec(request)?.[1]));

  if (programPort === undefined)
  {
    client.destroy();

    return;
  }

  const program = connect({ host: '127.0.0.1', port: programPort, allowHalfOpen: true });
  program.on('error', () => undefined);
  client.on('close', () => program.destroy());
  client.pipe(program);
  program.pipe(client);
};

// Speaks for a container in which each key of the ports is the port a program listens on, and leads it to the port of
// this machine beside it.
const startSpecLauncher = (ports: Map<number, number>): Promise<number> =>
{
  return listenOnSpecPort(createServer({ allowHalfOpen: true }, (client) =>
  {
    client.on('error', () => undefined);
    client.once('data', (chunk: Buffer) =>
    {
      const lineEnd = chunk.indexOf('\n');

      client.pause();
      client.unshift(chunk.subarray(lineEnd + 1));
      answerLauncherRequest(ports, client, chunk.subarray(0, lineEnd).toString());
    });
  }));
};

type SpecRelay = {
  relay: PortRelay;
  reportedPorts: RelayedPort[];
};

const startSpecRelay = (launcherHostPort: number | null): SpecRelay =>
{
  const reportedPorts: RelayedPort[] = [];
  const relay = startPortRelay({
    findLauncherHostPort: () => Promise.resolve(launcherHostPort),
    reportPort: (port) =>
    {
      reportedPorts.push(port);
    },
  });
  onTestFinished(() => relay.stop());

  return { relay: relay, reportedPorts: reportedPorts };
};

// The launcher, the program or another process may take the port findFreeSpecPort just released.
const waitForHostPort = async (reportedPorts: RelayedPort[], containerPort: number): Promise<number> =>
{
  await vi.waitFor(() => expect(reportedPorts).toHaveLength(1), WAIT_LIMIT_MS);
  const hostPort = reportedPorts[0]?.hostPort ?? 0;

  expect(reportedPorts[0]?.containerPort).toBe(containerPort);
  expect(hostPort).toBeGreaterThanOrEqual(containerPort);

  return hostPort;
};

describe('startPortRelay', () =>
{
  it('tries the port of the program first and carries each connection both ways', async () =>
  {
    const containerPort = await findFreeSpecPort();
    const launcherPort = await startSpecLauncher(new Map([[containerPort, await startSpecProgram()]]));
    const listen = vi.spyOn(Server.prototype, 'listen');
    onTestFinished(() => listen.mockRestore());

    const { relay, reportedPorts } = startSpecRelay(launcherPort);
    const hostPort = await waitForHostPort(reportedPorts, containerPort);

    expect(listen).toHaveBeenNthCalledWith(1, { host: '127.0.0.1', port: containerPort });
    expect(listen).toHaveBeenCalledTimes(hostPort - containerPort + 1);
    expect(relay.hasAnswered()).toBe(true);

    const questions = Array.from({ length: 50 }, (_, i) => `question ${i}`);
    const answers = await Promise.all(questions.map((question) => exchangeSpecText(hostPort, question)));

    expect(answers).toEqual(questions.map((question) => `answer to ${question}`));
    expect(reportedPorts).toHaveLength(1);
  });

  it('takes the next free port where the port of the program is taken on this machine', async () =>
  {
    const takenPort = await startSpecProgram();
    const launcherPort = await startSpecLauncher(new Map([[takenPort, await startSpecProgram()]]));

    const { reportedPorts } = startSpecRelay(launcherPort);
    const hostPort = await waitForHostPort(reportedPorts, takenPort);

    expect(hostPort).toBeGreaterThan(takenPort);
    expect(await exchangeSpecText(hostPort, 'moved')).toBe('answer to moved');
  });

  it('opens a port the program listens on later', async () =>
  {
    const ports = new Map<number, number>();
    const { relay, reportedPorts } = startSpecRelay(await startSpecLauncher(ports));
    await vi.waitFor(() => expect(relay.hasAnswered()).toBe(true), WAIT_LIMIT_MS);

    expect(reportedPorts).toEqual([]);

    const containerPort = await findFreeSpecPort();
    ports.set(containerPort, await startSpecProgram());

    const hostPort = await waitForHostPort(reportedPorts, containerPort);
    expect(await exchangeSpecText(hostPort, 'later')).toBe('answer to later');
  });

  it('closes its ports once it stops, also under a connection the client leaves open', async () =>
  {
    const containerPort = await findFreeSpecPort();
    const launcherPort = await startSpecLauncher(new Map([[containerPort, await startSpecProgram()]]));
    const { relay, reportedPorts } = startSpecRelay(launcherPort);
    const hostPort = await waitForHostPort(reportedPorts, containerPort);

    const client = connect({ host: '127.0.0.1', port: hostPort });
    const closed = new Promise((resolve) => client.on('close', resolve));
    client.on('error', () => undefined);
    await once(client, 'connect');

    await relay.stop();
    await closed;

    await expect(exchangeSpecText(hostPort, 'late')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('has no answer while no container runs', async () =>
  {
    const { relay, reportedPorts } = startSpecRelay(null);

    await relay.stop();

    expect(relay.hasAnswered()).toBe(false);
    expect(reportedPorts).toEqual([]);
  });
});

describe('loadListeningPorts', () =>
{
  it('answers null where the connection closes without a line, as Docker does before the launcher listens', async () =>
  {
    const port = await listenOnSpecPort(createServer((socket) => socket.destroy()));

    expect(await loadListeningPorts(port)).toBeNull();
  });

  it('answers no port for an empty line', async () =>
  {
    const port = await listenOnSpecPort(createServer((socket) => socket.end('\n')));

    expect(await loadListeningPorts(port)).toEqual([]);
  });
});
