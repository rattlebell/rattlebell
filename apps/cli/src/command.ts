import type { Readable, Writable } from 'node:stream';
import type { ParseArgsOptionDescriptor, ParseArgsOptionsConfig } from 'node:util';

import type { CommandError } from '@rattlebell/contract/command-json';
import type {
  CommandCatalogue,
  CommandDescription,
  CommandName,
  CommandOption,
  CommandOptions,
} from '@rattlebell/contract/commands';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type { ProofSystem } from '@rattlebell/proof-system/proof-system';

import { commandCatalogue, machineFormOptions } from '@rattlebell/contract/commands';

import type { CompilerStore } from './lib/compiler-store.ts';
import type { CredentialsStore } from './lib/credentials.ts';
import type { KeptPrograms } from './lib/kept-programs.ts';
import type { OfflineRun } from './lib/offline.ts';
import type { ProgramApprovals } from './lib/program-approvals.ts';
import type { ProgramStore } from './lib/program-store.ts';
import type { PackageStore } from './lib/store.ts';
import type { Block, OutputReader } from './output/blocks.ts';
import type { ErrorView } from './output/error-view.ts';
import type { ReadingClient } from './private-packages/reading-client.ts';
import type { RegistryReading } from './private-packages/registry-reading.ts';
import type { CompilerCommandText, CompilerRoute, HostUser, PythonProbe } from './toolchain/host.ts';

type CommandEventNotice = {
  kind: 'notice';
  text: string;
};

// A notice of more than sentences, such as the plan of a step. --json writes it as a notice whose text is the plain
// drawing, so a script reads one kind.
type CommandEventBlockNotice = {
  kind: 'block-notice';
  blocks: Block[];
};

type CommandEventDeviceCode = {
  kind: 'device-code';
  userCode: string;
  verificationUrl: string;
};

// What the command does until its next activity or its outcome.
export type CommandEventActivity = {
  kind: 'activity';
  label: string;
  // Counts items unless it gives a unit. A byte count measures the transfer alone.
  progress: { done: number; total: number; unit?: 'bytes'; } | null;
};

export type CommandEventCompilerOutput = {
  kind: 'compiler-output';
  // No code here reads it: --json prints an event as it stands, and scripts rely on the fields of docs/json-output.md.
  stream: 'stderr';
  line: string;
};

// A line of the program bell run or bell x started, under --json alone: else the program writes to the streams of bell itself.
type CommandEventProgramOutput = {
  kind: 'program-output';
  stream: 'stdout' | 'stderr';
  line: string;
};

// What a command shows while it runs, and the notice of a newer bell, which runBell shows after the outcome; the folder
// terminal alone writes them.
export type CommandEvent =
  | CommandEventNotice
  | CommandEventBlockNotice
  | CommandEventDeviceCode
  | CommandEventActivity
  | CommandEventCompilerOutput
  | CommandEventProgramOutput;

// An event of the kinds docs/json-output.md names, which hold no blocks.
export type DocumentedCommandEvent = Exclude<CommandEvent, CommandEventBlockNotice>;

export type ReportCommandEvent = (event: CommandEvent) => void;

export type PersonQuestion = {
  // What the person reads before they answer.
  blocks: Block[];
  // Stands on the line they type on; null where the blocks say what an answer does.
  question: string | null;
};

// Shows the question and answers the line the person typed, null when they ended the input without one.
export type AskPerson = (question: PersonQuestion) => Promise<string | null>;

// The streams of bell as a program bell starts takes them over.
export type ProgramStreams = {
  // Whether stdin and stdout are both a terminal.
  isInteractive: boolean;
  // Whether a terminal stands behind one of the streams, which sends Ctrl+C to bell and the program alike.
  isInterruptShared: boolean;
};

export type ProgramTerminal = ProgramStreams & {
  // Takes off the screen what bell keeps there, before the program writes to it.
  release: () => void;
  // Writes a line of bell on stderr while the program runs.
  writeLine: (text: string) => void;
};

// The streams of bell while a client speaks a protocol on them.
export type ProtocolConnection = {
  input: Readable;
  output: Writable;
  // Aborts at the first signal that asks bell to end; the same one again ends it at once.
  stopSignal: AbortSignal;
};

// What a command needs that answers the calls of a client, each of which runs other commands.
export type ProtocolHost = {
  // Called once; from then on nothing but the client reads stdout, and bell no longer ends by its first signal.
  openConnection: () => ProtocolConnection;
  // The context of the commands of one call: without a person, a terminal, and a token, whatever bell itself has. Its
  // requests end with the signal.
  openCallContext: (call: {
    folderPath: string;
    report: (event: DocumentedCommandEvent) => void;
    signal: AbortSignal;
  }) => CommandContext;
};

