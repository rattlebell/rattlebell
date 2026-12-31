import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { CommandContext } from './command.ts';
import type { ReadingToken } from './private-packages/reading-token.ts';
import type { HostUser } from './toolchain/host.ts';

import { COMPILERS_FOLDER_NAME, createCompilerStore } from './lib/compiler-store.ts';
import { createKeptPrograms, KEPT_PROGRAMS_FOLDER_NAME } from './lib/kept-programs.ts';
import { createProgramApprovals, PROGRAM_APPROVALS_FILE_NAME } from './lib/program-approvals.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from './lib/program-store.ts';
import { openRegistryAccess } from './lib/registry-access.ts';
import { buildRepeatingFetch } from './lib/registry-fetch.ts';
import { formatLoginCall } from './lib/registry.ts';
import { createPackageStore, STORE_FOLDER_NAME } from './lib/store.ts';
import { createRegistryReading } from './private-packages/registry-reading.ts';
import { loadPythonProbe } from './toolchain/python-probe.ts';

const loadCpuInfoText = async (): Promise<string | null> =>
{
  try
  {
    return await readFile('/proc/cpuinfo', 'utf8');
  }
  catch
  {
    return null;
  }
};

// process.getuid and process.getgid exist on POSIX only.
const findProcessUser = (): HostUser | null =>
{
  if (process.getuid === undefined || process.getgid === undefined)
  {
    return null;
  }

  return { userId: process.getuid(), groupId: process.getgid() };
};

// The folder install.sh and install.ps1 put bell into, by the same rule: an empty variable counts as not set.
const findCommandFolderPath = (env: Record<string, string>): string =>
{
  const folderPath = env['RATTLEBELL_BIN_DIR'] ?? '';

  return folderPath === '' ? join(homedir(), '.local', 'bin') : resolve(folderPath);
};

// What every command of one run of bell shares, whoever called it.
export type RunSettings = Pick<CommandContext, 'env' | 'registryUrl' | 'bellVersion'> & {
  isOffline: boolean;
  rattlebellHomePath: string;
  // A tool call of bell mcp reads private packages with it too, though its context carries no token that can change one.
  readingToken: ReadingToken | null;
};

type CallerPorts = Pick<
  CommandContext,
  | 'cwd'
  | 'token'
  | 'credentials'
  | 'fetch'
  | 'report'
  | 'reportsRoutineLines'
  | 'loadStdin'
  | 'askPerson'
  | 'programTerminal'
  | 'protocolHost'
>;

export const buildFolderContext = (params: RunSettings & CallerPorts): CommandContext =>
{
  const { rattlebellHomePath } = params;
  const storeFolderPath = join(rattlebellHomePath, STORE_FOLDER_NAME);
  const readClock = (): Date => new Date();
  const registryReading = createRegistryReading({
    registryUrl: params.registryUrl,
    loginCall: formatLoginCall(params),
    token: params.token,
    readingToken: params.readingToken,
    buildRepeatingFetch: buildRepeatingFetch,
    reportNotice: (text) => params.report({ kind: 'notice', text: text }),
  });

  return {
    cwd: params.cwd,
    env: params.env,
    bellVersion: params.bellVersion,
    registryUrl: params.registryUrl,
    registryReading: registryReading,
    token: params.token,
    ...openRegistryAccess({
      registryUrl: params.registryUrl,
      registryReading: registryReading,
      fetch: params.fetch,
      now: readClock,
      report: params.report,
      storeFolderPath: storeFolderPath,
      isOffline: params.isOffline,
    }),
    credentials: params.credentials,
    store: createPackageStore(storeFolderPath),
    compilers: createCompilerStore(join(rattlebellHomePath, COMPILERS_FOLDER_NAME)),
    programs: createProgramStore(join(rattlebellHomePath, PROGRAMS_FOLDER_NAME)),
    approvals: createProgramApprovals(join(rattlebellHomePath, PROGRAM_APPROVALS_FILE_NAME)),
    keptPrograms: createKeptPrograms(join(rattlebellHomePath, KEPT_PROGRAMS_FOLDER_NAME)),
    commandFolderPath: findCommandFolderPath(params.env),
    buildProofSystem: async (run) =>
    {
      const { createRouteProofSystem } = await import('./toolchain/proof-system.ts');

      return createRouteProofSystem({
        route: run.route,
        commandText: run.commandText,
        platform: process.platform,
        folderPath: params.cwd,
        env: params.env,
        reportNotice: (text) => params.report({ kind: 'notice', text: text }),
      });
    },
    host: {
      platform: process.platform,
      arch: process.arch,
      loadCpuInfoText: loadCpuInfoText,
      loadPythonProbe: () => loadPythonProbe(params.env),
      user: findProcessUser(),
    },
    now: readClock,
    report: params.report,
    reportsRoutineLines: params.reportsRoutineLines,
    loadStdin: params.loadStdin,
    askPerson: params.askPerson,
    programTerminal: params.programTerminal,
    protocolHost: params.protocolHost,
  };
};

export type BuildFolderContext = typeof buildFolderContext;
