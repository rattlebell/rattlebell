import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { BellResult, Result } from '@rattlebell/contract/errors';
import type { Version } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { CheckerEnvironment } from '../checker/environment.ts';
import type { CheckerLog } from '../checker/log.ts';
import type { CheckerUser } from '../checker/user.ts';
import type { PackageSource } from '../package-source.ts';
import type { PlatformCheckStorage } from '../platform-check-storage.ts';
import type { ConfinedRunFault } from '../prover-job.ts';
import type { ProvingToolchain } from '../proving-toolchain.ts';
import type { CheckDeadlines, HardStopDistance } from './deadline.ts';

import { formatErrorCause } from '../error-cause.ts';

// What the proof of a check and the saves after it share.

export type PlatformCheckRunParams = {
  environment: CheckerEnvironment;
  startedAtMs: number;
  storage: PlatformCheckStorage;
  fetch: typeof fetch;
  checkerUser: CheckerUser;
  // The PATH of a process of the checker user.
  pathVariable: string;
  // What starts this program again; the words of one of its commands, list-crates or prove, follow.
  programCommand: string[];
  toolchainsFolderPath: string;
  bellVersion: Version;
  // Whether the proof tool of the toolchain in a folder takes built crates.
  canTakeBuiltCrates: (toolchainFolderPath: string) => Promise<BellResult<boolean>>;
  endCheckerProcesses: (onStderrLine: (line: string) => void) => Promise<ChildProcessOutcome>;
  now: () => number;
  log: CheckerLog;
};

// A check whose toolchain the registry lists, so it always ends with a result document.
export type ListedCheck = {
  run: PlatformCheckRunParams;
  toolchain: ProvingToolchain;
  packageSource: PackageSource;
  // Of what the runner knows itself: a package under check could have written what a process of the checker user prints.
  provenance: CheckProvenance;
  deadlines: CheckDeadlines;
  // Aborts at the hard stop.
  signal: AbortSignal;
};

type CheckStep = 'toolchain' | 'tarballs' | 'crates' | 'entries' | 'proof' | 'programs' | 'artifacts';

export const measureStep = async <T>(
  run: PlatformCheckRunParams,
  step: CheckStep,
  call: () => Promise<T>,
): Promise<T> =>
{
  const startedAtMs = run.now();
  const value = await call();

  run.log('step-ended', { step: step, durationMs: run.now() - startedAtMs });

  return value;
};

export const getHardStopDistance = (check: ListedCheck): HardStopDistance =>
{
  return { hardStopMs: check.deadlines.hardStopMs, nowMs: check.run.now() };
};

// The signal ends the request and the body of its answer.
export const bindFetchToSignal = (fetchFile: typeof fetch, signal: AbortSignal): typeof fetch =>
{
  return (input, init) =>
  {
    return fetchFile(input, { ...init, signal: signal });
  };
};

// An entry never costs a verdict, so an error nobody expects of one is a reason too.
export const attemptEntry = async <T>(
  makeEntry: () => Promise<Result<T, string>> | Result<T, string>,
): Promise<Result<T, string>> =>
{
  try
  {
    return await makeEntry();
  }
  catch (e)
  {
    return { success: false, error: `the entry failed with an unexpected error: ${formatErrorCause(e)}` };
  }
};

// The plan of the entry a check saves itself.
export type EntryPlanning = Result<ArtifactEntryPlan, ConfinedRunFault>;

export const NO_ENTRY_TIME_REASON = 'the hard stop leaves the entry no time';
