import type { AwsPlatformCheckStorageFailure } from './aws-platform-check-storage.ts';
import type { CheckerLogFacts } from './checker-log.ts';
import type { CheckerUser } from './checker-user.ts';

import { readFile } from 'node:fs/promises';

import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { versionSchema } from '@rattlebell/contract/versions';

import bellPackage from '../../cli/package.json' with { type: 'json' };

import { createAwsPlatformCheckStorage } from './aws-platform-check-storage.ts';
import { parseCheckerEnvironment } from './checker-environment.ts';
import { endCheckerUserProcesses } from './checker-user.ts';
import { findPasswdEntry } from './passwd-entry.ts';
import { runPlatformCheck } from './run-platform-check.ts';
import { createStdoutLog, readClock } from './stdout-log.ts';
import { TOOLCHAINS_FOLDER_PATH } from './toolchain-folder.ts';

const CHECKER_USER_NAME = 'checker';
const PASSWD_PATH = '/etc/passwd';
// Stands only for a runner started without a PATH.
const FALLBACK_PATH = '/usr/local/bin:/usr/bin:/bin';

type CheckerUserLookupFound = {
  kind: 'found';
  user: CheckerUser;
};

type CheckerUserLookupInvalid = {
  kind: 'invalid';
  reason: 'passwd-unreadable' | 'not-found' | 'root';
};

type CheckerUserLookup = CheckerUserLookupFound | CheckerUserLookupInvalid;

const loadPasswdText = async (): Promise<string | null> =>
{
  try
  {
    return await readFile(PASSWD_PATH, 'utf8');
  }
  catch
  {
    return null;
  }
};

// A checker user of uid 0 would run every proof as root, beside the credentials of the task.
const findCheckerUser = async (): Promise<CheckerUserLookup> =>
{
  const passwdText = await loadPasswdText();

  if (passwdText === null)
  {
    return { kind: 'invalid', reason: 'passwd-unreadable' };
  }

  const entry = findPasswdEntry(passwdText, CHECKER_USER_NAME);

  if (entry === null)
  {
    return { kind: 'invalid', reason: 'not-found' };
  }

  if (entry.uid === 0)
  {
    return { kind: 'invalid', reason: 'root' };
  }

  return { kind: 'found', user: { name: CHECKER_USER_NAME, uid: entry.uid, gid: entry.gid, home: entry.home } };
};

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

  const log = createStdoutLog(environment.value.runId);

  log('run-started', {
    name: environment.value.name,
    version: environment.value.version,
    compiler: formatCompilerKey(environment.value.compiler),
    timeoutSeconds: environment.value.timeoutSeconds,
  });

  const checkerUser = await findCheckerUser();

  if (checkerUser.kind === 'invalid')
  {
    log('checker-user-invalid', { userName: CHECKER_USER_NAME, reason: checkerUser.reason });

    return 1;
  }

  const storage = await createAwsPlatformCheckStorage({
    region: environment.value.awsRegion,
    registryBucketName: environment.value.registryBucketName,
    resultsBucketName: environment.value.resultsBucketName,
    resultFolder: environment.value.resultFolder,
  });

  if (storage.kind !== 'created')
  {
    log('storage-unavailable', storageFailureToLogFacts(storage));

    return 1;
  }

  const end = await runPlatformCheck({
    environment: environment.value,
    startedAtMs: startedAtMs,
    storage: storage.storage,
    fetch: fetch,
    checkerUser: checkerUser.user,
    pathVariable: process.env['PATH'] ?? FALLBACK_PATH,
    programCommand: programCommand,
    toolchainsFolderPath: TOOLCHAINS_FOLDER_PATH,
    // The bell of the commit this checker is built from.
    bellVersion: versionSchema.parse(bellPackage.version),
    endCheckerProcesses: () =>
    {
      return endCheckerUserProcesses(checkerUser.user);
    },
    now: readClock,
    log: log,
  });

  return end === 'result-saved' ? 0 : 1;
};
