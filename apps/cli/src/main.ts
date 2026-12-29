import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandLine } from './command-line.ts';
import type {
  AskPerson,
  CommandContext,
  CommandEntry,
  CommandOutcome,
  CommandOutput,
  OfflineAge,
  ProgramStreams,
  ProgramTerminal,
  ProtocolHost,
  ReportCommandEvent,
} from './command.ts';
import type { BellInstall } from './lib/bell-install.ts';
import type { CredentialsStore } from './lib/credentials.ts';
import type { Block, OutputReader } from './output/blocks.ts';
import type { TerminalInput, TerminalOutput, TerminalScreens } from './terminal/index.ts';
import type { HostUser } from './toolchain/host.ts';
import type { ProgramCommand, UpdateNoticeSources } from './update-notice/notice.ts';

import manifest from '../package.json' with { type: 'json' };
import { findGlobalOptionsError, parseCommandArguments, readCommandLine } from './command-line.ts';
import { commands } from './commands/index.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from './lib/compiler-store.ts';
import { createCredentialsStore, CREDENTIALS_FILE_NAME } from './lib/credentials.ts';
import { buildEndingFetch } from './lib/ending-fetch.ts';
import { createKeptPrograms, KEPT_PROGRAMS_FOLDER_NAME } from './lib/kept-programs.ts';
import { formatOfflineAge, isOfflineChosen } from './lib/offline.ts';
import { readProcessEnvironment } from './lib/process-environment.ts';
import { createProgramApprovals, PROGRAM_APPROVALS_FILE_NAME } from './lib/program-approvals.ts';
import { findProgramName, PROGRAM_NAME } from './lib/program-name.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from './lib/program-store.ts';
import { openRegistryAccess } from './lib/registry-access.ts';
import { buildRegistryFetch } from './lib/registry-fetch.ts';
import { parseRegistryUrl } from './lib/registry.ts';
import { quoteShellArgument } from './lib/shell-arguments.ts';
import { catchFirstStopSignal } from './lib/stop-signal.ts';
import { createPackageStore, STORE_FOLDER_NAME } from './lib/store.ts';
import { buildNote } from './output/blocks.ts';
import { buildCommandHelpBlocks, buildGeneralHelpBlocks } from './output/help.ts';
import { buildUnknownCommand } from './output/unknown-command.ts';
import {
  createAskPerson,
  createProgramTerminal,
  createTerminalRenderer,
  drawPlainBlocks,
  findPersonScreens,
  isPlainChosen,
  toDocumentedEvent,
} from './terminal/index.ts';
import {
  findProcessScreens,
  findProcessTerminalInput,
  getProcessProgramStreams,
  loadProcessStdin,
  openProcessStreams,
  processTerminalOutput,
} from './terminal/process-terminal.ts';
import { createRouteProofSystem } from './toolchain/proof-system.ts';
import { loadPythonProbe } from './toolchain/python-probe.ts';
import { createUpdateNoticeSources, NPM_DIST_TAGS_URL, startUpdateNotice } from './update-notice/notice.ts';
import {
  askedVersionPace,
  besideCommandPace,
  isUpdateNoticeWanted,
  UPDATE_CHECK_FILE_NAME,
} from './update-notice/rules.ts';

const runningVersion = versionSchema.parse(manifest.version);

type BuildCommandContext = (params: {
  env: Record<string, string>;
  registryUrl: string;
  isOffline: boolean;
  // Whether the streams of bell hold its events and its outcome as JSON.
  isJson: boolean;
  report: ReportCommandEvent;
  reportsRoutineLines: boolean;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}) => Promise<BellResult<CommandContext>>;

// An answer of bell itself, whose JSON result is its plain text.
const buildTextOutcome = (buildBlocks: (reader: OutputReader) => Block[]): CommandOutcome =>
{
  const plainBlocks = buildBlocks({ form: 'plain', isVerbose: false, platform: process.platform });

  return {
    success: true,
    value: {
      result: drawPlainBlocks(plainBlocks).trimEnd(),
      blocks: buildBlocks,
      exitStatus: 0,
      annotations: [],
    },
    offlineAge: null,
  };
};

const toCommandOutcome = (result: BellResult<CommandOutput>, offlineAge: OfflineAge | null): CommandOutcome =>
{
  return result.success
    ? { ...result, offlineAge: offlineAge }
    : { ...result, view: null, offlineAge: offlineAge };
};

