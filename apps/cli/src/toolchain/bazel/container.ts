import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { ReportCommandEvent } from '../../command.ts';
import type { HostUser } from '../host.ts';
import type { RattleTreeFolderFound } from '../rattle-home.ts';
import type { Bazel } from './bazel.ts';

import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

import { findDockerFault, loadBindMounts, runDockerContainer } from '../docker/client.ts';
import { loadRattleTreeFolders } from '../rattle-tree.ts';
import {
  buildBazelDockerRun,
  buildCheckContainerName,
  buildFileReadDockerRun,
  buildVersionMismatchFix,
  findContainerHostFault,
  VERSION_TIMED_OUT_FIX,
} from './container-plan.ts';

const loadFileStart = async (params: {
  path: string;
  byteCount: number;
  user: HostUser;
  platform: string;
  env: Record<string, string>;
  timeout: ChildProcessTimeout | null;
}): Promise<Uint8Array | null> =>
{
  const base64Lines: string[] = [];

  try
  {
    const end = await runDockerContainer({
      run: buildFileReadDockerRun({ path: params.path, byteCount: params.byteCount, user: params.user }),
      commandText: 'bell check',
      programText: 'the reader of a file of Bazel',
      platform: params.platform,
      env: params.env,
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
  catch
  {
    // node throws for a path no process takes as an argument, such as one with a NUL or one past the limit of the
    // system.
    return null;
  }

  return Buffer.from(base64Lines.join(''), 'base64');
};

// Bazel in the image of the checker. The folders it reads and writes stand in the container at their paths of this
// machine, so a command of a plan holds as it is.
export const createContainerBazel = async (params: {
  workspaceFolderPath: string;
  tree: RattleTreeFolderFound;
  user: HostUser;
  platform: string;
  // The environment of the docker client, without the variables of bell.
  env: Record<string, string>;
  timeout: ChildProcessTimeout | null;
  report: ReportCommandEvent;
}): Promise<BellResult<Bazel>> =>
{
  const dockerFault = await findDockerFault({
    commandText: 'bell check',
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

  // The folder of the workspace also holds the build events.
  const checkFolderPath = dirname(params.workspaceFolderPath);
  const bindMounts = await loadBindMounts([
    ...treeFolders.value.map((folder) =>
    {
      return { hostPath: folder.sourcePath, containerPath: folder.path, isReadOnly: true };
    }),
    { hostPath: checkFolderPath, containerPath: checkFolderPath, isReadOnly: false },
  ]);

  if (!bindMounts.success)
  {
    return bindMounts;
  }

  params.report({
    kind: 'activity',
    label: 'Starting Bazel in Docker; the first run downloads its image',
    progress: null,
  });

  const workspacePathSha256Hex = createHash('sha256').update(params.workspaceFolderPath).digest('hex');
  const containerName = buildCheckContainerName(params.user.userId, workspacePathSha256Hex);

  return {
    success: true,
    value: {
      run: (command, onLine) =>
      {
        return runDockerContainer({
          run: buildBazelDockerRun({
            command: command,
            containerName: containerName,
            workspaceFolderPath: params.workspaceFolderPath,
            bindMounts: bindMounts.value,
            user: params.user,
          }),
          commandText: 'bell check',
          programText: 'Bazel',
          platform: params.platform,
          env: params.env,
          timeout: params.timeout,
          onLine: onLine,
        });
      },
      loadFileStart: (path, byteCount) =>
      {
        return loadFileStart({
          path: path,
          byteCount: byteCount,
          user: params.user,
          platform: params.platform,
          env: params.env,
          timeout: params.timeout,
        });
      },
      findHostFault: (run) =>
      {
        return findContainerHostFault({
          end: run.end,
          failedActionExitCodes: run.failedActionExitCodes,
          platform: params.platform,
        });
      },
      versionProbe: {
        mismatchFix: buildVersionMismatchFix(params.user.userId),
        timedOutFix: VERSION_TIMED_OUT_FIX,
        reportStderrLine: (line) =>
        {
          params.report({ kind: 'compiler-output', stream: 'stderr', line: line });
        },
      },
    },
  };
};
