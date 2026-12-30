import type { TestListing, TestResult } from '@rattlebell/contract/test-command';

import { formatChildProcessOutcome, gatherChildProcess } from '@rattlebell/child-process/child-process';
import { runInterruptibly } from '@rattlebell/child-process/interrupt';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { cutMessage } from '@rattlebell/contract/reported-text';
import { testCommandJsonDocumentSchema } from '@rattlebell/contract/test-command';

// VS Code has no terminal here. Read the one document on stdout and leave the events on stderr out of it.
export const callBellTests = async (params: {
  bellPath: string;
  registryOrigin: string;
  folderPath: string;
  args: string[];
  signal: AbortSignal;
}): Promise<TestListing | TestResult> =>
{
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([name, value]) =>
    {
      return value === undefined ? [] : [[name, value] as const];
    }),
  );
  const { outcome, outputText } = await runInterruptibly(params.signal, () =>
    gatherChildProcess({
      command: [params.bellPath, 'test', '--json', '--offline', '--registry', params.registryOrigin, ...params.args],
      folderPath: params.folderPath,
      env: env,
      timeout: null,
    }));

  if (params.signal.aborted)
  {
    throw new Error('Testing was cancelled.');
  }

  if (outcome.kind !== 'exited')
  {
    throw new Error(`bell test ${formatChildProcessOutcome(outcome)}. Check the setting rattlebell.bellPath.`);
  }

  const document = testCommandJsonDocumentSchema.safeParse(parseJsonText(outputText));

  if (!document.success)
  {
    throw new Error(
      `bell test ${formatChildProcessOutcome(outcome)} without a readable result. Check the version of bell.`,
    );
  }

  if (!document.data.ok)
  {
    const { message, fix } = document.data.error;

    throw new Error(`${cutMessage(message)}\n${cutMessage(fix)}`);
  }

  const result = document.data.result;
  // Exit 2 still carries the individual outcomes, including the failures.
  const failed = !result.listed && (result.counts.failed > 0 || result.emptyRunFailed);

  if (outcome.exitCode !== (failed ? 2 : 0))
  {
    throw new Error(`bell test ${formatChildProcessOutcome(outcome)}, which disagrees with its result.`);
  }

  return result;
};
