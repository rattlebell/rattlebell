import type { AwsPlatformCheckStorageFailure } from './aws-platform-check-storage.ts';
import type { CheckerLogFacts } from './checker-log.ts';
import type { CheckerUser } from './checker-user.ts';

import { readFile } from 'node:fs/promises';

import { createAwsPlatformCheckStorage } from './aws-platform-check-storage.ts';
import { parseCheckerEnvironment } from './checker-environment.ts';
import { createCheckerLog } from './checker-log.ts';
import { endCheckerUserProcesses } from './checker-user.ts';
import { findPasswdEntry } from './passwd-entry.ts';
import { runPlatformCheck } from './run-platform-check.ts';

const CHECKER_USER_NAME = 'checker';
const PASSWD_PATH = '/etc/passwd';
// The PATH of the image names bell and bazel; this one stands only for a runner started without a PATH.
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

const writeLogLine = (line: string): void =>
{
  process.stdout.write(line);
};

const readClock = (): number =>
{
  return Date.now();
};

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

// A checker user of uid 0 would run every build as root, beside the credentials of the task.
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

// Steps 1 and 2 place no answer: they log one line and exit 1. Every later failure but the save writes undecided.
const runChecker = async (): Promise<number> =>
{
  const startedAtMs = readClock();
  const environment = parseCheckerEnvironment(process.env);

  if (!environment.success)
  {
    const log = createCheckerLog({ runId: null, now: readClock, writeLine: writeLogLine });

    log('environment-invalid', { variableNames: environment.variableNames });

    return 1;
  }

  const log = createCheckerLog({ runId: environment.value.runId, now: readClock, writeLine: writeLogLine });

  log('run-started', {
    name: environment.value.name,
    version: environment.value.version,
    rattle: environment.value.rattle,
    target: environment.value.target,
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
    endCheckerProcesses: () =>
    {
      return endCheckerUserProcesses(checkerUser.user);
    },
    now: readClock,
    log: log,
  });

  return end === 'result-saved' ? 0 : 1;
};

process.exitCode = await runChecker();
