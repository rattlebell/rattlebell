import type { StartTool } from './tool-run.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { z } from 'zod';

import { PROOF_RECORD_PATH } from './proof-record.ts';

// What cargo-rattle wrote in a real run of one sample, so a spec replays it without a toolchain.

const recordedCommandSchema = z.object({
  // The command of the tool, such as prove.
  name: z.string(),
  end: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('exited'), exitCode: z.number() }),
    z.object({ kind: z.literal('timed-out'), exitCode: z.number().nullable() }),
  ]),
  stdout: z.array(z.string()),
  stderr: z.array(z.string()),
  // The content of prove/record.json after the command; null where the command left none.
  proofRecord: z.unknown(),
});

const recordedRunSchema = z.object({ commands: z.array(recordedCommandSchema) });

type RecordedRun = z.infer<typeof recordedRunSchema>;

const buildRecordingPath = (recordingName: string): string =>
{
  return join(import.meta.dirname, 'recorded-output', `${recordingName}.json`);
};

const findArgumentAfter = (command: string[], name: string): string =>
{
  const value = command[command.indexOf(name) + 1];

  if (value === undefined)
  {
    throw new Error(`The command of the tool lacks ${name}.`);
  }

  return value;
};

// The command stands after the interpreter, its option, and the file of the tool.
const getToolCommandName = (command: string[]): string =>
{
  const name = command[3];

  if (name === undefined)
  {
    throw new Error('The command of the tool names none of its own.');
  }

  return name;
};

const getProofRecordPath = (command: string[]): string =>
{
  return join(findArgumentAfter(command, '--target-dir'), PROOF_RECORD_PATH);
};

export type ReplayedRun = {
  startTool: StartTool;
  // The commands the run recorded and nothing started yet.
  listCommandNamesLeft: () => string[];
};

// Answers each start with the next recorded command, and leaves the record of its proof where the tool does.
export const replayRecordedRun = async (recordingName: string): Promise<ReplayedRun> =>
{
  const run = recordedRunSchema.parse(parseJsonText(await readFile(buildRecordingPath(recordingName), 'utf8')));
  const commandsLeft = [...run.commands];

  return {
    startTool: async (params) =>
    {
      const recorded = commandsLeft.shift();
      const commandName = getToolCommandName(params.command);

      if (recorded?.name !== commandName)
      {
        throw new Error(`The run starts ${commandName}, and the recording holds ${recorded?.name ?? 'no more'}.`);
      }

      recorded.stderr.forEach((line) =>
      {
        params.onLine('stderr', line);
      });
      recorded.stdout.forEach((line) =>
      {
        params.onLine('stdout', line);
      });

      if (recorded.proofRecord !== null)
      {
        const recordPath = getProofRecordPath(params.command);

        await mkdir(dirname(recordPath), { recursive: true });
        await writeFile(recordPath, JSON.stringify(recorded.proofRecord));
      }

      return { success: true, value: recorded.end };
    },
    listCommandNamesLeft: () => commandsLeft.map((command) => command.name),
  };
};

const loadProofRecord = async (command: string[]): Promise<unknown> =>
{
  try
  {
    return JSON.parse(await readFile(getProofRecordPath(command), 'utf8'));
  }
  catch
  {
    return null;
  }
};

export type RunRecorder = {
  startTool: StartTool;
  saveRun: (recordingName: string) => Promise<void>;
};

// Starts the tool on this machine, and keeps what it writes for a later replay.
export const createRunRecorder = (): RunRecorder =>
{
  const run: RecordedRun = { commands: [] };

  return {
    startTool: async (params) =>
    {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const outcome = await runChildProcess({
        ...params,
        onLine: (stream, line) =>
        {
          (stream === 'stdout' ? stdout : stderr).push(line);
          params.onLine(stream, line);
        },
      });

      if (outcome.kind === 'exited' || outcome.kind === 'timed-out')
      {
        run.commands.push({
          name: getToolCommandName(params.command),
          end: outcome,
          stdout: stdout,
          stderr: stderr,
          proofRecord: await loadProofRecord(params.command),
        });
      }

      return { success: true, value: outcome };
    },
    saveRun: async (recordingName) =>
    {
      await writeFile(buildRecordingPath(recordingName), `${JSON.stringify(run, null, 2)}\n`);
    },
  };
};
