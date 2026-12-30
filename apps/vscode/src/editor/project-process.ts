import type { SourcePlace } from '@rattlebell/contract/checks';
import type { CommandError } from '@rattlebell/contract/command-json';

import { realpath } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';

import { formatChildProcessOutcome, gatherChildProcess } from '@rattlebell/child-process/child-process';
import { runInterruptibly } from '@rattlebell/child-process/interrupt';
import { removeUnseenCharacters } from '@rattlebell/contract/foreign-text';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { ProblemCommand } from '../core/bell-command.ts';
import type { ProjectProblem } from '../core/project-problem.ts';

import { localPlace } from '../core/project-problem.ts';

export type ProjectCall = {
  bellPath: string;
  registryOrigin: string;
  folderPath: string;
  signal: AbortSignal;
};

type Document<TResult> = { ok: true; result: TResult; } | { ok: false; error: CommandError; };

export class ProjectSourceError extends Error
{
  readonly projectName: string;
  readonly findings: (ProjectProblem & { place: SourcePlace; })[];

  constructor(message: string, rejection: NonNullable<CommandError['rejectedSources']>)
  {
    super(message);

    this.projectName = rejection.projectName;
    this.findings = rejection.errors.flatMap((error) =>
    {
      const place = error.crateName === rejection.projectName ? localPlace(error.place) : null;

      return place === null ? [] : [{
        code: 'source-rejected',
        isError: true,
        message: removeUnseenCharacters(cutMessage(error.message)),
        place: place,
      }];
    });
  }
}

// bell sees the working directory after following any link used to open the project.
export const reportsSameFolder = async (folderPath: string, reported: string): Promise<boolean> =>
{
  if (!isAbsolute(reported))
  {
    return false;
  }

  if (relative(folderPath, reported) === '')
  {
    return true;
  }

  try
  {
    return relative(await realpath(folderPath), reported) === '';
  }
  catch
  {
    return false;
  }
};

// Project views read one document on stdout and leave the events on stderr out of it.
// Never infer success from the exit status alone. Several statuses carry usable results.
export const callProjectCommand = async <TResult>(
  params: ProjectCall & {
    command: ProblemCommand['command'] | 'test' | 'fmt';
    inputText?: string;
    args: string[];
    read: (document: unknown) => Document<TResult> | undefined;
    exitStatus: (result: TResult) => number;
  },
): Promise<TResult> =>
{
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([name, value]) =>
    {
      return value === undefined ? [] : [[name, value] as const];
    }),
  );
  const { outcome, outputText, inputWritten } = await runInterruptibly(params.signal, () =>
    gatherChildProcess({
      command: [
        params.bellPath,
        // Only the fixed command words above. Paths and user choices are separate arguments.
        ...params.command.split(' '),
        '--json',
        '--offline',
        '--registry',
        params.registryOrigin,
        ...params.args,
      ],
      folderPath: params.folderPath,
      env: env,
      timeout: null,
      ...(params.inputText === undefined ? {} : { inputText: params.inputText }),
    }));

  if (params.signal.aborted)
  {
    throw new Error(`bell ${params.command} was cancelled.`);
  }

  if (outcome.kind !== 'exited')
  {
    throw new Error(
      `bell ${params.command} ${formatChildProcessOutcome(outcome)}. Check the setting rattlebell.bellPath.`,
    );
  }

  const document = params.read(parseJsonText(outputText));

  if (document === undefined)
  {
    throw new Error(
      `bell ${params.command} ${
        formatChildProcessOutcome(outcome)
      } without a readable result. Check the version of bell.`,
    );
  }

  if (!document.ok)
  {
    const { code, message, fix, rejectedSources } = document.error;
    const text = `${cutMessage(message)}\n${cutMessage(fix)}`;

    if (
      outcome.exitCode === 1 && code === 'build-failed' && rejectedSources !== undefined
      && await reportsSameFolder(params.folderPath, rejectedSources.projectFolder)
    )
    {
      throw new ProjectSourceError(text, rejectedSources);
    }

    throw new Error(text);
  }

  if (params.inputText !== undefined && inputWritten !== true)
  {
    throw new Error(`Could not send all the input to bell ${params.command}.`);
  }

  if (outcome.exitCode !== params.exitStatus(document.result))
  {
    throw new Error(`bell ${params.command} ${formatChildProcessOutcome(outcome)}, which disagrees with its result.`);
  }

  return document.result;
};