const findOfflineAge = (context: Pick<CommandContext, 'offline' | 'now'>): OfflineAge | null =>
{
  const loadedAt = context.offline?.getOldestLoadTime() ?? null;

  return loadedAt === null ? null : { asOf: loadedAt, text: formatOfflineAge(loadedAt, context.now()) };
};

const buildVersionText = (form: OutputReader['form'], install: BellInstall): string =>
{
  if (form !== 'person')
  {
    return runningVersion;
  }

  const personText = `${PROGRAM_NAME} ${runningVersion}`;

  return install.description === null ? personText : `${personText}, ${install.description}`;
};

// A literal tilde would create a folder inside the project, including the credentials and the store.
const hasUnexpandedHome = (env: Record<string, string>): boolean =>
{
  return /^~(?:[/\\]|$)/u.test(env['RATTLEBELL_HOME'] ?? '');
};

const dispatchCommand = async (params: {
  commandLine: CommandLine;
  env: Record<string, string>;
  isOffline: boolean;
  commandEntries: CommandEntry[];
  install: BellInstall;
  buildContext: BuildCommandContext;
  report: ReportCommandEvent;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}): Promise<CommandOutcome> =>
{
  const { globals, commandWords, entry } = params.commandLine;

  if (commandWords.length === 0)
  {
    const error = findGlobalOptionsError(params.commandLine.ownArguments);

    if (error !== null)
    {
      return toCommandOutcome({ success: false, error: error }, null);
    }
  }

  if (globals.version)
  {
    return buildTextOutcome((reader) => [buildNote(buildVersionText(reader.form, params.install))]);
  }

  if (commandWords.length === 0)
  {
    return buildTextOutcome((reader) =>
    {
      return buildGeneralHelpBlocks({
        commandEntries: params.commandEntries,
        bellVersion: runningVersion,
        isWhole: globals.help,
        reader: reader,
      });
    });
  }

  if (entry === null)
  {
    const firstWord = commandWords[0] ?? '';
    const startsCommandName = params.commandEntries.some((candidate) => candidate.name.startsWith(`${firstWord} `));
    const unknownName = startsCommandName ? commandWords.join(' ') : firstWord;

    return {
      success: false,
      ...buildUnknownCommand(
        unknownName,
        params.commandEntries.map((known) => known.name),
        params.commandLine.hasMachineFormFlag,
      ),
      offlineAge: null,
    };
  }

  if (globals.help)
  {
    return buildTextOutcome((reader) =>
    {
      return buildCommandHelpBlocks({ entry: entry, commandEntries: params.commandEntries, reader: reader });
    });
  }

  const commandArguments = parseCommandArguments(entry, params.commandLine);

  if (!commandArguments.success)
  {
    return toCommandOutcome(commandArguments, null);
  }

  const registryUrl = parseRegistryUrl(
    commandArguments.value.registry ?? params.env['RATTLEBELL_REGISTRY'] ?? DEFAULT_REGISTRY_URL,
  );

  if (!registryUrl.success)
  {
    return toCommandOutcome(registryUrl, null);
  }

  if (hasUnexpandedHome(params.env))
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: 'RATTLEBELL_HOME starts with a literal ~, which the shell did not expand.',
        fix: 'Set RATTLEBELL_HOME to an absolute path or unset it to use the default folder.',
      },
      view: null,
      offlineAge: null,
    };
  }

  const context = await params.buildContext({
    env: params.env,
    registryUrl: registryUrl.value,
    isOffline: params.isOffline,
    isJson: globals.json,
    report: params.report,
    reportsRoutineLines: globals.json || globals.verbose,
    askPerson: params.askPerson,
    programTerminal: params.programTerminal,
  });

  if (!context.success)
  {
    return toCommandOutcome(context, null);
  }

  const result = await entry.execute(commandArguments.value.input, context.value).finally(
    context.value.compilers.release,
  );

  // Read once the command ended, since each saved answer it took counts.
  return toCommandOutcome(result, findOfflineAge(context.value));
};

