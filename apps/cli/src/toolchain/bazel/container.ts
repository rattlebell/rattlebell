import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessTimeout,
} from '@rattlebell/child-process/child-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { ReportCommandEvent } from '../../command.ts';
import type { DockerRunFailedCode } from '../docker/faults.ts';
import type { HostUser, VerifiedBuildCommandText } from '../host.ts';
import type { RattleTreeFolderFound } from '../rattle-home.ts';
import type { Bazel } from './bazel.ts';

import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

import { hasSucceeded } from '@rattlebell/child-process/child-process';

import { getSystemErrorCode } from '../../lib/file-system.ts';
import { findDockerFault, loadBindMounts, runDockerContainer } from '../docker/client.ts';
import { loadRattleTreeFolders } from '../rattle-tree.ts';
import {
  buildBazelContainerName,
  buildBazelDockerRun,
  buildFileReadDockerRun,
  buildVersionMismatchFix,
  buildVersionTimedOutFix,
  findContainerHostFault,
  findContainerTrialHostFault,
} from './container-plan.ts';
import { buildTrialScriptFix } from './trial-script-fix.ts';

// The code of runDockerContainer for a script Docker could not run, and for no other fault of a trial.
const TRIAL_RUN_FAILED_CODE = 'build-failed';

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
  const containerName = buildBazelContainerName(params.user.userId, workspacePathSha256Hex);

  // What every container of the command has in common.
  const containerSettings = {
    commandText: params.commandText,
    platform: params.platform,
    env: params.env,
  };

  const runInWorkspace = (workspaceRun: {
    command: string[];
    // The program of the command, in the middle of a sentence of an error.
    programText: string;
    runFailedCode: DockerRunFailedCode;
    timeout: ChildProcessTimeout | null;
    onLine: ChildProcessLineReporter;
  }): Promise<BellResult<ChildProcessEnd>> =>
  {
    const run = buildBazelDockerRun({
      command: workspaceRun.command,
      containerName: containerName,
      workspaceFolderPath: params.workspaceFolderPath,
      bindMounts: bindMounts.value,
      user: params.user,
    });

    return runDockerContainer({
      ...containerSettings,
      run: run,
      programText: workspaceRun.programText,
      runFailedCode: workspaceRun.runFailedCode,
      timeout: workspaceRun.timeout,
      onLine: workspaceRun.onLine,
    });
  };

  return {
    success: true,
    value: {
      run: (bazelRun) =>
      {
        return runInWorkspace({
          command: bazelRun.command,
          programText: 'Bazel',
          runFailedCode: 'docker-run-failed',
          timeout: bazelRun.timeout,
          onLine: bazelRun.onLine,
        });
      },
      runTrial: async (trialRun) =>
      {
        const end = await runInWorkspace({
          command: [trialRun.scriptPath, ...trialRun.scriptArguments],
          programText: `the trial script ${trialRun.scriptPath}`,
          runFailedCode: TRIAL_RUN_FAILED_CODE,
          timeout: null,
          onLine: trialRun.onLine,
        });

        // Docker prints what the system answered, so the fix leads to its output first.
        if (!end.success && end.error.code === TRIAL_RUN_FAILED_CODE)
        {
          const fix = `Read the Docker output ${params.commandText} reported before this error. ${
            buildTrialScriptFix(params.commandText)
          }`;

          return { success: false, error: { ...end.error, fix: fix } };
        }

        return end;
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
            runFailedCode: 'docker-run-failed',
            timeout: params.timeout,
            onLine: (stream, line) =>
            {
              if (stream === 'stdout')
              {
                base64Lines.push(line);
              }
            },
          });

          if (!end.success || !hasSucceeded(end.value))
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
      findTrialHostFault: (end) =>
      {
        return findContainerTrialHostFault({
          end: end,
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
