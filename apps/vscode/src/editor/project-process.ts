import type { BellError } from '@rattlebell/contract/errors';

import { formatChildProcessOutcome, gatherChildProcess } from '@rattlebell/child-process/child-process';
import { runInterruptibly } from '@rattlebell/child-process/interrupt';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { cutMessage } from '@rattlebell/contract/reported-text';

export type ProjectCall = {
  bellPath: string;
  registryOrigin: string;
  folderPath: string;
  signal: AbortSignal;
};

type Document<TResult> = { ok: true; result: TResult; } | { ok: false; error: BellError; };

// Project views read one document on stdout and leave the events on stderr out of it.
// Never infer success from the exit status alone. Several statuses carry usable results.
export const callProjectCommand = async <TResult>(
  params: ProjectCall & {
    command: 'test' | 'lint' | 'check' | 'prove' | 'fmt';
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
        params.command,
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
    const { message, fix } = document.error;

    throw new Error(`${cutMessage(message)}\n${cutMessage(fix)}`);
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