export const runBell = async (params: {
  argv: string[];
  env: Record<string, string>;
  commandEntries: CommandEntry[];
  output: TerminalOutput;
  screens: TerminalScreens;
  // The terminal behind stdin; null when stdin is a file or a pipe.
  terminalInput: TerminalInput | null;
  programStreams: ProgramStreams;
  // The name the person called bell by.
  programName: string;
  // A value from 0 up to 1 that picks the animation of the run.
  animationSeed: number;
  install: BellInstall;
  buildContext: BuildCommandContext;
  updateNotice: UpdateNoticeSources;
}): Promise<number> =>
{
  const commandLine = readCommandLine(params.argv, params.commandEntries);
  const { globals, commandWords } = commandLine;
  const isOffline = isOfflineChosen(globals.offline, params.env);
  const personScreens = findPersonScreens({ isJson: globals.json, screens: params.screens, env: params.env });
  // A plain terminal still has a person who can read a question and type the answer.
  const isPlain = isPlainChosen(globals.plain, params.env);
  const displayScreens = isPlain ? { stdout: null, stderr: null } : personScreens;
  const noticeWanted = personScreens.stderr !== null
    && !hasUnexpandedHome(params.env)
    && isUpdateNoticeWanted({ env: params.env, commandWords: commandWords, isOffline: isOffline });
  const startedNotice = noticeWanted
    ? await startUpdateNotice({
      sources: params.updateNotice,
      pace: globals.version ? askedVersionPace : besideCommandPace,
      runningVersion: runningVersion,
      updateText: params.install.updateText,
    })
    : null;
  const renderer = createTerminalRenderer({
    isJson: globals.json,
    screens: displayScreens,
    env: params.env,
    output: params.output,
    call: {
      programName: params.programName,
      command: params.argv.map(quoteShellArgument).join(' '),
      isVerbose: globals.verbose,
      platform: process.platform,
    },
    seed: params.animationSeed,
  });
  const askPerson = createAskPerson({
    isPlain: isPlain,
    screen: personScreens.stderr,
    input: params.terminalInput,
    output: params.output,
    programName: params.programName,
    renderer: renderer,
  });

  // An outcome closes the renderer itself. A command that throws has none, so the renderer closes here, and nothing
  // of it stands where the stack trace starts.
  const outcome = await dispatchCommand({
    commandLine: commandLine,
    env: params.env,
    isOffline: isOffline,
    commandEntries: params.commandEntries,
    install: params.install,
    buildContext: params.buildContext,
    report: renderer.renderEvent,
    askPerson: askPerson,
    programTerminal: globals.json
      ? null
      : createProgramTerminal({
        streams: params.programStreams,
        personScreen: displayScreens.stderr,
        screen: params.screens.stderr,
        output: params.output,
        renderer: renderer,
      }),
  }).catch((error: unknown) =>
  {
    renderer.close();

    throw error;
  });

  // Written before the wait for npm, so the person reads the outcome at once and keeps it when they interrupt the wait.
  renderer.renderOutcome(outcome);

  const notice = startedNotice === null ? null : await startedNotice.finish();

  if (notice !== null)
  {
    renderer.renderEvent({ kind: 'notice', text: notice });
  }

  return outcome.success ? outcome.value.exitStatus : 1;
};

// A run in CI has no credentials file and carries its token in RATTLEBELL_TOKEN, which a CI system sets to an empty
// text when its secret is missing.
export const loadRegistryToken = (params: {
  env: Record<string, string>;
  credentials: CredentialsStore;
  registryUrl: string;
}): Promise<BellResult<string | null>> =>
{
  const environmentToken = params.env['RATTLEBELL_TOKEN'] ?? '';

  if (environmentToken !== '')
  {
    return Promise.resolve({ success: true, value: environmentToken });
  }

  return params.credentials.loadToken(params.registryUrl);
};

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

// Absolute also for a relative variable, since a run of the compiler starts in another folder than bell.
const findRattlebellHomePath = (env: Record<string, string>): string =>
{
  const folderPath = env['RATTLEBELL_HOME'] ?? '';

  return folderPath === '' ? join(homedir(), '.rattlebell') : resolve(folderPath);
};

// The folder install.sh and install.ps1 put bell into, by the same rule: an empty variable counts as not set.
const findCommandFolderPath = (env: Record<string, string>): string =>
{
  const folderPath = env['RATTLEBELL_BIN_DIR'] ?? '';

  return folderPath === '' ? join(homedir(), '.local', 'bin') : resolve(folderPath);
};

const createProcessCredentials = (env: Record<string, string>): CredentialsStore =>
{
  return createCredentialsStore(join(findRattlebellHomePath(env), CREDENTIALS_FILE_NAME));
};

// What every command of one run of bell shares, whoever called it.
type RunSettings = Pick<CommandContext, 'env' | 'registryUrl'> & { isOffline: boolean; };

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

