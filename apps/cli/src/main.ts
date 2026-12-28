import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { versionSchema } from '@rattlebell/contract/versions';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';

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
  ReportCommandEvent,
} from './command.ts';
import type { CredentialsStore } from './lib/credentials.ts';
import type { Block, OutputReader } from './output/blocks.ts';
import type { TerminalInput, TerminalOutput, TerminalScreens } from './terminal/index.ts';
import type { HostUser } from './toolchain/host.ts';
import type { UpdateNoticeSources } from './update-notice/notice.ts';

import { parseCommandArguments, readCommandLine } from './command-line.ts';
import { commands } from './commands/index.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from './lib/compiler-store.ts';
import { createCredentialsStore, CREDENTIALS_FILE_NAME } from './lib/credentials.ts';
import { createKeptPrograms, KEPT_PROGRAMS_FOLDER_NAME } from './lib/kept-programs.ts';
import { formatOfflineAge, isOfflineChosen } from './lib/offline.ts';
import { readProcessEnvironment } from './lib/process-environment.ts';
import { createProgramApprovals, PROGRAM_APPROVALS_FILE_NAME } from './lib/program-approvals.ts';
import { findProgramName, PROGRAM_NAME } from './lib/program-name.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from './lib/program-store.ts';
import { openRegistryAccess } from './lib/registry-access.ts';
import { parseRegistryUrl } from './lib/registry.ts';
import { quoteShellArgument } from './lib/shell-arguments.ts';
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
} from './terminal/index.ts';
import {
  findProcessScreens,
  findProcessTerminalInput,
  getProcessProgramStreams,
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
import { findUpdateCommand } from './update-notice/update-command.ts';

type BuildCommandContext = (params: {
  env: Record<string, string>;
  registryUrl: string;
  isOffline: boolean;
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
    value: { result: drawPlainBlocks(plainBlocks).trimEnd(), blocks: buildBlocks, exitStatus: 0 },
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

const loadCliVersion = async (): Promise<Version> =>
{
  // The bundle in dist/ and the source in src/ both sit one folder below package.json.
  return versionSchema.parse(await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')));
};

// The notice of a newer bell is no part of the command, so a version that cannot be read or parsed means no notice.
const loadRunningVersion = (): Promise<Version | null> =>
{
  return loadCliVersion().catch(() => null);
};

const dispatchCommand = async (params: {
  commandLine: CommandLine;
  env: Record<string, string>;
  isOffline: boolean;
  commandEntries: CommandEntry[];
  buildContext: BuildCommandContext;
  report: ReportCommandEvent;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}): Promise<CommandOutcome> =>
{
  const { globals, commandWords, entry } = params.commandLine;

  if (globals.version)
  {
    const version = await loadCliVersion();

    return buildTextOutcome((reader) => [buildNote(reader.form === 'person' ? `${PROGRAM_NAME} ${version}` : version)]);
  }

  if (commandWords.length === 0)
  {
    const version = await loadCliVersion();

    return buildTextOutcome((reader) =>
    {
      return buildGeneralHelpBlocks({
        commandEntries: params.commandEntries,
        bellVersion: version,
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
      ...buildUnknownCommand(unknownName, params.commandEntries.map((known) => known.name)),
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

  const context = await params.buildContext({
    env: params.env,
    registryUrl: registryUrl.value,
    isOffline: params.isOffline,
    report: params.report,
    reportsRoutineLines: globals.json || globals.verbose,
    askPerson: params.askPerson,
    programTerminal: params.programTerminal,
  });

  if (!context.success)
  {
    return toCommandOutcome(context, null);
  }

  const result = await entry.execute(commandArguments.value.input, context.value);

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
  buildContext: BuildCommandContext;
  updateNotice: UpdateNoticeSources;
}): Promise<number> =>
{
  const commandLine = readCommandLine(params.argv, params.commandEntries);
  const { globals, commandWords } = commandLine;
  const isOffline = isOfflineChosen(globals.offline, params.env);
  const personScreens = findPersonScreens({ isJson: globals.json, screens: params.screens, env: params.env });
  const noticeWanted = personScreens.stderr !== null
    && isUpdateNoticeWanted({ env: params.env, commandWords: commandWords, isOffline: isOffline });
  const runningVersion = noticeWanted ? await loadRunningVersion() : null;
  const startedNotice = runningVersion === null
    ? null
    : await startUpdateNotice({
      sources: params.updateNotice,
      pace: globals.version ? askedVersionPace : besideCommandPace,
      runningVersion: runningVersion,
    });
  const renderer = createTerminalRenderer({
    isJson: globals.json,
    screens: personScreens,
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
    buildContext: params.buildContext,
    report: renderer.renderEvent,
    askPerson: askPerson,
    programTerminal: globals.json
      ? null
      : createProgramTerminal({
        streams: params.programStreams,
        personScreen: personScreens.stderr,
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
  return resolve(env['RATTLEBELL_HOME'] ?? join(homedir(), '.rattlebell'));
};

// The folder install.sh links bell into, by the same rule: an empty variable counts as not set.
const findCommandFolderPath = (env: Record<string, string>): string =>
{
  const folderPath = env['RATTLEBELL_BIN_DIR'] ?? '';

  return folderPath === '' ? join(homedir(), '.local', 'bin') : resolve(folderPath);
};

export const buildProcessContext: BuildCommandContext = async (params) =>
{
  const rattlebellHomePath = findRattlebellHomePath(params.env);
  const credentials = createCredentialsStore(join(rattlebellHomePath, CREDENTIALS_FILE_NAME));
  const token = await loadRegistryToken({ env: params.env, credentials: credentials, registryUrl: params.registryUrl });

  if (!token.success)
  {
    return token;
  }

  const storeFolderPath = join(rattlebellHomePath, STORE_FOLDER_NAME);
  const readClock = (): Date => new Date();

  return {
    success: true,
    value: {
      cwd: process.cwd(),
      env: params.env,
      bellVersion: await loadCliVersion(),
      registryUrl: params.registryUrl,
      token: token.value,
      ...openRegistryAccess({
        registryUrl: params.registryUrl,
        token: token.value,
        fetch: fetch,
        now: readClock,
        report: params.report,
        storeFolderPath: storeFolderPath,
        isOffline: params.isOffline,
      }),
      credentials: credentials,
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
          env: params.env,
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
      askPerson: params.askPerson,
      programTerminal: params.programTerminal,
    },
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

export const runBellProcess = async (): Promise<void> =>
{
  const env = readProcessEnvironment();
  const updateNotice = createUpdateNoticeSources({
    checkFilePath: join(findRattlebellHomePath(env), UPDATE_CHECK_FILE_NAME),
    distTagsUrl: NPM_DIST_TAGS_URL,
    env: env,
    updateCommand: findUpdateCommand(import.meta.url),
  });

  process.exitCode = await runBell({
    argv: process.argv.slice(2),
    env: env,
    commandEntries: commands,
    output: processTerminalOutput,
    screens: findProcessScreens(),
    terminalInput: findProcessTerminalInput(),
    programStreams: getProcessProgramStreams(),
    programName: findProgramName({ env: env, scriptPath: process.argv[1] ?? '' }),
    animationSeed: Math.random(),
    buildContext: buildProcessContext,
    updateNotice: updateNotice,
  });
};
