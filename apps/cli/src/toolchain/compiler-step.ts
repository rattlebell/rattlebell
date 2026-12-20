import type { Readable } from 'node:stream';

import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type ProcessStepOutcomeExited = {
  kind: 'exited';
  exitCode: number;
};

type ProcessStepOutcomeKilled = {
  kind: 'killed';
  signal: string;
};

type ProcessStepOutcomeNotStarted = {
  kind: 'not-started';
  errorCode: string;
};

export type ProcessStepOutcome = ProcessStepOutcomeExited | ProcessStepOutcomeKilled | ProcessStepOutcomeNotStarted;

// The compiler is downloaded code, so no variable of bell, such as RATTLEBELL_TOKEN, reaches it.
export const buildCompilerEnv = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('RATTLEBELL_')));
};

// Settles once the process and both line readers closed, so no line is reported after the outcome.
export const runProcessStep = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  reportLine: (stream: 'stdout' | 'stderr', line: string) => void;
}): Promise<ProcessStepOutcome> =>
{
  const [executablePath, ...processArguments] = params.command;

  if (executablePath === undefined)
  {
    throw new Error('A process step holds no command.');
  }

  return new Promise((resolve) =>
  {
    const child = spawn(executablePath, processArguments, {
      cwd: params.folderPath,
      env: params.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let outcome: ProcessStepOutcome | null = null;
    let openReaderCount = 2;

    const settleWhenClosed = (): void =>
    {
      if (outcome !== null && openReaderCount === 0)
      {
        resolve(outcome);
      }
    };

    const reportStreamLines = (stream: Readable, streamName: 'stdout' | 'stderr'): void =>
    {
      const reader = createInterface({ input: stream, crlfDelay: Infinity });

      reader.on('line', (line) =>
      {
        params.reportLine(streamName, line);
      });

      reader.on('close', () =>
      {
        openReaderCount -= 1;
        settleWhenClosed();
      });
    };

    reportStreamLines(child.stdout, 'stdout');
    reportStreamLines(child.stderr, 'stderr');

    child.on('error', (error: NodeJS.ErrnoException) =>
    {
      outcome ??= { kind: 'not-started', errorCode: error.code ?? error.message };
      settleWhenClosed();
    });

    child.on('close', (exitCode, signal) =>
    {
      if (exitCode !== null)
      {
        outcome ??= { kind: 'exited', exitCode: exitCode };
      }
      else if (signal !== null)
      {
        outcome ??= { kind: 'killed', signal: signal };
      }
      else
      {
        throw new Error('The process closed with neither an exit code nor a signal.');
      }

      settleWhenClosed();
    });
  });
};

export const formatProcessStepOutcome = (outcome: ProcessStepOutcome): string =>
{
  switch (outcome.kind)
  {
    case 'exited':
      return `exited with the code ${outcome.exitCode}`;
    case 'killed':
      return `was killed by the signal ${outcome.signal}`;
    case 'not-started':
      return `could not start: ${outcome.errorCode}`;
  }
};

export const compilerStepOutcomeToError = (params: {
  outcome: ProcessStepOutcome;
  crateName: PackageName;
}): BellError | null =>
{
  if (params.outcome.kind === 'exited' && params.outcome.exitCode === 0)
  {
    return null;
  }

  return {
    code: 'build-failed',
    message: `The rattle build of the crate ${params.crateName} ${formatProcessStepOutcome(params.outcome)}.`,
    fix:
      'Read the compiler output that bell build reported before this error, fix the cause in the source files it names, then run `bell build` again.',
  };
};