export type CommandContext = {
  cwd: string;
  env: Record<string, string>;
  bellVersion: Version;
  registryUrl: string;
  // A client of registryReading. Its member routes carry the token private packages are read with, which can stand where
  // token is null; every other route carries token.
  registry: ReadingClient;
  // Opens every other client that reads packages in this run, and says which of them are private.
  registryReading: RegistryReading;
  // The token of RATTLEBELL_TOKEN, else the stored token of registryUrl; null when there is none.
  token: string | null;
  // For a request outside the registry client, such as the PUT of an upload.
  fetch: typeof fetch;
  // null for a run that may use the network. In a run offline, registry answers a package document and the list of the
  // toolchains from the store, and it and fetch refuse every other request without sending it.
  offline: OfflineRun | null;
  // Why a later run offline would not take an answer the registry gave this run, for the first such answer.
  findRecordFault: () => BellError | null;
  credentials: CredentialsStore;
  store: PackageStore;
  compilers: CompilerStore;
  programs: ProgramStore;
  approvals: ProgramApprovals;
  keptPrograms: KeptPrograms;
  // Where the links of kept programs go, an absolute path.
  commandFolderPath: string;
  // The proof system as it runs on the route; commandText is the command an error of the route runs again.
  buildProofSystem: (params: { route: CompilerRoute; commandText: CompilerCommandText; }) => Promise<ProofSystem>;
  // The machine bell runs on, for the check whether it runs the Rattle compiler.
  host: {
    platform: string;
    arch: string;
    // The text of /proc/cpuinfo; null when it cannot be read.
    loadCpuInfoText: () => Promise<string | null>;
    loadPythonProbe: () => Promise<PythonProbe>;
    // The ids the compiler container runs as, so its output belongs to the user; null where the platform has none.
    user: HostUser | null;
  };
  now: () => Date;
  report: ReportCommandEvent;
  // Whether each line of the compiler counts, also one known to say nothing: under --json and with --verbose.
  reportsRoutineLines: boolean;
  // Everything stdin holds until its end, for a command that takes a text there.
  loadStdin: () => Promise<Uint8Array>;
  // null when no person reads and answers at a terminal, as under --json and in CI.
  askPerson: AskPerson | null;
  // null under --json, whose streams hold the events and the outcome alone.
  programTerminal: ProgramTerminal | null;
  // null under --json too, and for a command a client called.
  protocolHost: ProtocolHost | null;
};

// An option whose description has no default is null when the arguments leave it out.
type CommandOptionParsedValue<TOption extends CommandOption> =
  | (TOption extends { type: 'boolean'; } ? boolean : TOption extends { multiple: true; } ? string[] : string)
  | (TOption extends { default: null; } ? null : never);

export type CommandOptionValues<TOptions extends CommandOptions> = {
  [TName in keyof TOptions]: CommandOptionParsedValue<TOptions[TName]>;
};

// What the arguments of a call give, before the description of its command says which of it the command takes.
export type ParsedCommandInput = {
  options: CommandOptionValues<CommandOptions>;
  positionals: string[];
  // Empty for a command that starts no program.
  programArguments: string[];
};

type CommandInput<TDescription extends CommandDescription> =
  & {
    options: CommandOptionValues<TDescription['options']>;
    positionals: string[];
  }
  & (TDescription extends { programArgumentsStart: string; } ? { programArguments: string[]; } : unknown);

export type FolderContext = Pick<CommandContext, 'cwd'>;

export type CommandImplementation<TDescription extends CommandDescription, TResult, TContext = CommandContext> = {
  // Returns the result as data and never writes to the terminal.
  run: (input: CommandInput<TDescription>, context: TContext) => Promise<BellResult<TResult>>;
  // What a human or an agent reads for the result, in one form or the other; none for a result without a text.
  blocks: (result: TResult, reader: OutputReader) => Block[];
  // The status bell exits with for the result; a command without it exits with 0 on a success.
  exitStatus?: (result: TResult) => number;
  // What a job of GitHub Actions shows at the lines of the sources; left out by a command that finds nothing there.
  annotations?: (result: TResult) => WorkflowAnnotation[];
};

// The implementation of the command the catalogue describes under TName.
export type Command<TName extends CommandName, TResult, TContext = CommandContext> = CommandImplementation<
  CommandCatalogue[TName],
  TResult,
  TContext
>;

export type CommandOutput = {
  result: unknown;
  blocks: (reader: OutputReader) => Block[];
  exitStatus: number;
  // Only the text renderer of a job on GitHub Actions needs them.
  annotations: () => WorkflowAnnotation[];
};

// How old what a run offline took from the store is.
export type OfflineAge = {
  // When the oldest saved answer it took was loaded.
  asOf: Date;
  // The sentence for a reader of the text.
  text: string;
};

type CommandOutcomeSuccess = {
  success: true;
  value: CommandOutput;
  // null for a run that took no saved answer.
  offlineAge: OfflineAge | null;
};

type CommandOutcomeFailure = {
  success: false;
  error: CommandError;
  // Set where the code alone does not say how a person reads the error.
  view: ErrorView | null;
  offlineAge: OfflineAge | null;
};

