import type { Version } from '@rattlebell/contract/versions';

import type { AwsPlatformCheckStorageFailure } from '../aws-platform-check-storage.ts';
import type { MemberAccess } from '../checker/environment.ts';
import type { CheckerLog, CheckerLogFacts } from '../checker/log.ts';

import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { canTakeBuiltCrates } from '@rattlebell/proof-system/cargo-rattle';

import { createAwsPlatformCheckStorage } from '../aws-platform-check-storage.ts';
import { parseCheckerEnvironment } from '../checker/environment.ts';
import { createPrivateCheckLog } from '../checker/log.ts';
import { CHECKER_USER_NAME, endCheckerUserProcesses, findCheckerUser } from '../checker/user.ts';
import { runPlatformCheck } from '../run-platform-check.ts';
import { createStdoutLog, readClock } from '../stdout-log.ts';
import { TOOLCHAINS_FOLDER_PATH } from '../toolchain-folder.ts';

// The version of the bell of the commit the bundle is built from, which build.ts parses and writes into the bundle.
declare const BELL_VERSION: Version;

// Stands only for a runner started without a PATH.
const FALLBACK_PATH = '/usr/local/bin:/usr/bin:/bin';

const storageFailureToLogFacts = (failure: AwsPlatformCheckStorageFailure): CheckerLogFacts =>
{
  switch (failure.kind)
  {
    case 'caller-unknown':
      return { failure: failure.kind, reason: failure.reason };
    case 'caller-id-invalid':
      return { failure: failure.kind };
  }
};

// A run with a read token checks a private package, whose names and source stay out of the log.
export const createCheckLog = (memberAccess: MemberAccess | null, log: CheckerLog): CheckerLog =>
{
  return memberAccess === null ? log : createPrivateCheckLog(log);
};

// Runs the check the environment names, and answers the exit code. programCommand starts this program again.
export const runCheckCommand = async (programCommand: string[]): Promise<number> =>
{
  const startedAtMs = readClock();
  const environment = parseCheckerEnvironment(process.env);

  if (!environment.success)
  {
    createStdoutLog(null)('environment-invalid', { variableNames: environment.variableNames });

    return 1;
  }

  const log = createCheckLog(environment.value.memberAccess, createStdoutLog(environment.value.runId));

  log('run-started', {
    name: environment.value.name,
    version: environment.value.version,
    compiler: formatCompilerKey(environment.value.compiler),
    timeoutSeconds: environment.value.timeoutSeconds,
  });

  const checkerUser = await findCheckerUser();

  if (!checkerUser.success)
  {
    log('checker-user-invalid', { userName: CHECKER_USER_NAME, reason: checkerUser.error });

    return 1;
  }

  const storage = await createAwsPlatformCheckStorage({
    region: environment.value.awsRegion,
    registryBucketName: environment.value.registryBucketName,
    resultsBucketName: environment.value.resultsBucketName,
    resultFolder: environment.value.resultFolder,
  });

  if (!storage.success)
  {
    log('storage-unavailable', storageFailureToLogFacts(storage.error));

    return 1;
  }

  const end = await runPlatformCheck({
    environment: environment.value,
    startedAtMs: startedAtMs,
    storage: storage.value,
    fetch: fetch,
    checkerUser: checkerUser.value,
    pathVariable: process.env['PATH'] ?? FALLBACK_PATH,
    programCommand: programCommand,
    toolchainsFolderPath: TOOLCHAINS_FOLDER_PATH,
    bellVersion: BELL_VERSION,
    canTakeBuiltCrates: canTakeBuiltCrates,
    endCheckerProcesses: (onStderrLine) =>
    {
      return endCheckerUserProcesses(checkerUser.value, onStderrLine);
    },
    now: readClock,
    log: log,
  });

  return end === 'result-saved' ? 0 : 1;
};
