import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError } from '@rattlebell/contract/errors';

import type { Bazel } from './bazel.ts';

import { open } from 'node:fs/promises';

import { runChildProcess } from '@rattlebell/child-process/child-process';

import { attemptFileSystemCall } from '../../lib/file-system.ts';

const BAZELISK_FIX =
  'Install Bazelisk as `bazel` on the PATH, which runs the version that the .bazelversion of the Rattle tree names, then run `bell check` again.';

const buildBazelNotFoundError = (errorCode: string): BellError =>
{
  return {
    code: 'bazel-not-found',
    message: `bell check could not start \`bazel\` from the PATH: the system answered ${errorCode}.`,
    fix: BAZELISK_FIX,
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
  timeout: ChildProcessTimeout | null;
}): Bazel =>
{
  return {
    run: async (command, onLine) =>
    {
      const outcome = await runChildProcess({
        command: command,
        folderPath: params.workspaceFolderPath,
        env: params.env,
        onLine: onLine,
        timeout: params.timeout,
      });

      if (outcome.kind === 'not-started')
      {
        return { success: false, error: buildBazelNotFoundError(outcome.errorCode) };
      }

      return { success: true, value: outcome };
    },
    loadFileStart: loadFileStart,
    findHostFault: () =>
    {
      return null;
    },
    versionProbe: {
      mismatchFix: BAZELISK_FIX,
      // Bazelisk downloads the Bazel of the .bazelversion on its first run, which may outlast the timeout.
      timedOutFix:
        `Run \`bazel --version\` once in ${params.workspaceFolderPath}, so that Bazelisk downloads the Bazel the Rattle tree needs, or give --timeout more seconds, then run \`bell check\` again.`,
      reportStderrLine: () =>
      {
        // The fix of a wrong version on the PATH stands without what Bazelisk printed.
      },
    },
  };
};
