import type { Integrity } from '@rattlebell/contract/versions';

import type { StartTool } from './tool-run.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { sha256HexToIntegrity } from '@rattlebell/archive/integrity';
import { runChildProcess } from '@rattlebell/child-process/child-process';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { integritySchema } from '@rattlebell/contract/versions';
import { z } from 'zod';

import { getToolFolders } from './project-folder.ts';
import { parseProofRecord, PROOF_RECORD_PATH } from './proof-record.ts';

// What cargo-rattle wrote in a real run of one sample, so a spec replays it without a toolchain.

// The SHA-256 of the compiler of each release of the Rattle Foundation the recordings were made with, by its version,
// which names the folder of its recordings. Newest first: a case that needs the output of any one release takes the
// first one.
export const recordedCompilerIntegrities = {
  '0.1.0-preview.4': integritySchema.parse('sha256-khcrylYyxpQPE6k9p6+UbfNcY3GRwdQeUBsNWoD/NXA='),
  '0.1.0-preview.3': integritySchema.parse('sha256-M1Jbpl23hklOGxNb0G1pN9/n0iJnJH5o9sCZgKZnbMU='),
};

export type RecordedVersion = keyof typeof recordedCompilerIntegrities;

// Object.keys widens the keys of the table to string; the table itself declares them.
export const recordedVersions = Object.keys(recordedCompilerIntegrities) as [RecordedVersion, ...RecordedVersion[]];

const recordedCommandSchema = z.object({
  // The command of the tool, such as prove, or the step of the compiler, such as lint.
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

const buildRecordingPath = (recordingName: string, version: RecordedVersion): string =>
{
  return join(import.meta.dirname, 'recorded-output', version, `${recordingName}.json`);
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

// The command of the tool stands after the interpreter, its option, and the file of the tool, and a step of the compiler
// right after its program.
const getToolCommandName = (command: string[]): string =>
{
  const name = basename(command[0] ?? '') === 'rattle' ? command[1] : command[3];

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

// Stands in a recording for the work folder, which is another one in each run and which the tool prints where a doc test
// failed.
const WORK_FOLDER_PLACEHOLDER = '<work folder>';

const getWorkFolderPath = (command: string[]): string =>
{
  return dirname(findArgumentAfter(command, '--target-dir'));
};

// The project stands in the line as the adapter names it, with the separator of this system, so the adapter finds it
// there again.
const fillInWorkFolder = (line: string, workFolderPath: string): string =>
{
  return line
    .replaceAll(`${WORK_FOLDER_PLACEHOLDER}/project`, getToolFolders(workFolderPath).projectFolderPath)
    .replaceAll(WORK_FOLDER_PLACEHOLDER, workFolderPath);
};

// The hash of each program a run proved, by the name of its crate.
export type ProgramIntegrities = Record<string, Integrity>;

const buildProgramIntegrities = (run: RecordedRun): ProgramIntegrities =>
{
  const programs = run.commands.flatMap((command) =>
  {
    const record = parseProofRecord(JSON.stringify(command.proofRecord));

    return record.success ? Object.entries(record.value.programs) : [];
  });

  return Object.fromEntries(
    programs.map(([crateName, program]) => [crateName, sha256HexToIntegrity(program.verdict)]),
  );
};

export type RecordedTool = {
  startTool: StartTool;
  // A replay answers for its whole recording, before any start too, and a recorder for the commands it ran so far.
  getProgramIntegrities: () => ProgramIntegrities;
};

export type ReplayedRun = RecordedTool & {
  // The commands the run recorded and nothing started yet.
  listCommandNamesLeft: () => string[];
};

// Answers each start with the next recorded command, and leaves the record of its proof where the tool does.
export const replayRecordedRun = async (recordingName: string, version = recordedVersions[0]): Promise<ReplayedRun> =>
{
  const recordingText = await readFile(buildRecordingPath(recordingName, version), 'utf8');
  const run = recordedRunSchema.parse(parseJsonText(recordingText));
  const commandsLeft = [...run.commands];

  return {
    getProgramIntegrities: () => buildProgramIntegrities(run),
    startTool: async (params) =>
    {
      const recorded = commandsLeft.shift();
      const commandName = getToolCommandName(params.command);

      if (recorded?.name !== commandName)
      {
        throw new Error(`The run starts ${commandName}, and the recording holds ${recorded?.name ?? 'no more'}.`);
      }

      const workFolderPath = getWorkFolderPath(params.command);

      recorded.stderr.forEach((line) =>
      {
        params.onLine('stderr', fillInWorkFolder(line, workFolderPath));
      });
      recorded.stdout.forEach((line) =>
      {
        params.onLine('stdout', fillInWorkFolder(line, workFolderPath));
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

export type RunRecorder = RecordedTool & {
  saveRun: (recordingName: string, version: RecordedVersion) => Promise<void>;
};

// Starts the tool on this machine, and keeps what it writes for a later replay.
export const createRunRecorder = (): RunRecorder =>
{
  const run: RecordedRun = { commands: [] };

  return {
    getProgramIntegrities: () => buildProgramIntegrities(run),
    startTool: async (params) =>
    {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const workFolderPath = getWorkFolderPath(params.command);
      const outcome = await runChildProcess({
        ...params,
        onLine: (stream, line) =>
        {
          (stream === 'stdout' ? stdout : stderr).push(line.replaceAll(workFolderPath, WORK_FOLDER_PLACEHOLDER));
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
    saveRun: async (recordingName, version) =>
    {
      const recordingPath = buildRecordingPath(recordingName, version);

      await mkdir(dirname(recordingPath), { recursive: true });
      await writeFile(recordingPath, `${JSON.stringify(run, null, 2)}\n`);
    },
  };
};
