import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { CommandOptions } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';

import { DEFAULT_REGISTRY_URL, globalCommandOptions } from '@rattlebell/contract/commands';
import { versionSchema } from '@rattlebell/contract/versions';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';

import type {
  AskPerson,
  CommandContext,
  CommandEntry,
  CommandInput,
  CommandOutcome,
  CommandOutput,
  ProgramStreams,
  ProgramTerminal,
  ReportCommandEvent,
} from './command.ts';
import type { CredentialsStore } from './lib/credentials.ts';
import type { Block, OutputReader } from './output/blocks.ts';
import type { TerminalInput, TerminalOutput, TerminalScreens } from './terminal/index.ts';
import type { HostUser } from './toolchain/host.ts';
import type { UpdateNoticeSources } from './update-notice/notice.ts';

import { buildInvalidArgumentsError, buildParseArgsOptions, listCommandNames } from './command.ts';
import { commands } from './commands/index.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from './lib/compiler-store.ts';
import { createCredentialsStore, CREDENTIALS_FILE_NAME } from './lib/credentials.ts';
import { readProcessEnvironment } from './lib/process-environment.ts';
import { findProgramName, PROGRAM_NAME } from './lib/program-name.ts';
import { buildRegistryClient, parseRegistryUrl } from './lib/registry.ts';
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

// bell help <command> answers as bell <command> --help does.
const HELP_WORD = 'help';

const globalParseArgsOptions = buildParseArgsOptions(globalCommandOptions);

type BuildCommandContext = (params: {
  env: Record<string, string>;
  registryUrl: string;
  report: ReportCommandEvent;
  reportsRoutineLines: boolean;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}) => Promise<BellResult<CommandContext>>;

type GlobalOptions = {
  // The first two positionals, which hold the name of the command, of one word or two, without a leading help.
  commandWords: string[];
  json: boolean;
  verbose: boolean;
  // By --help or by the word help before the command.
  help: boolean;
  version: boolean;
};

type CommandLine = {
  // What bell reads for the name of the command and for options.
  ownArguments: string[];
  // What follows the first `--`, where nothing is an option of bell.
  separatedArguments: string[];
};

const ARGUMENT_SEPARATOR = '--';

const splitCommandLine = (argv: string[]): CommandLine =>
{
  const separatorIndex = argv.indexOf(ARGUMENT_SEPARATOR);

  return separatorIndex === -1
    ? { ownArguments: argv, separatedArguments: [] }
    : { ownArguments: argv.slice(0, separatorIndex), separatedArguments: argv.slice(separatorIndex + 1) };
};

// A first pass that knows only the global options, to find the command before its own options are known.
const readGlobalOptions = (ownArguments: string[]): GlobalOptions =>
{
  const parsed = parseArgs({
    args: ownArguments,
    options: globalParseArgsOptions,
    allowPositionals: true,
    strict: false,
  });

  const isHelpCommand = parsed.positionals[0] === HELP_WORD;
  const commandWords = isHelpCommand ? parsed.positionals.slice(1) : parsed.positionals;

  return {
    commandWords: commandWords.slice(0, 2),
    json: parsed.values['json'] === true,
    verbose: parsed.values['verbose'] === true,
    help: parsed.values['help'] === true || isHelpCommand,
    version: parsed.values['version'] === true,
  };
};

// An answer of bell itself, whose JSON result is its plain text.
const buildTextOutcome = (buildBlocks: (reader: OutputReader) => Block[]): CommandOutcome =>
{
  const plainBlocks = buildBlocks({ form: 'plain', isVerbose: false, platform: process.platform });

  return {
    success: true,
    value: { result: drawPlainBlocks(plainBlocks).trimEnd(), blocks: buildBlocks, exitStatus: 0 },
  };
};

const toCommandOutcome = (result: BellResult<CommandOutput>): CommandOutcome =>
{
  return result.success ? result : { ...result, view: null };
};

// The command whose name or alias matches the most leading words, so bell toolchain install x runs toolchain install
// with x, and bell i runs install.
const findCommandEntry = (commandEntries: CommandEntry[], commandWords: string[]): CommandEntry | null =>
{
  const twoWordName = commandWords.join(' ');
  const twoWordEntry = commandEntries.find((candidate) => listCommandNames(candidate).includes(twoWordName));

  if (twoWordEntry !== undefined)
  {
    return twoWordEntry;
  }

  const firstWord = commandWords[0] ?? '';

  return commandEntries.find((candidate) => listCommandNames(candidate).includes(firstWord)) ?? null;
};

const isParseArgsError = (error: unknown): error is TypeError =>
{
  return error instanceof TypeError && 'code' in error && typeof error.code === 'string'
    && error.code.startsWith('ERR_PARSE_ARGS');
};

type CommandArguments = {
  input: CommandInput<CommandOptions>;
  registry: string | null;
};

const parseOwnArguments = (
  entry: CommandEntry,
  ownArguments: string[],
): BellResult<ReturnType<typeof parseArgs>> =>
{
  try
  {
    return {
      success: true,
      value: parseArgs({
        args: ownArguments,
        options: { ...buildParseArgsOptions(entry.description.options), ...globalParseArgsOptions },
        allowPositionals: true,
        allowNegative: true,
        strict: true,
      }),
    };
  }
  catch (error)
  {
    if (!isParseArgsError(error))
    {
      throw error;
    }

    return { success: false, error: buildInvalidArgumentsError(entry, error.message) };
  }
};

