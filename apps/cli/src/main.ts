import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { CommandOptions } from '@rattlebell/contract/commands';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';

import { buildCommandOptionRows, DEFAULT_REGISTRY_URL, globalCommandOptions } from '@rattlebell/contract/commands';
import { versionSchema } from '@rattlebell/contract/versions';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';

import type {
  AskPerson,
  CommandContext,
  CommandEntry,
  CommandInput,
  CommandOutput,
  ProgramStreams,
  ProgramTerminal,
  ReportCommandEvent,
} from './command.ts';
import type { CredentialsStore } from './lib/credentials.ts';
import type { TerminalInput, TerminalOutput, TerminalScreen } from './terminal/index.ts';
import type { HostUser } from './toolchain/host.ts';
import type { UpdateNoticeSources } from './update-notice/notice.ts';

import { buildInvalidArgumentsError, buildParseArgsOptions, listCommandNames } from './command.ts';
import { commands } from './commands/index.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from './lib/compiler-store.ts';
import { createCredentialsStore, CREDENTIALS_FILE_NAME } from './lib/credentials.ts';
import { readProcessEnvironment } from './lib/process-environment.ts';
import { buildRegistryClient, parseRegistryUrl } from './lib/registry.ts';
import { createPackageStore, STORE_FOLDER_NAME } from './lib/store.ts';
import { formatTextColumns } from './lib/text-columns.ts';
import {
  createAskPerson,
  createProgramTerminal,
  createTerminalRenderer,
  isPersonReadingStderr,
} from './terminal/index.ts';
import {
  findProcessScreen,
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

const GENERAL_USAGE = 'bell <command> [options]';

const globalParseArgsOptions = buildParseArgsOptions(globalCommandOptions);

type BuildCommandContext = (params: {
  env: Record<string, string>;
  registryUrl: string;
  report: ReportCommandEvent;
  askPerson: AskPerson | null;
  programTerminal: ProgramTerminal | null;
}) => Promise<BellResult<CommandContext>>;

type GlobalOptions = {
  // The first two positionals, which hold the name of the command, of one word or two.
  commandWords: string[];
  json: boolean;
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

  return {
    commandWords: parsed.positionals.slice(0, 2),
    json: parsed.values['json'] === true,
    help: parsed.values['help'] === true,
    version: parsed.values['version'] === true,
  };
};

// One line of a help block: a label, such as a command or an option, and the text for it.
type HelpRow = {
  label: string;
  text: string;
};

const formatHelpRows = (rows: HelpRow[]): string =>
{
  const lines = formatTextColumns(rows.map((row) => [row.label, row.text]));

  return lines.map((line) => `  ${line}`).join('\n');
};

const buildOptionHelpRows = (options: CommandOptions): HelpRow[] =>
{
  return buildCommandOptionRows(options).map((row) =>
  {
    return { label: row.flag, text: row.description };
  });
};

const environmentHelpRows: HelpRow[] = [
  { label: 'RATTLEBELL_TOKEN', text: 'A token that stands before the stored login, for a run in CI.' },
  { label: 'RATTLEBELL_REGISTRY', text: 'The registry, when --registry is left out.' },
  {
    label: 'RATTLEBELL_HOME',
    text: 'The folder of the store, the toolchains, and the credentials, by default ~/.rattlebell.',
  },
  { label: 'RATTLEBELL_ANIMATION', text: 'Set to off for plain lines on a terminal, in place of the animated line.' },
  { label: 'RATTLEBELL_UPDATE_NOTICE', text: 'Set to off to stop the check for a newer bell and its notice.' },
];

const formatGeneralHelp = (commandEntries: CommandEntry[]): string =>
{
  const commandRows = commandEntries.map((entry) =>
  {
    return { label: listCommandNames(entry).join(', '), text: entry.description.summary };
  });

  return `Usage: ${GENERAL_USAGE}

Commands:
${formatHelpRows(commandRows)}

Global options:
${formatHelpRows(buildOptionHelpRows(globalCommandOptions))}

Environment:
${formatHelpRows(environmentHelpRows)}`;
};

const formatUsageLines = (entry: CommandEntry): string =>
{
  const usageLine = `Usage: ${entry.description.usage}`;

  if (entry.description.alias === null)
  {
    return usageLine;
  }

  return `${usageLine}
Alias: bell ${entry.description.alias}`;
};

const formatCommandHelp = (entry: CommandEntry): string =>
{
  const usageBlock = `${formatUsageLines(entry)}

${entry.description.summary}`;
  const optionRows = buildOptionHelpRows(entry.description.options);

  if (optionRows.length === 0)
  {
    return usageBlock;
  }

  return `${usageBlock}

Options:
${formatHelpRows(optionRows)}`;
};

const buildTextOutcome = (text: string): BellResult<CommandOutput> =>
{
  return { success: true, value: { result: text, text: text, exitStatus: 0 } };
};

const buildUnknownCommandError = (commandName: string, commandEntries: CommandEntry[]): BellError =>
{
  const names = commandEntries.map((entry) => entry.name).join(', ');

  return {
    code: 'invalid-request',
    message: `"${commandName}" is not a command of bell.`,
    fix: `Call bell as ${GENERAL_USAGE}, with one of these commands: ${names}. Run bell --help for what each does.`,
  };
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

  if (entry.description.takesProgramArguments === true && ownPositionals.length > 0)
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
}): Promise<BellResult<CommandOutput>> =>
{
  if (params.globals.version)
  {
    return buildTextOutcome(await loadCliVersion());
  }

  if (params.globals.commandWords.length === 0)
  {
    return buildTextOutcome(formatGeneralHelp(params.commandEntries));
  }

  const entry = findCommandEntry(params.commandEntries, params.globals.commandWords);

  if (entry === null)
  {
    const firstWord = params.globals.commandWords[0] ?? '';
    const startsCommandName = params.commandEntries.some((candidate) => candidate.name.startsWith(`${firstWord} `));
    const unknownName = startsCommandName ? params.globals.commandWords.join(' ') : firstWord;

    return { success: false, error: buildUnknownCommandError(unknownName, params.commandEntries) };
  }

  if (params.globals.help)
  {
    return buildTextOutcome(formatCommandHelp(entry));
  }

  const commandArguments = parseCommandArguments(entry, params.commandLine);

  if (!commandArguments.success)
  {
    return commandArguments;
  }

  const registryUrl = parseRegistryUrl(
    commandArguments.value.registry ?? params.env['RATTLEBELL_REGISTRY'] ?? DEFAULT_REGISTRY_URL,
  );

  if (!registryUrl.success)
  {
    return registryUrl;
  }

  const context = await params.buildContext({
    env: params.env,
    registryUrl: registryUrl.value,
    report: params.report,
    askPerson: params.askPerson,
    programTerminal: params.programTerminal,
  });

  if (!context.success)
  {
    return context;
  }

  return entry.execute(commandArguments.value.input, context.value);
};

