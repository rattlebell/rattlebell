import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckedProgram, CheckProvenance } from '@rattlebell/contract/checks';
import type { RegistryClient } from '@rattlebell/contract/client';
import type { Result } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { CheckDeadlines } from './check/deadline.ts';
import type { CheckedVersion } from './check/versions.ts';
import type { CheckerEnvironment } from './checker/environment.ts';
import type { CheckerLog } from './checker/log.ts';
import type { CheckerUser } from './checker/user.ts';
import type { PlatformCheckStorage } from './platform-check-storage.ts';
import type { ProverJob, ProverReport } from './prover-job.ts';
import type { ProvingToolchain } from './proving-toolchain.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';
import { createRegistryClient } from '@rattlebell/contract/client';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { collectResults } from '@rattlebell/contract/errors';
import { listPackageNames } from '@rattlebell/contract/names';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { buildTimedOutAnswer } from '@rattlebell/contract/reported-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { cargoRattleIdentity } from '@rattlebell/proof-system/cargo-rattle';

import { getCheckDeadlines, getProverTimeout } from './check/deadline.ts';
import { buildResultDocument } from './check/result-document.ts';
import { buildCheckCombination, listCheckedVersions } from './check/versions.ts';
import { buildCheckerHomePaths, createCheckerFolders, runAsCheckerUser } from './checker/user.ts';
import { loadProvingToolchain } from './load-proving-toolchain.ts';
import { loadProvedProgram } from './proved-program.ts';
import { buildAnswerReport, buildNoVerdictReport, buildProvedProgramPath, parseProverReport } from './prover-job.ts';
import { prepareToolchainFolder } from './toolchain-folder.ts';

export type PlatformCheckRunEnd = 'result-saved' | 'result-not-saved' | 'toolchain-not-listed';

type PlatformCheckRunParams = {
  environment: CheckerEnvironment;
  startedAtMs: number;
  storage: PlatformCheckStorage;
  fetch: typeof fetch;
  checkerUser: CheckerUser;
  // The PATH of the prover process.
  pathVariable: string;
  // What starts this program again; the words of its command prove follow.
  programCommand: string[];
  toolchainsFolderPath: string;
  bellVersion: Version;
  endCheckerProcesses: (onStderrLine: (line: string) => void) => Promise<ChildProcessOutcome>;
  now: () => number;
  log: CheckerLog;
};

// A check whose toolchain the registry lists, so it always ends with a result document.
type ListedCheck = {
  run: PlatformCheckRunParams;
  toolchain: ProvingToolchain;
  registryClient: RegistryClient;
  deadlines: CheckDeadlines;
  // Aborts at the hard stop.
  signal: AbortSignal;
};

type CheckStep = 'toolchain' | 'tarballs' | 'proof' | 'programs';

const measureStep = async <T>(run: PlatformCheckRunParams, step: CheckStep, call: () => Promise<T>): Promise<T> =>
{
  const startedAtMs = run.now();
  const value = await call();

  run.log('step-ended', { step: step, durationMs: run.now() - startedAtMs });

  return value;
};

const loadCheckedVersions = async (check: ListedCheck): Promise<Result<CheckedVersion[], string>> =>
{
  const checkRun = await check.registryClient.packages.getCheckRun({
    name: check.run.environment.name,
    version: check.run.environment.version,
    compiler: formatCompilerKey(check.run.environment.compiler),
  });

  if (!checkRun.success)
  {
    return { success: false, error: `the registry answered the check with the error ${checkRun.error.code}` };
  }

  const combination = buildCheckCombination(check.run.environment, checkRun.value);

  if (!combination.success)
  {
    return combination;
  }

  const documents = collectResults(
    await Promise.all(
      listPackageNames(combination.value).map((name) =>
      {
        return check.registryClient.packages.getPackageDocument({ name: name });
      }),
    ),
  );

  if (!documents.success)
  {
    return {
      success: false,
      error: `the registry answered a package of the check with the error ${documents.error.code}`,
    };
  }

  return listCheckedVersions({ combination: combination.value, documents: documents.value });
};

// The runner compares each tarball with its integrity and reads no entry of it.
const spoolTarball = async (params: {
  check: ListedCheck;
  version: CheckedVersion;
  tarballFilePath: string;
}): Promise<string | null> =>
{
  const tarballText = `the tarball of ${params.version.name} ${params.version.version}`;
  const loaded = await params.check.run.storage.loadRegistryObject(
    buildTarballKey(params.version.name, params.version.version),
    params.check.signal,
  );

  if (!loaded.success)
  {
    return `${tarballText} could not be loaded: ${loaded.error}`;
  }

  const spooled = await spoolVerifiedArchive({
    stream: loaded.value,
    archiveFilePath: params.tarballFilePath,
    expectedIntegrity: params.version.integrity,
    expectedSizeBytes: params.version.sizeBytes,
    rules: packageArchiveRules,
  });

  return spooled.success ? null : `${tarballText} is not the listed one: ${spooled.error.message}`;
};

