import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as waitFor } from 'node:timers/promises';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { exchangeSpecText, findFreeSpecPort } from '../../testing/tcp.ts';
import { dockerRunFailedExitCodes } from './faults.ts';
import { loadListeningPorts } from './port-relay.ts';
import { launcherScript } from './program-launcher.ts';

const WAIT_LIMIT_MS = 5000;

// The launcher reads /proc and runs in a container of Linux alone.
const canRunLauncher = process.platform === 'linux' && spawnSync('python3', ['--version']).status === 0;

type SpecLauncher = {
  port: number;
  readOutput: () => string;
  signalGroup: (signal: NodeJS.Signals) => void;
  // Answers the exit code once the streams closed.
  ended: Promise<number | null>;
};

const startSpecLauncher = async (command: string[]): Promise<SpecLauncher> =>
{
  const port = await findFreeSpecPort();
  // It leads a group of its own, so a signal reaches the launcher and the program, as the init of a container sends it.
  const launcher = spawn('python3', ['-I', '-c', launcherScript, String(port), ...command], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';

  for (const stream of [launcher.stdout, launcher.stderr])
  {
    stream.on('data', (chunk: Buffer) =>
    {
      output += chunk.toString();
    });
  }

  const signalGroup = (signal: NodeJS.Signals): void =>
  {
    if (launcher.pid !== undefined)
    {
      process.kill(-launcher.pid, signal);
    }
  };

  onTestFinished(() =>
  {
    if (launcher.exitCode === null && launcher.signalCode === null)
    {
      signalGroup('SIGKILL');
    }
  });

  return {
    port: port,
    readOutput: () => output,
    signalGroup: signalGroup,
    ended: once(launcher, 'close').then(() => launcher.exitCode),
  };
};

// Asks the launcher once, as bell does, which is what its end may wait for.
const meetSpecLauncher = async (launcher: SpecLauncher): Promise<void> =>
{
  await vi.waitFor(async () => expect(await loadListeningPorts(launcher.port)).not.toBeNull(), WAIT_LIMIT_MS);
};

// Listens on the address and sends each connection back what it got.
const buildEchoCommand = (address: string, port: number): string[] =>
{
  return [
    process.execPath,
    '-e',
    `require('node:net').createServer({ allowHalfOpen: true }, (socket) => socket.pipe(socket)).listen(${port}, '${address}');`,
  ];
};

const startSpecEcho = async (address: string): Promise<{ launcher: SpecLauncher; programPort: number; }> =>
{
  const programPort = await findFreeSpecPort();
  const launcher = await startSpecLauncher(buildEchoCommand(address, programPort));

  await vi.waitFor(async () => expect(await loadListeningPorts(launcher.port)).toContain(programPort), WAIT_LIMIT_MS);

  return { launcher: launcher, programPort: programPort };
};

describe.runIf(canRunLauncher)('launcherScript', () =>
{
  it('lists the port of a program on 127.0.0.1 but not its own, and leads a connection to it', async () =>
  {
    const { launcher, programPort } = await startSpecEcho('127.0.0.1');

    expect(await loadListeningPorts(launcher.port)).not.toContain(launcher.port);
    expect(await exchangeSpecText(launcher.port, `OPEN ${programPort}\nhello\nOPEN 1\n`)).toBe('hello\nOPEN 1\n');
  });

  it('ends a connection whose line it does not know, and answers the next one', async () =>
  {
    const { launcher, programPort } = await startSpecEcho('127.0.0.1');

    for (const line of ['OPEN\n', 'OPEN 99999999\n', 'OPEN -1\n', 'CLOSE\n', '\n', 'x'.repeat(100)])
    {
      expect(await exchangeSpecText(launcher.port, line).catch(() => '')).toBe('');
    }

    expect(await loadListeningPorts(launcher.port)).toContain(programPort);
  });

  it('ends with the exit code of the program, whose arguments and streams are its own', async () =>
  {
    const launcher = await startSpecLauncher(['/bin/sh', '-c', 'echo "$1|$2"; exit 3', 'sh', 'a b', '--help']);

    expect(await launcher.ended).toBe(3);
    expect(launcher.readOutput()).toBe('a b|--help\n');
  });

  it('ends with 128 plus the signal that ended the program', async () =>
  {
    const launcher = await startSpecLauncher(['/bin/sh', '-c', 'kill -KILL $$']);

    expect(await launcher.ended).toBe(137);
  });

  it('leaves a signal to the program, and waits for its end', async () =>
  {
    const launcher = await startSpecLauncher([
      '/bin/sh',
      '-c',
      "trap 'echo closed; exit 5' INT; echo ready; while :; do sleep 0.05; done",
    ]);
    await vi.waitFor(() => expect(launcher.readOutput()).toBe('ready\n'), WAIT_LIMIT_MS);

    launcher.signalGroup('SIGINT');

    expect(await launcher.ended).toBe(5);
    expect(launcher.readOutput()).toBe('ready\nclosed\n');
  });

  it('ends with 127 and says why where the system does not start the program', async () =>
  {
    const launcher = await startSpecLauncher(['/nowhere/program']);

    await meetSpecLauncher(launcher);

    expect(await launcher.ended).toBe(127);
    expect(launcher.readOutput()).toBe('bell: cannot start /nowhere/program: No such file or directory\n');
  });

  it.each(dockerRunFailedExitCodes)('ends with %i, a status of Docker, only once it answered bell', async (exitCode) =>
  {
    const launcher = await startSpecLauncher(['/bin/sh', '-c', `echo ending; exit ${exitCode}`]);
    let hasEnded = false;
    void launcher.ended.then(() =>
    {
      hasEnded = true;
    });

    await vi.waitFor(() => expect(launcher.readOutput()).toBe('ending\n'), WAIT_LIMIT_MS);
    await waitFor(300);
    expect(hasEnded).toBe(false);

    await meetSpecLauncher(launcher);

    expect(await launcher.ended).toBe(exitCode);
  });
});