export const runBell = async (params: {
  argv: string[];
  env: Record<string, string>;
  commandEntries: CommandEntry[];
  output: TerminalOutput;
  // The terminal that shows stderr; null when stderr is a file or a pipe.
  screen: TerminalScreen | null;
  // The terminal behind stdin; null when stdin is a file or a pipe.
  terminalInput: TerminalInput | null;
  programStreams: ProgramStreams;
  // A value from 0 up to 1 that picks the animation of the run.
  animationSeed: number;
  buildContext: BuildCommandContext;
  updateNotice: UpdateNoticeSources;
}): Promise<number> =>
{
  const commandLine = splitCommandLine(params.argv);
  const globals = readGlobalOptions(commandLine.ownArguments);
  const noticeWanted = isPersonReadingStderr({ isJson: globals.json, screen: params.screen, env: params.env })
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
    screen: params.screen,
    env: params.env,
    output: params.output,
    seed: params.animationSeed,
  });
  const askPerson = createAskPerson({
    isJson: globals.json,
    screen: params.screen,
    input: params.terminalInput,
    env: params.env,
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
        screen: params.screen,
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
    screen: findProcessScreen(),
    terminalInput: findProcessTerminalInput(),
    programStreams: getProcessProgramStreams(),
    animationSeed: Math.random(),
    buildContext: buildProcessContext,
    updateNotice: updateNotice,
  });
};