const spoolTarballs = async (params: {
  check: ListedCheck;
  versions: CheckedVersion[];
  tarballsFolderPath: string;
}): Promise<Result<ProverJob['packages'], string>> =>
{
  const packages: ProverJob['packages'] = [];

  for (const version of params.versions)
  {
    const tarballFilePath = join(params.tarballsFolderPath, `${version.name}.tgz`);
    const fault = await spoolTarball({ check: params.check, version: version, tarballFilePath: tarballFilePath });

    if (fault !== null)
    {
      return { success: false, error: fault };
    }

    packages.push({
      name: version.name,
      version: version.version,
      integrity: version.integrity,
      tarballFilePath: tarballFilePath,
    });
  }

  return { success: true, value: packages };
};

// Puts into the home of the checker user what the prover process reads, the verified tarballs and its job, which belong
// to root, and the two folders it writes to, which belong to that user.
const prepareProverInput = async (params: {
  check: ListedCheck;
  versions: CheckedVersion[];
  toolchainFolderPath: string;
}): Promise<Result<null, string>> =>
{
  const paths = buildCheckerHomePaths(params.check.run.checkerUser.home);
  const prepared = await attemptSystemCall(async (): Promise<Result<null, string>> =>
  {
    await mkdir(paths.tarballsFolderPath);

    const packages = await spoolTarballs({
      check: params.check,
      versions: params.versions,
      tarballsFolderPath: paths.tarballsFolderPath,
    });

    if (!packages.success)
    {
      return packages;
    }

    const job: ProverJob = {
      rootName: params.check.run.environment.name,
      packages: packages.value,
      toolchain: {
        compiler: params.check.toolchain.compiler,
        integrities: params.check.toolchain.integrities,
        folderPath: params.toolchainFolderPath,
      },
      workFolderPath: paths.workFolderPath,
      proofDeadlineMs: params.check.deadlines.proofDeadlineMs,
      timeoutSeconds: params.check.run.environment.timeoutSeconds,
    };

    await writeFile(paths.jobFilePath, JSON.stringify(job));
    await createCheckerFolders(params.check.run.checkerUser);

    return { success: true, value: null };
  });

  return prepared.success
    ? prepared.value
    : { success: false, error: `the input of the prover process could not be written: ${prepared.error.code}` };
};

const runProver = async (check: ListedCheck): Promise<ProverReport> =>
{
  const timeout = getProverTimeout({ hardStopMs: check.deadlines.hardStopMs, nowMs: check.run.now() });

  if (timeout === null)
  {
    return buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds));
  }

  const logStderrLine = (line: string): void =>
  {
    check.run.log('prover-stderr', { line: line });
  };
  const prover = await runAsCheckerUser({
    user: check.run.checkerUser,
    pathVariable: check.run.pathVariable,
    command: [
      ...check.run.programCommand,
      'prove',
      buildCheckerHomePaths(check.run.checkerUser.home).jobFilePath,
    ],
    timeout: timeout,
    onStderrLine: logStderrLine,
  });
  // The prover process has ended, but a process below it may live on.
  const processesEnd = await check.run.endCheckerProcesses(logStderrLine);

  const isTimedOut = prover.end.kind === 'timed-out';
  const faults: string[] = [];

  if (!isTimedOut && !hasSucceeded(prover.end))
  {
    faults.push(`the prover process ${formatChildProcessOutcome(prover.end)}`);
  }

  if (!hasSucceeded(processesEnd))
  {
    faults.push(`the end of the processes of the checker user ${formatChildProcessOutcome(processesEnd)}`);
  }

  if (faults.length > 0)
  {
    return buildNoVerdictReport(faults.join(', and '));
  }

  return isTimedOut
    ? buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds))
    : parseProverReport(prover.stdoutLines);
};

