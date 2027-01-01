import type { AskPerson, CommandContext, CommandEvent, ReportCommandEvent } from '../command.ts';
import type { CompilerStore } from '../lib/compiler-store.ts';
import type { CredentialsStore } from '../lib/credentials.ts';
import type { KeptPrograms } from '../lib/kept-programs.ts';
import type { ProgramApprovals } from '../lib/program-approvals.ts';
import type { ProgramStore } from '../lib/program-store.ts';
import type { PackageStore } from '../lib/store.ts';
import type { RegistryReading } from '../private-packages/registry-reading.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { vi } from 'vitest';

import { createCompilerStore } from '../lib/compiler-store.ts';
import { createCredentialsStore } from '../lib/credentials.ts';
import { createKeptPrograms } from '../lib/kept-programs.ts';
import { createProgramApprovals } from '../lib/program-approvals.ts';
import { createProgramStore } from '../lib/program-store.ts';
import { formatLoginCall } from '../lib/registry.ts';
import { createPackageStore } from '../lib/store.ts';
import { findReadingToken } from '../private-packages/reading-token.ts';
import { createRegistryReading } from '../private-packages/registry-reading.ts';
import { drawSpecPerson, drawSpecPlain } from './drawn-output.ts';

export const SPEC_REGISTRY_URL = 'https://r.test';
export const SPEC_LOGIN_CALL = `bell login --registry ${SPEC_REGISTRY_URL}`;

export const SPEC_BELL_VERSION = versionSchema.parse('0.4.0');

export const readFixedSpecTime = (): Date =>
{
  return new Date('2026-01-01T00:00:00.000Z');
};

const refuseSpecPythonProbe = (): Promise<never> =>
{
  return Promise.reject(new Error('bell asks no Python of a machine that runs the compiler in a container.'));
};

// A machine that runs the Rattle compiler.
export const SPEC_SUPPORTED_HOST: CommandContext['host'] = {
  platform: 'linux',
  arch: 'x64',
  loadCpuInfoText: () =>
  {
    return Promise.resolve('processor\t: 0\nflags\t\t: fpu sse2 avx avx2\n');
  },
  loadPythonProbe: () => Promise.resolve({ kind: 'found', executablePath: '/usr/bin/python3' }),
  user: { userId: 1000, groupId: 1000 },
};

// A machine that runs the Rattle compiler in a container only.
export const SPEC_CONTAINER_HOST: CommandContext['host'] = {
  platform: 'darwin',
  arch: 'arm64',
  loadCpuInfoText: () => Promise.resolve(null),
  loadPythonProbe: refuseSpecPythonProbe,
  user: { userId: 501, groupId: 20 },
};

// Windows on x86-64, which has no user ids.
export const SPEC_WINDOWS_HOST: CommandContext['host'] = {
  ...SPEC_CONTAINER_HOST,
  platform: 'win32',
  arch: 'x64',
  user: null,
};

export const SPEC_INTEL_MAC_HOST: CommandContext['host'] = { ...SPEC_CONTAINER_HOST, arch: 'x64' };

// A Mac with Apple silicon that also runs the compiler of a Mac itself.
export const SPEC_MAC_HOST: CommandContext['host'] = {
  ...SPEC_CONTAINER_HOST,
  loadPythonProbe: () => Promise.resolve({ kind: 'found', executablePath: '/opt/homebrew/bin/python3' }),
};

// A darwin machine without user ids, so no container can run the compiler as the user.
export const SPEC_UNSUPPORTED_HOST: CommandContext['host'] = {
  platform: 'darwin',
  arch: 'arm64',
  loadCpuInfoText: () => Promise.resolve(null),
  loadPythonProbe: refuseSpecPythonProbe,
  user: null,
};

// For a command that runs no compiler.
const refuseSpecProofSystem = (): never =>
{
  throw new Error('The spec gave no proof system.');
};

// For a command that takes no text there.
const refuseSpecStdin = (): Promise<never> =>
{
  return Promise.reject(new Error('The spec gave no stdin.'));
};

// Reads as a run without a token, unless a spec says otherwise.
export const buildSpecRegistryReading = (
  params: Partial<Parameters<typeof createRegistryReading>[0]> = {},
): RegistryReading =>
{
  return createRegistryReading({
    registryUrl: SPEC_REGISTRY_URL,
    loginCall: SPEC_LOGIN_CALL,
    token: null,
    readingToken: null,
    // As it is, so a spec counts each request once and waits for none.
    buildRepeatingFetch: (startRequest) => startRequest,
    reportNotice: () => undefined,
    ...params,
  });
};

