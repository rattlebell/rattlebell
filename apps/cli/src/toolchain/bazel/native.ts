import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessTimeout,
} from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { VerifiedBuildCommandText } from '../host.ts';
import type { Bazel } from './bazel.ts';

import { open } from 'node:fs/promises';

import { runChildProcess } from '@rattlebell/child-process/child-process';

import { attemptFileSystemCall } from '../../lib/file-system.ts';
import { buildTrialScriptFix } from './trial-script-fix.ts';

const buildBazeliskFix = (commandText: VerifiedBuildCommandText): string =>
{
  return `Install Bazelisk as \`bazel\` on the PATH, which runs the version that the .bazelversion of the Rattle tree names, then run \`${commandText}\` again.`;
};

const buildBazelNotFoundError = (errorCode: string, commandText: VerifiedBuildCommandText): BellError =>
{
  return {
    code: 'bazel-not-found',
    message: `${commandText} could not start \`bazel\` from the PATH: the system answered ${errorCode}.`,
    fix: buildBazeliskFix(commandText),
  };
};

const buildTrialNotStartedError = (params: {
  scriptPath: string;
  errorCode: string;
  commandText: VerifiedBuildCommandText;
}): BellError =>
{
  return {
    code: 'build-failed',
    message:
      `${params.commandText} could not start the trial script ${params.scriptPath}: the system answered ${params.errorCode}.`,
    fix: buildTrialScriptFix(params.commandText),
  };
};

const loadFileStart = async (path: string, byteCount: number): Promise<Uint8Array | null> =>
{
  const bytes = await attemptFileSystemCall({
    action: 'read',
    path: path,
    call: async () =>
    {
      const file = await open(path, 'r');

      try
      {
        const read = await file.read({ buffer: Buffer.alloc(byteCount), position: 0 });

        return read.buffer.subarray(0, read.bytesRead);
      }
      finally
      {
        await file.close();
      }
    },
  });

  return bytes.success ? bytes.value : null;
};

// The Bazel of the PATH, which runs on this machine itself.
export const createNativeBazel = (params: {
  workspaceFolderPath: string;
  env: Record<string, string>;
  commandText: VerifiedBuildCommandText;
}): Bazel =>
{
  const runInWorkspace = async (run: {
    command: string[];
    timeout: ChildProcessTimeout | null;
    onLine: ChildProcessLineReporter;
    buildNotStartedError: (errorCode: string) => BellError;
  }): Promise<BellResult<ChildProcessEnd>> =>
  {
    const outcome = await runChildProcess({
      command: run.command,
      folderPath: params.workspaceFolderPath,
      env: params.env,
      onLine: run.onLine,
      timeout: run.timeout,
    });

    if (outcome.kind === 'not-started')
    {
      return { success: false, error: run.buildNotStartedError(outcome.errorCode) };
    }

    return { success: true, value: outcome };
  };

  return {
    run: (bazelRun) =>
    {
      return runInWorkspace({
        command: bazelRun.command,
        timeout: bazelRun.timeout,
        onLine: bazelRun.onLine,
        buildNotStartedError: (errorCode) => buildBazelNotFoundError(errorCode, params.commandText),
      });
    },
    runTrial: (trialRun) =>
    {
      return runInWorkspace({
        command: [trialRun.scriptPath, ...trialRun.scriptArguments],
        timeout: null,
        onLine: trialRun.onLine,
        buildNotStartedError: (errorCode) =>
        {
          return buildTrialNotStartedError({
            scriptPath: trialRun.scriptPath,
            errorCode: errorCode,
            commandText: params.commandText,
          });
        },
      });
    },
    loadFileStart: loadFileStart,
    findHostFault: () =>
    {
      return null;
    },
    findTrialHostFault: () =>
    {
      return null;
    },
    versionProbe: {
      mismatchFix: buildBazeliskFix(params.commandText),
      // Bazelisk downloads the Bazel of the .bazelversion on its first run, which may outlast the timeout.
      timedOutFix:
        `Run \`bazel --version\` once in ${params.workspaceFolderPath}, so that Bazelisk downloads the Bazel the Rattle tree needs, or give --timeout more seconds, then run \`${params.commandText}\` again.`,
      reportStderrLine: () =>
      {
        // The fix of a wrong version on the PATH stands without what Bazelisk printed.
      },
    },
  };
};