const parseCommandArguments = (entry: CommandEntry, commandLine: CommandLine): BellResult<CommandArguments> =>
{
  const parsed = parseOwnArguments(entry, commandLine.ownArguments);

  if (!parsed.success)
  {
    return parsed;
  }

  // The first positionals are the words the command was called by, its name or its alias, which by the rule of an
  // alias in the catalogue has as many words as the name: one.
  const ownPositionals = parsed.value.positionals.slice(entry.name.split(' ').length);

  if (entry.description.programArgumentsStart === 'separator' && ownPositionals.length > 0)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        entry,
        `bell ${entry.name} takes the arguments of the program after --, but got before it: ${
          ownPositionals.join(' ')
        }.`,
      ),
    };
  }

  const positionals = [...ownPositionals, ...commandLine.separatedArguments];

  if (!entry.description.allowPositionals && positionals.length > 0)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        entry,
        `bell ${entry.name} takes no arguments, but got: ${positionals.join(' ')}.`,
      ),
    };
  }

  const values = parsed.value.values;
  const options = Object.fromEntries(
    Object.keys(entry.description.options).map((name) =>
    {
      const value = values[name];

      return [name, typeof value === 'string' || typeof value === 'boolean' ? value : null];
    }),
  );
  const registry = values['registry'];

  return {
    success: true,
    value: {
      input: { options: options, positionals: positionals },
      registry: typeof registry === 'string' ? registry : null,
    },
  };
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
  commandEntries: CommandEntry[];
  globals: GlobalOptions;
  buildContext: BuildCommandContext;
  report: ReportCommandEvent;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}): Promise<CommandOutcome> =>
{
  if (params.globals.version)
  {
    const version = await loadCliVersion();

    return buildTextOutcome((reader) => [buildNote(reader.form === 'person' ? `${PROGRAM_NAME} ${version}` : version)]);
  }

  if (params.globals.commandWords.length === 0)
  {
    const version = await loadCliVersion();

    return buildTextOutcome((reader) =>
    {
      return buildGeneralHelpBlocks({
        commandEntries: params.commandEntries,
        bellVersion: version,
        isWhole: params.globals.help,
        reader: reader,
      });
    });
  }

  const entry = findCommandEntry(params.commandEntries, params.globals.commandWords);

  if (entry === null)
  {
    const firstWord = params.globals.commandWords[0] ?? '';
    const startsCommandName = params.commandEntries.some((candidate) => candidate.name.startsWith(`${firstWord} `));
    const unknownName = startsCommandName ? params.globals.commandWords.join(' ') : firstWord;

    return { success: false, ...buildUnknownCommand(unknownName, params.commandEntries.map((known) => known.name)) };
  }

  if (params.globals.help)
  {
    return buildTextOutcome((reader) => buildCommandHelpBlocks(entry, reader));
  }

  const commandArguments = parseCommandArguments(entry, params.commandLine);

  if (!commandArguments.success)
  {
    return toCommandOutcome(commandArguments);
  }

  const registryUrl = parseRegistryUrl(
    commandArguments.value.registry ?? params.env['RATTLEBELL_REGISTRY'] ?? DEFAULT_REGISTRY_URL,
  );

  if (!registryUrl.success)
  {
    return toCommandOutcome(registryUrl);
  }

  const context = await params.buildContext({
    env: params.env,
    registryUrl: registryUrl.value,
    report: params.report,
    reportsRoutineLines: params.globals.json || params.globals.verbose,
    askPerson: params.askPerson,
    programTerminal: params.programTerminal,
  });

  if (!context.success)
  {
    return toCommandOutcome(context);
  }

  return toCommandOutcome(await entry.execute(commandArguments.value.input, context.value));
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
  const commandLine = splitCommandLine(params.argv);
  const globals = readGlobalOptions(commandLine.ownArguments);
  const personScreens = findPersonScreens({ isJson: globals.json, screens: params.screens, env: params.env });
  const noticeWanted = personScreens.stderr !== null
    && isUpdateNoticeWanted({ env: params.env, commandWords: globals.commandWords });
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
    commandEntries: params.commandEntries,
    globals: globals,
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

export const buildProcessContext: BuildCommandContext = async (params) =>
{
  const rattlebellHomePath = findRattlebellHomePath(params.env);
  const credentials = createCredentialsStore(join(rattlebellHomePath, CREDENTIALS_FILE_NAME));
  const token = await loadRegistryToken({ env: params.env, credentials: credentials, registryUrl: params.registryUrl });

  if (!token.success)
  {
    return token;
  }

  return {
    success: true,
    value: {
      cwd: process.cwd(),
      env: params.env,
      bellVersion: await loadCliVersion(),
      registryUrl: params.registryUrl,
      registry: buildRegistryClient({ registryUrl: params.registryUrl, fetch: fetch }, token.value),
      token: token.value,
      fetch: fetch,
      credentials: credentials,
      store: createPackageStore(join(rattlebellHomePath, STORE_FOLDER_NAME)),
      compilers: createCompilerStore(join(rattlebellHomePath, COMPILERS_FOLDER_NAME)),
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
      now: () => new Date(),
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