// How a run of bell ended, whether a command ran or not.
export type CommandOutcome = CommandOutcomeSuccess | CommandOutcomeFailure;

type Execute<TContext> = (input: ParsedCommandInput, context: TContext) => Promise<BellResult<CommandOutput>>;

// A command with its input and result types erased, so one list holds all of them.
export type CommandEntry<TName extends string = string, TContext = CommandContext> = {
  name: TName;
  description: CommandDescription;
  execute: Execute<TContext>;
  // The same implementation, for a command that needs only the folder its caller is in.
  executeInFolder?: Execute<FolderContext>;
};

// What the helpers below read of a command, which an entry and a description of the catalogue both give.
type NamedCommand = {
  name: string;
  description: { alias: string | null; };
};

const MACHINE_FORM_ENDING = ` -${machineFormOptions.global.short}`;

// Whether the command is one for the whole machine, such as add -g, which the flag leads to.
export const isMachineForm = (command: { description: { options: CommandOptions; }; }): boolean =>
{
  return 'global' in command.description.options;
};

// The command the flag leads to from a command of the project, such as add -g from add, and from install by its alias
// install -g.
export const findMachineForm = <TCommand extends NamedCommand>(
  projectCommand: NamedCommand,
  commands: TCommand[],
): TCommand | null =>
{
  const machineNames = listCommandNames(projectCommand).map((name) => `${name}${MACHINE_FORM_ENDING}`);

  return commands.find((candidate) =>
  {
    return listCommandNames(candidate).some((name) => machineNames.includes(name));
  }) ?? null;
};

// Whether the alias is a short form such as i, and not another name of several words such as install -g.
export const isShortAlias = (alias: string): boolean =>
{
  return !alias.includes(' ');
};

export const listCommandAliases = (entry: { description: { alias: string | null; }; }): string[] =>
{
  if (entry.description.alias === null)
  {
    return [];
  }

  return [entry.description.alias];
};

// The names bell takes for the command: its name, then its aliases.
export const listCommandNames = (entry: NamedCommand): string[] =>
{
  return [entry.name, ...listCommandAliases(entry)];
};

// The answer to every argument error of bell, from command-line.ts and from a command that reads its positionals.
export const buildInvalidArgumentsError = (
  command: { name: string; description: { usage: string; }; },
  message: string,
): BellError =>
{
  return {
    code: 'invalid-request',
    message: message,
    fix:
      `Call the command as its usage shows: ${command.description.usage}. Run bell ${command.name} --help for what it does.`,
  };
};

// The same answer from a command of the catalogue, as its failed result.
export const refuseArguments = (commandName: CommandName, message: string): BellResult<never> =>
{
  return {
    success: false,
    error: buildInvalidArgumentsError({ name: commandName, description: commandCatalogue[commandName] }, message),
  };
};

export const toCommandEntry = <
  TName extends string,
  TDescription extends CommandDescription,
  TResult,
  TContext = CommandContext,
>(params: {
  name: TName;
  description: TDescription;
  implementation: CommandImplementation<NoInfer<TDescription>, TResult, TContext>;
}): CommandEntry<TName, TContext> =>
{
  const execute = async (
    parsedInput: ParsedCommandInput,
    context: TContext,
  ): Promise<BellResult<CommandOutput>> =>
  {
    // command-line.ts parsed the input with params.description, the description TDescription stands for.
    const input = parsedInput as CommandInput<TDescription>;
    const outcome = await params.implementation.run(input, context);

    if (!outcome.success)
    {
      return outcome;
    }

    const exitStatus = params.implementation.exitStatus === undefined
      ? 0
      : params.implementation.exitStatus(outcome.value);

    return {
      success: true,
      value: {
        result: outcome.value,
        blocks: (reader) => params.implementation.blocks(outcome.value, reader),
        exitStatus: exitStatus,
        annotations: () => params.implementation.annotations?.(outcome.value) ?? [],
      },
    };
  };

  return { name: params.name, description: params.description, execute: execute };
};

// An option without a default of its description takes none in parseArgs, so it stays absent when left out.
const buildParseArgsOption = (option: CommandOption): ParseArgsOptionDescriptor =>
{
  if (option.type === 'string' && option.multiple === true)
  {
    return { type: option.type, multiple: true };
  }

  if (option.default === null)
  {
    return { type: option.type };
  }

  const descriptor: ParseArgsOptionDescriptor = { type: option.type, default: option.default };

  if (option.short !== undefined)
  {
    descriptor.short = option.short;
  }

  return descriptor;
};

// The config of parseArgs for the options of a description.
export const buildParseArgsOptions = (options: CommandOptions): ParseArgsOptionsConfig =>
{
  return Object.fromEntries(
    Object.entries(options).map(([name, option]) =>
    {
      return [name, buildParseArgsOption(option)];
    }),
  );
};
