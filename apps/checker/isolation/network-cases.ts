import type { CheckerUser } from '../src/checker/user.ts';

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { listenOnFreePort } from '@rattlebell/child-process/free-port';
import { z } from 'zod';

import { runSpecCheck } from '../src/run-platform-check.fixtures.ts';
import { loadCommandLines } from './image-commands.ts';

const PYTHON_PATH = '/usr/bin/python3';
const PROBES_PATH = join(import.meta.dirname, 'network-probes.py');
const RESOLVER_SETTINGS_PATH = '/etc/resolv.conf';

const LOCAL_ADDRESS = '127.0.0.1';
const DNS_PORT = 53;

// Reserved by RFC 2606, so no real DNS server knows it.
const SERVED_NAME = 'served.example';

const runCommand = promisify(execFile);
const outcomesSchema = z.record(z.string(), z.string());

// A function of network-probes.py and its arguments.
type Probe = [functionName: string, ...functionArguments: (string | number)[]];

type RefusedProbe = {
  probe: Probe;
  // The outcome in the prover, such as the error the filter answers or the signal it ends the process with.
  refusal: string;
  // The outcome for root without the filter; null where the kernel and the settings of the container decide it, and only
  // that it is another one than the refusal is held.
  rootOutcome: string | null;
};

type ProbeOutcomes = Record<string, string>;

const parseOutcomes = (text: string): ProbeOutcomes =>
{
  return outcomesSchema.parse(JSON.parse(text));
};

// By the text of the file, since the user may not read the repository.
const loadProverOutcomes = async (params: {
  user: CheckerUser;
  probes: Record<string, Probe>;
  // The words before the command of the probes, of a program that starts it; left out, none.
  launcher?: string[];
}): Promise<ProbeOutcomes> =>
{
  const programText = await readFile(PROBES_PATH, 'utf8');
  const lines = await loadCommandLines(params.user, [
    ...(params.launcher ?? []),
    ...[PYTHON_PATH, '-I', '-c', programText, 'try', JSON.stringify(params.probes)],
  ]);

  return parseOutcomes(lines.join('\n'));
};

// A mode of network-probes.py that starts the command behind it.
type StartMode = 'start-with-socket' | 'start-without-seccomp';

const loadRootOutcomes = async (probes: Record<string, Probe>, startMode?: StartMode): Promise<ProbeOutcomes> =>
{
  const { stdout } = await runCommand(PYTHON_PATH, [
    '-I',
    PROBES_PATH,
    ...(startMode === undefined ? [] : [startMode, PYTHON_PATH, '-I', PROBES_PATH]),
    'try',
    JSON.stringify(probes),
  ]);

  return parseOutcomes(stdout);
};

// Root tries the same probes without the filter, so each refusal is that of the filter and of nothing else.
const holdRefusals = async (user: CheckerUser, refusedProbes: Record<string, RefusedProbe>): Promise<void> =>
{
  const entries = Object.entries(refusedProbes);
  const probes = Object.fromEntries(entries.map(([title, entry]) => [title, entry.probe]));
  const refusals = Object.fromEntries(entries.map(([title, entry]) => [title, entry.refusal]));

  assert.deepEqual(await loadProverOutcomes({ user: user, probes: probes }), refusals);

  const rootOutcomes = await loadRootOutcomes(probes);

  for (const [title, entry] of entries)
  {
    assert.notEqual(rootOutcomes[title], entry.refusal, title);
    assert.equal(rootOutcomes[title], entry.rootOutcome ?? rootOutcomes[title], title);
  }
};

// The answer to a query for one name: the header of the query as that of a response with one answer, its question, and
// the address of this machine under the name of the question.
const buildDnsAnswer = (query: Buffer): Buffer =>
{
  const queryId = query.subarray(0, 2);
  const question = query.subarray(12);

  return Buffer.concat([
    queryId,
    Buffer.from('81800001000100000000', 'hex'),
    question,
    Buffer.from('c00c000100010000000000047f000001', 'hex'),
  ]);
};