const proveCheck = async (check: ListedCheck): Promise<ProverReport> =>
{
  const versions = await loadCheckedVersions(check);

  if (!versions.success)
  {
    return buildNoVerdictReport(versions.error);
  }

  const toolchainFolderPath = await measureStep(check.run, 'toolchain', () =>
  {
    return prepareToolchainFolder({
      toolchain: check.toolchain,
      toolchainsFolderPath: check.run.toolchainsFolderPath,
      loadArchive: (archive) =>
      {
        return check.run.storage.loadRegistryObject(buildCompilerArchiveKey(archive), check.signal);
      },
    });
  });

  if (!toolchainFolderPath.success)
  {
    return buildNoVerdictReport(toolchainFolderPath.error);
  }

  const proverInput = await measureStep(check.run, 'tarballs', () =>
  {
    return prepareProverInput({
      check: check,
      versions: versions.value,
      toolchainFolderPath: toolchainFolderPath.value,
    });
  });

  if (!proverInput.success)
  {
    return buildNoVerdictReport(proverInput.error);
  }

  return measureStep(check.run, 'proof', () =>
  {
    return runProver(check);
  });
};

const decideCheck = async (check: ListedCheck): Promise<ProverReport> =>
{
  const report = await proveCheck(check);
  const { answer } = report;

  if (answer.state !== 'undecided' || answer.cause.kind !== 'no-verdict')
  {
    return report;
  }

  check.run.log('check-undecided', { reason: answer.cause.message });

  // A load the hard stop aborted fails with a cause of its own.
  return check.signal.aborted
    ? buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds))
    : report;
};

type ProgramSaves = {
  programs: CheckedProgram[];
  unsavedPrograms: ProgramName[];
};

const saveProgram = async (
  check: ListedCheck,
  program: ProverReport['programs'][number],
): Promise<Result<CheckedProgram, string>> =>
{
  const { home, uid } = check.run.checkerUser;
  const loaded = await loadProvedProgram({
    filePath: buildProvedProgramPath(buildCheckerHomePaths(home), program.name),
    ownerUid: uid,
    integrity: program.integrity,
  });

  if (!loaded.success)
  {
    return loaded;
  }

  const saved = await check.run.storage.saveProgram({ name: program.name, bytes: loaded.value }, check.signal);

  return saved.success
    ? { success: true, value: { ...program, sizeBytes: loaded.value.length } }
    : { success: false, error: `its file could not be saved: ${saved.error}` };
};

// The proof holds without a file, so a program that is not saved leaves the answer as it is.
const savePrograms = async (check: ListedCheck, programs: ProverReport['programs']): Promise<ProgramSaves> =>
{
  const saves: ProgramSaves = { programs: [], unsavedPrograms: [] };

  // One after the other, so the runner holds the bytes of one alone.
  for (const program of programs)
  {
    const saved = await saveProgram(check, program);

    if (!saved.success)
    {
      check.run.log('program-not-saved', { name: program.name, reason: saved.error });
      saves.unsavedPrograms.push(program.name);

      continue;
    }

    saves.programs.push(saved.value);
  }

  return saves;
};

// Decides the answer of the check and saves it. Without a listed toolchain there is no provenance, so no document
// either; that and a failed save are the ends that exit 1.
export const runPlatformCheck = async (params: PlatformCheckRunParams): Promise<PlatformCheckRunEnd> =>
{
  const deadlines = getCheckDeadlines({
    startedAtMs: params.startedAtMs,
    timeoutSeconds: params.environment.timeoutSeconds,
  });
  const signal = AbortSignal.timeout(Math.max(0, deadlines.hardStopMs - params.now()));
  const registryClient = createRegistryClient({
    baseUrl: params.environment.registryUrl,
    fetch: (input, init) =>
    {
      return params.fetch(input, { ...init, signal: signal });
    },
    token: null,
  });
  const toolchain = await loadProvingToolchain(registryClient, params.environment.compiler);

  if (!toolchain.success)
  {
    params.log('toolchain-not-listed', { reason: toolchain.error });

    return 'toolchain-not-listed';
  }

  const check: ListedCheck = {
    run: params,
    toolchain: toolchain.value,
    registryClient: registryClient,
    deadlines: deadlines,
    signal: signal,
  };
  const { answer, programs } = await decideCheck(check);

  params.log('check-answered', { state: answer.state, cause: answer.cause.kind });

  const saves = programs.length === 0
    ? { programs: [], unsavedPrograms: [] }
    : await measureStep(params, 'programs', () => savePrograms(check, programs));

  // Of what the runner knows itself: a package under check could have written what the prover process prints.
  const provenance: CheckProvenance = {
    ...toolchain.value.integrities,
    proofSystem: cargoRattleIdentity,
    bellVersion: params.bellVersion,
  };
  const saved = await params.storage.saveResultDocument(
    buildResultDocument({
      identity: params.environment,
      provenance: provenance,
      answer: answer,
      programs: saves.programs,
      unsavedPrograms: saves.unsavedPrograms,
    }),
  );

  if (!saved.success)
  {
    params.log('result-not-saved', { reason: saved.error });

    return 'result-not-saved';
  }

  params.log('result-saved', { state: answer.state });

  return 'result-saved';
};
