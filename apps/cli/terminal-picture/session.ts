import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandEntry, CommandOutput } from '../src/command.ts';
import type { TerminalOutput, TerminalScreens } from '../src/terminal/index.ts';
import type { RecordedCommand, RecordedWrite } from './timeline.ts';

import { commands } from '../src/commands/index.ts';
import { PROGRAM_NAME } from '../src/lib/program-name.ts';
import { buildProcessContext } from '../src/main.ts';
import { startSpecBell } from '../src/testing/bell-run.ts';

export const SESSION_COLUMNS = 64;

// Picks the rattlesnake.
const ANIMATION_SEED = 0.3;

type SessionEndSucceeded = { kind: 'succeeded'; };
type SessionEndRefused = { kind: 'refused'; code: 'version-not-accepted'; };
type SessionEnd = SessionEndSucceeded | SessionEndRefused;

type SessionCommand = {
  argv: string[];
  end: SessionEnd;
};

// What sessionCommands shows, for a person who does not see the picture.
export const SESSION_TITLE =
  'A session of bell in a terminal: it refuses a version the platform has not checked, adds one it has, and proves the project.';

const sessionCommands: SessionCommand[] = [
  { argv: ['add', 'bell_example_greeting@0.1.0'], end: { kind: 'refused', code: 'version-not-accepted' } },
  { argv: ['add', 'bell_example_greeting'], end: { kind: 'succeeded' } },
  { argv: ['check'], end: { kind: 'succeeded' } },
];

const sessionScreens: TerminalScreens = {
  stdout: { getColumns: () => SESSION_COLUMNS, hasColors: true },
  stderr: { getColumns: () => SESSION_COLUMNS, hasColors: true },
};

type ProjectRun = {
  exitStatus: number;
  // null when bell ended before it reached the command.
  result: BellResult<CommandOutput> | null;
};

const formatCommandLine = (argv: string[]): string =>
{
  return [PROGRAM_NAME, ...argv].join(' ');
};

const runBellInProject = async (params: {
  argv: string[];
  projectFolder: string;
  env: Record<string, string>;
  output: TerminalOutput;
  screens: TerminalScreens;
}): Promise<ProjectRun> =>
{
  const results: BellResult<CommandOutput>[] = [];
  const commandEntries = commands.map((entry): CommandEntry =>
  {
    return {
      ...entry,
      execute: async (input, context) =>
      {
        const result = await entry.execute(input, context);

        results.push(result);

        return result;
      },
    };
  });

  // Two defaults of startSpecBell hold for the picture too: nobody answers a question, and no newer bell is announced,
  // so neither changes what the picture shows from run to run.
  const exitStatus = await startSpecBell({
    argv: params.argv,
    env: params.env,
    commandEntries: commandEntries,
    output: params.output,
    screens: params.screens,
    programName: PROGRAM_NAME,
    animationSeed: ANIMATION_SEED,
    buildContext: async (contextParams) =>
    {
      const context = await buildProcessContext(contextParams);

      return context.success
        ? { success: true, value: { ...context.value, cwd: params.projectFolder } }
        : context;
    },
  });

  return { exitStatus: exitStatus, result: results[0] ?? null };
};

const hasExpectedEnd = (result: BellResult<CommandOutput> | null, end: SessionEnd): boolean =>
{
  if (result === null)
  {
    return false;
  }

  switch (end.kind)
  {
    case 'succeeded':
      return result.success && result.value.exitStatus === 0;
    case 'refused':
      return !result.success && result.error.code === end.code;
  }
};

const describeEnd = (run: ProjectRun): string =>
{
  if (run.result === null)
  {
    return `the status ${run.exitStatus} before it ran`;
  }

  return run.result.success ? `the status ${run.result.value.exitStatus}` : `the code ${run.result.error.code}`;
};

const recordCommand = async (params: {
  command: SessionCommand;
  projectFolder: string;
  env: Record<string, string>;
}): Promise<RecordedCommand> =>
{
  const line = formatCommandLine(params.command.argv);
  const writes: RecordedWrite[] = [];
  const startMs = performance.now();

  const recordWrite = (text: string): void =>
  {
    writes.push({ atMs: performance.now() - startMs, text: text });
  };

  const run = await runBellInProject({
    argv: params.command.argv,
    projectFolder: params.projectFolder,
    env: params.env,
    output: { writeStdout: recordWrite, writeStderr: recordWrite },
    screens: sessionScreens,
  });
  const durationMs = performance.now() - startMs;

  if (!hasExpectedEnd(run.result, params.command.end))
  {
    const printed = writes.map((write) => write.text).join('');

    throw new Error(
      `${line} ended with ${describeEnd(run)}, which the session does not expect. It printed:\n${printed}`,
    );
  }

  return { line: line, writes: writes, durationMs: durationMs };
};

// No part of the picture: it runs before the recording, or the download of the proof kit would show inside bell check.
// output takes what bell says.
export const installProjectToolchain = async (params: {
  projectFolder: string;
  env: Record<string, string>;
  output: TerminalOutput;
  screens: TerminalScreens;
}): Promise<void> =>
{
  const argv = ['toolchain', 'install', '--proof-kit'];
  const run = await runBellInProject({ argv: argv, ...params });

  if (!hasExpectedEnd(run.result, { kind: 'succeeded' }))
  {
    throw new Error(`${formatCommandLine(argv)} ended with ${describeEnd(run)}; what it printed stands above.`);
  }
};

// Runs the session with the real bell against the registry and the compiler, and throws for a command that ends in
// another way than the session states.
export const recordSession = async (params: {
  projectFolder: string;
  env: Record<string, string>;
}): Promise<RecordedCommand[]> =>
{
  const recorded: RecordedCommand[] = [];

  for (const command of sessionCommands)
  {
    recorded.push(await recordCommand({ command: command, ...params }));
  }

  return recorded;
};