// An HTTP server, and a DNS server that answers every name with the address of this machine and that this container asks
// until the end. The container of the cases has no other network, so what a probe reaches is here.
const startNetworkServers = async (): Promise<AsyncDisposable & { httpPort: number; }> =>
{
  const httpServer = createServer((_request, response) =>
  {
    response.end('served');
  });
  const dnsServer = createSocket('udp4', (query, sender) =>
  {
    dnsServer.send(buildDnsAnswer(query), sender.port, sender.address);
  });
  const httpPort = await listenOnFreePort(httpServer);

  dnsServer.bind(DNS_PORT, LOCAL_ADDRESS);
  await once(dnsServer, 'listening');

  const resolverSettings = await readFile(RESOLVER_SETTINGS_PATH, 'utf8');

  await writeFile(RESOLVER_SETTINGS_PATH, `nameserver ${LOCAL_ADDRESS}\n`);

  return {
    httpPort: httpPort,
    [Symbol.asyncDispose]: async () =>
    {
      await writeFile(RESOLVER_SETTINGS_PATH, resolverSettings);
      dnsServer.close();
      httpServer.close();
      httpServer.closeAllConnections();
    },
  };
};

const holdProverWithoutNetwork = async (user: CheckerUser): Promise<void> =>
{
  await using servers = await startNetworkServers();
  const { httpPort } = servers;

  await holdRefusals(user, {
    'TCP over IPv4': {
      probe: ['exchange', 'AF_INET', 'SOCK_STREAM', LOCAL_ADDRESS, httpPort],
      refusal: 'EACCES',
      rootOutcome: 'reached',
    },
    'TCP over IPv6': {
      probe: ['exchange', 'AF_INET6', 'SOCK_STREAM', '::1', httpPort],
      refusal: 'EACCES',
      rootOutcome: null,
    },
    'UDP over IPv4': {
      probe: ['exchange', 'AF_INET', 'SOCK_DGRAM', LOCAL_ADDRESS, DNS_PORT],
      refusal: 'EACCES',
      rootOutcome: 'reached',
    },
    'UDP over IPv6, to the port of DNS': {
      probe: ['exchange', 'AF_INET6', 'SOCK_DGRAM', '::1', DNS_PORT],
      refusal: 'EACCES',
      rootOutcome: null,
    },
    'the lookup of a name': {
      probe: ['look_up_name', SERVED_NAME],
      refusal: 'no address',
      rootOutcome: LOCAL_ADDRESS,
    },
    'a raw socket of IPv4': {
      probe: ['make_socket', 'AF_INET', 'SOCK_RAW', 1],
      refusal: 'EACCES',
      rootOutcome: null,
    },
    'a raw socket of IPv6': {
      probe: ['make_socket', 'AF_INET6', 'SOCK_RAW', 58],
      refusal: 'EACCES',
      rootOutcome: null,
    },
    'a socket of the link layer': {
      probe: ['make_socket', 'AF_PACKET', 'SOCK_RAW', 0],
      refusal: 'EACCES',
      rootOutcome: null,
    },
    // 1 is AF_UNIX.
    'every family there is': {
      probe: ['list_families_not_refused'],
      refusal: '1',
      rootOutcome: null,
    },
  });

  // This process is the runner of the case, as root and without the filter.
  const response = await fetch(`http://${SERVED_NAME}:${httpPort}/`);

  assert.equal(await response.text(), 'served');
};

const holdNoWayAroundFilter = async (user: CheckerUser): Promise<void> =>
{
  // Each call by its number and its first arguments, of which the filter needs no valid one.
  await holdRefusals(user, {
    'socket of 32-bit x86': { probe: ['make_socket_by_32_bit_call'], refusal: 'SIGSYS', rootOutcome: null },
    'socket of x32': {
      probe: ['call_kernel', 0x40000000 + 41, 2, 1, 0],
      refusal: 'SIGSYS',
      rootOutcome: null,
    },
    // The kernel drops all above the lower 32 bits.
    'socket with a family above 32 bits': {
      probe: ['call_kernel', 41, 2 ** 32 + 2, 1, 0],
      refusal: 'EACCES',
      rootOutcome: null,
    },
    'socketpair of IPv4': { probe: ['call_kernel', 53, 2, 1, 0, 0], refusal: 'EACCES', rootOutcome: null },
    'io_uring_setup': { probe: ['call_kernel', 425, 1, 0], refusal: 'EACCES', rootOutcome: null },
    'io_uring_enter': { probe: ['call_kernel', 426, 0, 0, 0, 0, 0, 0], refusal: 'EACCES', rootOutcome: null },
    'io_uring_register': { probe: ['call_kernel', 427, 0, 0, 0, 0], refusal: 'EACCES', rootOutcome: null },
    'request_key': { probe: ['call_kernel', 249, 0, 0, 0, 0], refusal: 'EACCES', rootOutcome: null },
  });
};