const buildFolderContext = (params: RunSettings & CallerPorts): CommandContext =>
{
  const rattlebellHomePath = findRattlebellHomePath(params.env);
  const storeFolderPath = join(rattlebellHomePath, STORE_FOLDER_NAME);
  const readClock = (): Date => new Date();

  return {
    cwd: params.cwd,
    env: params.env,
    bellVersion: runningVersion,
    registryUrl: params.registryUrl,
    token: params.token,
    ...openRegistryAccess({
      registryUrl: params.registryUrl,
      token: params.token,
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
    buildProofSystem: (run) =>
    {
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

const refuseCallStdin = (): Promise<never> =>
{
  return Promise.reject(new Error('The stdin of bell belongs to the protocol, so no call of a client reads it.'));
};

const refuseCallCredentials = (): Promise<never> =>
{
  return Promise.reject(new Error('The login belongs to the person, so no call of a client reads or changes it.'));
};

const callCredentials: CredentialsStore = {
  loadToken: refuseCallCredentials,
  saveToken: refuseCallCredentials,
  deleteToken: refuseCallCredentials,
};

const removeRegistryToken = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== 'RATTLEBELL_TOKEN'));
};

const buildProtocolHost = (settings: RunSettings, fetchRegistry: typeof fetch): ProtocolHost =>
{
  const callSettings: RunSettings = { ...settings, env: removeRegistryToken(settings.env) };

  return {
    openConnection: () =>
    {
      return { ...openProcessStreams(), stopSignal: catchFirstStopSignal() };
    },
    openCallContext: (call) =>
    {
      return buildFolderContext({
        ...callSettings,
        cwd: call.folderPath,
        token: null,
        credentials: callCredentials,
        fetch: buildEndingFetch(fetchRegistry, call.signal),
        report: (event) =>
        {
          call.report(toDocumentedEvent(event));
        },
        // As under --json, since a program reads the lines here too.
        reportsRoutineLines: true,
        loadStdin: refuseCallStdin,
        askPerson: null,
        programTerminal: null,
        protocolHost: null,
      });
    },
  };
};

export const buildProcessContext = async (
  params: Parameters<BuildCommandContext>[0],
  startRequest: typeof fetch = fetch,
): Promise<BellResult<CommandContext>> =>
{
  const credentials = createProcessCredentials(params.env);
  const token = await loadRegistryToken({
    env: params.env,
    credentials: credentials,
    registryUrl: params.registryUrl,
  });

  if (!token.success)
  {
    return token;
  }

  const settings: RunSettings = { env: params.env, registryUrl: params.registryUrl, isOffline: params.isOffline };
  const fetchRegistry = buildRegistryFetch(startRequest, settings.registryUrl);

  return {
    success: true,
    value: buildFolderContext({
      ...settings,
      cwd: process.cwd(),
      token: token.value,
      credentials: credentials,
      fetch: fetchRegistry,
      report: params.report,
      reportsRoutineLines: params.reportsRoutineLines,
      loadStdin: loadProcessStdin,
      askPerson: params.askPerson,
      programTerminal: params.programTerminal,
      protocolHost: params.isJson ? null : buildProtocolHost(settings, fetchRegistry),
    }),
  };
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

// The copy of bell that runs, as its entry knows it.
export type BellCopy = {
  install: BellInstall;
  programCommand: ProgramCommand;
};

export const runBellProcess = async (copy: BellCopy, startRequest: typeof fetch): Promise<void> =>
{
  const env = readProcessEnvironment();
  const updateNotice = createUpdateNoticeSources({
    checkFilePath: join(findRattlebellHomePath(env), UPDATE_CHECK_FILE_NAME),
    distTagsUrl: NPM_DIST_TAGS_URL,
    env: env,
    programCommand: copy.programCommand,
  });

  process.exitCode = await runBell({
    argv: process.argv.slice(2),
    env: env,
    commandEntries: commands,
    output: processTerminalOutput,
    screens: findProcessScreens(),
    terminalInput: findProcessTerminalInput(),
    programStreams: getProcessProgramStreams(),
    programName: findProgramName({ env: env, calledPath: process.argv[1] ?? '' }),
    animationSeed: Math.random(),
    install: copy.install,
    buildContext: (params) => buildProcessContext(params, startRequest),
    updateNotice: updateNotice,
  });
};
