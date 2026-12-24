import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { ReportCommandEvent } from '../../command.ts';
import type { HostUser, VerifiedBuildCommandText } from '../host.ts';
import type { RattleTreeFolderFound } from '../rattle-home.ts';
import type { Bazel } from './bazel.ts';

import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

import { getSystemErrorCode } from '../../lib/file-system.ts';
import { findDockerFault, loadBindMounts, runDockerContainer } from '../docker/client.ts';
import { loadRattleTreeFolders } from '../rattle-tree.ts';
import {
  buildBazelDockerRun,
  buildCheckContainerName,
  buildFileReadDockerRun,
  buildVersionMismatchFix,
  buildVersionTimedOutFix,
  findContainerHostFault,
} from './container-plan.ts';

// Bazel in the image of the checker. The folders it reads and writes stand in the container at their paths of this
// machine, so a command of a plan holds as it is.
export const createContainerBazel = async (params: {
  workspaceFolderPath: string;
  tree: RattleTreeFolderFound;
  user: HostUser;
  platform: string;
  // The environment of the docker client, without the variables of bell.
  env: Record<string, string>;
  // Bounds the probe of docker and each read of a file; a run of Bazel brings its own.
  timeout: ChildProcessTimeout | null;
  commandText: VerifiedBuildCommandText;
  report: ReportCommandEvent;
}): Promise<BellResult<Bazel>> =>
{
  const dockerFault = await findDockerFault({
    commandText: params.commandText,
    folderPath: params.workspaceFolderPath,
    env: params.env,
    timeout: params.timeout,
  });

  if (dockerFault !== null)
  {
    return { success: false, error: dockerFault };
  }

  const treeFolders = await loadRattleTreeFolders(params.tree);

  if (!treeFolders.success)
  {
    return treeFolders;
  }

  // The folder of the workspace also holds the other files Bazel writes for the command, such as the build events.
  const outputFolderPath = dirname(params.workspaceFolderPath);
  const bindMounts = await loadBindMounts([
    ...treeFolders.value.map((folder) =>
    {
      return { hostPath: folder.sourcePath, containerPath: folder.path, isReadOnly: true };
    }),
    { hostPath: outputFolderPath, containerPath: outputFolderPath, isReadOnly: false },
  ]);

  if (!bindMounts.success)
  {
    return bindMounts;
  }

  params.report({
    kind: 'activity',
    label: 'Starting a container of Docker; the first run downloads its image',
    progress: null,
  });

  const workspacePathSha256Hex = createHash('sha256').update(params.workspaceFolderPath).digest('hex');
  const containerName = buildCheckContainerName(params.user.userId, workspacePathSha256Hex);

  // What every container of the command has in common.
  const containerSettings = {
    commandText: params.commandText,
    platform: params.platform,
    runFailedCode: 'docker-run-failed',
    env: params.env,
  } as const;

  return {
    success: true,
    value: {
      run: (bazelRun) =>
      {
        const run = buildBazelDockerRun({
          command: bazelRun.command,
          containerName: containerName,
          workspaceFolderPath: params.workspaceFolderPath,
          bindMounts: bindMounts.value,
          user: params.user,
        });

        return runDockerContainer({
          ...containerSettings,
          run: run,
          programText: 'Bazel',
          timeout: bazelRun.timeout,
          onLine: bazelRun.onLine,
        });
      },
      loadFileStart: async (path, byteCount) =>
      {
        const run = buildFileReadDockerRun({ path: path, byteCount: byteCount, user: params.user });
        const base64Lines: string[] = [];

        try
        {
          const end = await runDockerContainer({
            ...containerSettings,
            run: run,
            programText: 'the reader of a file of Bazel',
            timeout: params.timeout,
            onLine: (stream, line) =>
            {
              if (stream === 'stdout')
              {
                base64Lines.push(line);
              }
            },
          });

          if (!end.success || end.value.kind !== 'exited' || end.value.exitCode !== 0)
          {
            return null;
          }
        }
        catch (e)
        {
          // node throws an error with a code for a path no process takes as an argument, such as one with a NUL or one
          // past the limit of the system; an error without a code is a bug, which this call throws again.
          getSystemErrorCode(e);

          return null;
        }

        return Buffer.from(base64Lines.join(''), 'base64');
      },
      findHostFault: (run) =>
      {
        return findContainerHostFault({
          end: run.end,
          failedActionExitCodes: run.failedActionExitCodes,
          platform: params.platform,
          commandText: params.commandText,
        });
      },
      versionProbe: {
        mismatchFix: buildVersionMismatchFix(params.user.userId, params.commandText),
        timedOutFix: buildVersionTimedOutFix(params.commandText),
        reportStderrLine: (line) =>
        {
          params.report({ kind: 'compiler-output', stream: 'stderr', line: line });
        },
      },
    },
  };
};