// The code of the checker then starts the start program of the image through that mode.
const buildUserWithStartMode = (user: CheckerUser, startMode: StartMode): CheckerUser =>
{
  return { ...user, startCommand: [PYTHON_PATH, '-I', PROBES_PATH, startMode, ...user.startCommand] };
};

const holdNoSocketFromOutside = async (user: CheckerUser): Promise<void> =>
{
  const userWithSocket = buildUserWithStartMode(user, 'start-with-socket');
  const probes: Record<string, Probe> = { 'the open sockets': ['list_inherited_sockets'] };

  assert.deepEqual(await loadProverOutcomes({ user: userWithSocket, probes: probes }), { 'the open sockets': '' });
  assert.deepEqual(await loadRootOutcomes(probes, 'start-with-socket'), { 'the open sockets': '50' });

  await holdRefusals(user, {
    'a descriptor another process sends': {
      probe: ['receive_descriptor'],
      refusal: 'EACCES',
      rootOutcome: 'received',
    },
    'recvmmsg': { probe: ['call_kernel', 299, 0, 0, 0, 0, 0], refusal: 'EACCES', rootOutcome: null },
    'pidfd_getfd': { probe: ['call_kernel', 438, 0, 0, 0], refusal: 'EACCES', rootOutcome: null },
  });
};

const holdFilterForGood = async (user: CheckerUser): Promise<void> =>
{
  await using servers = await startNetworkServers();
  const connectionArguments = ['AF_INET', 'SOCK_STREAM', LOCAL_ADDRESS, servers.httpPort];

  await holdRefusals(user, {
    'TCP under a filter of its own that allows all': {
      probe: ['exchange_past_own_filter', ...connectionArguments],
      refusal: 'EACCES',
      rootOutcome: 'reached',
    },
    'no_new_privs after its reset': { probe: ['clear_no_new_privs'], refusal: '1', rootOutcome: '0' },
  });

  const probes: Record<string, Probe> = { 'TCP in a session of its own': ['exchange', ...connectionArguments] };

  const outcomes = await loadProverOutcomes({
    user: user,
    probes: probes,
    launcher: ['/usr/bin/setsid', '--wait'],
  });

  assert.deepEqual(outcomes, { 'TCP in a session of its own': 'EACCES' });
};

const holdLocalSockets = async (user: CheckerUser): Promise<void> =>
{
  const outcomes = await loadProverOutcomes({ user: user, probes: { 'a local socket': ['exchange_locally'] } });

  assert.deepEqual(outcomes, { 'a local socket': 'reached' });
};

const holdNoStartWithoutFilter = async (user: CheckerUser): Promise<void> =>
{
  const userWithoutFilter = buildUserWithStartMode(user, 'start-without-seccomp');
  const run = await runSpecCheck({ processes: { kind: 'of-the-image', user: userWithoutFilter } });
  const reason =
    'the prover process exited with the code 1, and the end of the processes of the checker user exited with the code 1';

  assert.equal(run.prover, null);
  assert.deepEqual(run.savedDocuments.map((document) => document.answer), [
    { state: 'undecided', cause: { kind: 'no-verdict', message: reason } },
  ]);
  assert.deepEqual(run.logEntries.filter((entry) => ['prover-stderr', 'check-undecided'].includes(entry.event)), [
    ...['/bin/sh', '/bin/bash'].map((commandName) =>
    {
      const line =
        `start-confined.py: ${commandName} did not start, since its network filter could not be set: Permission denied`;

      return { event: 'prover-stderr', facts: { line: line } };
    }),
    { event: 'check-undecided', facts: { reason: reason } },
  ]);
};

// What the network filter of the start program promises, each case run as root in the built image.
export const networkCases: Record<string, (user: CheckerUser) => Promise<void>> = {
  'prover-reaches-no-network-while-the-runner-does': holdProverWithoutNetwork,
  'prover-finds-no-way-around-its-network-filter': holdNoWayAroundFilter,
  'prover-takes-no-socket-from-outside': holdNoSocketFromOutside,
  'no-child-takes-the-network-filter-off': holdFilterForGood,
  'prover-keeps-its-local-sockets': holdLocalSockets,
  'no-proof-starts-without-its-network-filter': holdNoStartWithoutFilter,
};