// The context of a command spec: every request of the registry client and of context.fetch goes to the fetch given.
// Without a token it runs logged out, without credentials on a store whose file never exists, and without a clock at one
// fixed time. As in CI, nobody answers a question; a spec that asks a person spreads the context with the askPerson of
// buildSpecPerson. An undefined field counts as left out, so a helper passes on what its spec left out.
export const buildSpecCommandContextFromFetch = (params: {
  cwd: string;
  env: Record<string, string>;
  registryUrl?: string;
  fetch: typeof fetch;
  store?: PackageStore;
  compilers?: CompilerStore;
  programs?: ProgramStore;
  approvals?: ProgramApprovals;
  keptPrograms?: KeptPrograms;
  commandFolderPath?: string;
  buildProofSystem?: CommandContext['buildProofSystem'];
  host?: CommandContext['host'] | undefined;
  token?: string | null;
  credentials?: CredentialsStore;
  now?: (() => Date) | undefined;
  loadStdin?: CommandContext['loadStdin'] | undefined;
  report: ReportCommandEvent;
  reportsRoutineLines?: boolean;
}): CommandContext =>
{
  const token = params.token ?? null;
  const registryUrl = params.registryUrl ?? SPEC_REGISTRY_URL;
  const registryReading = buildSpecRegistryReading({
    registryUrl: registryUrl,
    loginCall: formatLoginCall({ registryUrl: registryUrl, env: params.env }),
    token: token,
    // The token of a spec stands for a stored login.
    readingToken: findReadingToken({
      env: params.env,
      token: token === null ? null : { origin: 'login', secret: token },
    }),
    reportNotice: (text) => params.report({ kind: 'notice', text: text }),
  });

  return {
    cwd: params.cwd,
    env: params.env,
    bellVersion: SPEC_BELL_VERSION,
    registryUrl: registryUrl,
    registry: registryReading.openClient(params.fetch),
    registryReading: registryReading,
    token: token,
    fetch: params.fetch,
    offline: null,
    findRecordFault: () => null,
    credentials: params.credentials ?? createCredentialsStore('/nowhere/credentials.json'),
    store: params.store ?? createPackageStore('/nowhere/store'),
    compilers: params.compilers ?? createCompilerStore('/nowhere/compilers'),
    programs: params.programs ?? createProgramStore('/nowhere/programs'),
    approvals: params.approvals ?? createProgramApprovals('/nowhere/program-approvals.json'),
    keptPrograms: params.keptPrograms ?? createKeptPrograms('/nowhere/kept-programs'),
    commandFolderPath: params.commandFolderPath ?? '/nowhere/bin',
    buildProofSystem: params.buildProofSystem ?? refuseSpecProofSystem,
    host: params.host ?? SPEC_SUPPORTED_HOST,
    now: params.now ?? readFixedSpecTime,
    report: params.report,
    reportsRoutineLines: params.reportsRoutineLines ?? false,
    loadStdin: params.loadStdin ?? refuseSpecStdin,
    askPerson: null,
    programTerminal: null,
    protocolHost: null,
  };
};

export type SpecPerson = {
  askPerson: AskPerson;
  // Each as the person reads it, the question itself on the last line.
  questions: string[];
};

// A null answer ends the input. The edit happens while the question waits for its answer.
export const buildSpecPerson = (answer: string | null, editProject?: () => void | Promise<void>): SpecPerson =>
{
  const questions: string[] = [];

  return {
    askPerson: async (question) =>
    {
      questions.push(`${drawSpecPerson(() => question.blocks)}${question.question ?? ''}`);
      await editProject?.();

      return answer;
    },
    questions: questions,
  };
};

export type RecordingSpecContext = {
  context: CommandContext;
  // The URL of each request the registry client or the fetch of the context sent, in order.
  requestedUrls: string[];
  reportedEvents: CommandEvent[];
};

// A spec context that answers each request with the next of the answers and records it.
export const buildRecordingSpecContext = (params: {
  cwd: string;
  answers: Response[];
}): RecordingSpecContext =>
{
  const requestedUrls: string[] = [];
  const reportedEvents: CommandEvent[] = [];
  const answers = [...params.answers];

  const answerNext = (input: string | URL | Request): Promise<Response> =>
  {
    requestedUrls.push(input instanceof Request ? input.url : String(input));

    const answer = answers.shift();

    if (answer === undefined)
    {
      throw new Error(`the spec holds no answer for request ${requestedUrls.length}`);
    }

    return Promise.resolve(answer);
  };

  const context = buildSpecCommandContextFromFetch({
    cwd: params.cwd,
    env: {},
    fetch: answerNext,
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });

  return { context: context, requestedUrls: requestedUrls, reportedEvents: reportedEvents };
};

export type FakeRegistrySpecContext = {
  context: CommandContext;
  reportedEvents: CommandEvent[];
};

// A spec context whose registry client and fetch reach fakeRegistry, as does every client built over that fetch.
export const buildFakeRegistrySpecContext = (
  params: Partial<Omit<Parameters<typeof buildSpecCommandContextFromFetch>[0], 'fetch' | 'report'>>,
): FakeRegistrySpecContext =>
{
  const reportedEvents: CommandEvent[] = [];

  const context = buildSpecCommandContextFromFetch({
    cwd: '/project',
    env: {},
    ...params,
    fetch: fakeRegistry.fetch,
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });

  return { context: context, reportedEvents: reportedEvents };
};

// The text of each notice, one of blocks as a pipe, CI, or --json reads it.
export const listSpecNoticeTexts = (events: CommandEvent[]): string[] =>
{
  return events.flatMap((event) =>
  {
    if (event.kind === 'block-notice')
    {
      return [drawSpecPlain(() => event.blocks).trimEnd()];
    }

    return event.kind === 'notice' ? [event.text] : [];
  });
};

export const listSpecProgramLines = (events: CommandEvent[]): string[] =>
{
  return events.flatMap((event) => event.kind === 'program-output' ? [event.line] : []);
};

// The number of writes to the terminal, through console or the streams of the process, while run runs.
export const countTerminalWrites = async (run: () => Promise<unknown>): Promise<number> =>
{
  const spies = [
    vi.spyOn(process.stdout, 'write'),
    vi.spyOn(process.stderr, 'write'),
    vi.spyOn(console, 'log'),
    vi.spyOn(console, 'info'),
    vi.spyOn(console, 'warn'),
    vi.spyOn(console, 'error'),
    vi.spyOn(console, 'debug'),
  ];

  try
  {
    await run();

    return spies.reduce((count, spy) => count + spy.mock.calls.length, 0);
  }
  finally
  {
    for (const spy of spies)
    {
      spy.mockRestore();
    }
  }
};
