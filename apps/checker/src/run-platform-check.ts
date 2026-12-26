import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer, CheckProvenance, CheckRun } from '@rattlebell/contract/checks';
import type { RegistryClient } from '@rattlebell/contract/client';
import type { Version } from '@rattlebell/contract/versions';

import type { CheckDeadlines } from './check-deadline.ts';
import type { CheckedVersion, CheckGraph } from './check-graph.ts';
import type { CheckerEnvironment } from './checker-environment.ts';
import type { CheckerLog } from './checker-log.ts';
import type { CheckerUser } from './checker-user.ts';
import type { PlatformCheckStorage } from './platform-check-storage.ts';
import type { ProverJob, ProverOutput } from './prover-job.ts';
import type { ProvingToolchain } from './proving-toolchain.ts';

import { chown, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';
import { createRegistryClient } from '@rattlebell/contract/client';
import { formatCompilerKey, isSameCompiler } from '@rattlebell/contract/compilers';
import { listPackageNames } from '@rattlebell/contract/names';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { cargoRattleIdentity } from '@rattlebell/proof-system/cargo-rattle';

import { buildNoVerdictAnswer, buildResultDocument, buildTimedOutAnswer } from './check-answer.ts';
import { getCheckDeadlines, getProverTimeout } from './check-deadline.ts';
import { buildCheckCombination, buildCheckGraph } from './check-graph.ts';
import { buildCheckerHomePaths, runAsCheckerUser } from './checker-user.ts';
import { formatErrorCause } from './error-cause.ts';
import { parseProverOutput } from './prover-job.ts';
import { findProvingToolchain } from './proving-toolchain.ts';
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
  endCheckerProcesses: () => Promise<ChildProcessOutcome>;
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

type CheckStep = 'toolchain' | 'tarballs' | 'proof';

const measureStep = async <T>(run: PlatformCheckRunParams, step: CheckStep, call: () => Promise<T>): Promise<T> =>
{
  const startedAtMs = run.now();
  const value = await call();

  run.log('step-ended', { step: step, durationMs: run.now() - startedAtMs });

  return value;
};

const findCheckRunFault = (checkRun: CheckRun, environment: CheckerEnvironment): string | null =>
{
  if (
    checkRun.name !== environment.name
    || checkRun.version !== environment.version
    || !isSameCompiler(checkRun.compiler, environment.compiler)
  )
  {
    return 'the registry answered a check of another version or compiler';
  }

  return null;
};

const loadCheckGraph = async (check: ListedCheck): Promise<CheckGraph> =>
{
  const environment = check.run.environment;
  const checkRun = await check.registryClient.packages.getCheckRun({
    name: environment.name,
    version: environment.version,
    compiler: formatCompilerKey(environment.compiler),
  });

  if (!checkRun.success)
  {
    return { kind: 'broken', reason: `the registry answered the check with the error ${checkRun.error.code}` };
  }

  const checkRunFault = findCheckRunFault(checkRun.value, environment);

  if (checkRunFault !== null)
  {
    return { kind: 'broken', reason: checkRunFault };
  }

  if (checkRun.value.progress !== 'running')
  {
    return { kind: 'broken', reason: `the check is ${checkRun.value.progress}, not running` };
  }

  const combination = buildCheckCombination(environment, checkRun.value.dependencies);
  const documents = await Promise.all(
    listPackageNames(combination).map((name) =>
    {
      return check.registryClient.packages.getPackageDocument({ name: name });
    }),
  );
  const failedDocument = documents.find((document) => !document.success);

  if (failedDocument !== undefined)
  {
    return {
      kind: 'broken',
      reason: `the registry answered a package of the check with the error ${failedDocument.error.code}`,
    };
  }

  return buildCheckGraph({
    combination: combination,
    documents: documents.flatMap((document) => document.success ? [document.value] : []),
  });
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

  if (loaded.kind === 'failed')
  {
    return `${tarballText} could not be loaded: ${loaded.reason}`;
  }

  const spooled = await spoolVerifiedArchive({
    stream: loaded.body,
    archiveFilePath: params.tarballFilePath,
    expectedIntegrity: params.version.integrity,
    expectedSizeBytes: params.version.sizeBytes,
    rules: packageArchiveRules,
  });

  return spooled.success ? null : `${tarballText} is not the listed one: ${spooled.error.message}`;
};

// The tarballs and the job belong to root, and the two folders the prover process writes to belong to its user.
const writeProverJob = async (params: {
  check: ListedCheck;
  versions: CheckedVersion[];
  toolchainFolderPath: string;
}): Promise<string | null> =>
{
  const user = params.check.run.checkerUser;
  const paths = buildCheckerHomePaths(user.home);
  const packages: ProverJob['packages'] = [];

  try
  {
    await mkdir(paths.tarballsFolderPath);

    for (const version of params.versions)
    {
      const tarballFilePath = join(paths.tarballsFolderPath, `${version.name}.tgz`);
      const fault = await spoolTarball({ check: params.check, version: version, tarballFilePath: tarballFilePath });

      if (fault !== null)
      {
        return fault;
      }

      packages.push({
        name: version.name,
        version: version.version,
        integrity: version.integrity,
        tarballFilePath: tarballFilePath,
      });
    }

    const job: ProverJob = {
      rootName: params.check.run.environment.name,
      packages: packages,
      toolchain: {
        compiler: params.check.toolchain.compiler,
        integrities: params.check.toolchain.integrities,
        folderPath: params.toolchainFolderPath,
      },
      workFolderPath: paths.workFolderPath,
      proofDeadlineMs: params.check.deadlines.proofDeadlineMs,
    };

    await writeFile(paths.jobFilePath, JSON.stringify(job));

    for (const folderPath of [paths.workFolderPath, paths.temporaryFolderPath])
    {
      await mkdir(folderPath);
      await chown(folderPath, user.uid, user.gid);
    }

    return null;
  }
  catch (e)
  {
    return `the job of the prover process could not be written: ${formatErrorCause(e)}`;
  }
};

const runProver = async (check: ListedCheck): Promise<ProverOutput> =>
{
  const timeout = getProverTimeout({ hardStopMs: check.deadlines.hardStopMs, nowMs: check.run.now() });

  if (timeout === null)
  {
    return { kind: 'timed-out' };
  }

  const prover = await runAsCheckerUser({
    user: check.run.checkerUser,
    pathVariable: check.run.pathVariable,
    command: [
      ...check.run.programCommand,
      'prove',
      buildCheckerHomePaths(check.run.checkerUser.home).jobFilePath,
    ],
    timeout: timeout,
    onStderrLine: (line) =>
    {
      check.run.log('prover-stderr', { line: line });
    },
  });
  // The prover process has ended, but a process below it may live on.
  const processesEnd = await check.run.endCheckerProcesses();

  if (!hasSucceeded(processesEnd))
  {
    return {
      kind: 'failed',
      reason: `the end of the processes of the checker user ${formatChildProcessOutcome(processesEnd)}`,
    };
  }

  if (prover.end.kind === 'timed-out')
  {
    return { kind: 'timed-out' };
  }

  if (!hasSucceeded(prover.end))
  {
    return { kind: 'failed', reason: `the prover process ${formatChildProcessOutcome(prover.end)}` };
  }

  return parseProverOutput(prover.stdoutLines);
};

const proveCheck = async (check: ListedCheck): Promise<ProverOutput> =>
{
  const graph = await loadCheckGraph(check);

  if (graph.kind === 'broken')
  {
    return { kind: 'failed', reason: graph.reason };
  }

  const toolchainFolder = await measureStep(check.run, 'toolchain', () =>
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

  if (toolchainFolder.kind === 'failed')
  {
    return toolchainFolder;
  }

  const jobFault = await measureStep(check.run, 'tarballs', () =>
  {
    return writeProverJob({
      check: check,
      versions: graph.versions,
      toolchainFolderPath: toolchainFolder.folderPath,
    });
  });

  if (jobFault !== null)
  {
    return { kind: 'failed', reason: jobFault };
  }

  return measureStep(check.run, 'proof', () =>
  {
    return runProver(check);
  });
};

const toCheckAnswer = (output: ProverOutput, timeoutSeconds: number): CheckAnswer =>
{
  switch (output.kind)
  {
    case 'answered':
      return output.answer;
    case 'timed-out':
      return buildTimedOutAnswer(timeoutSeconds);
    case 'failed':
      return buildNoVerdictAnswer(output.reason);
  }
};

const decideCheckAnswer = async (check: ListedCheck): Promise<CheckAnswer> =>
{
  const output = await proveCheck(check);

  if (output.kind === 'failed')
  {
    check.run.log('check-undecided', { reason: output.reason });
  }

  // A load the hard stop aborted fails with a cause of its own.
  const end: ProverOutput = output.kind === 'failed' && check.signal.aborted ? { kind: 'timed-out' } : output;

  return toCheckAnswer(end, check.run.environment.timeoutSeconds);
};

// Decides the answer of the check and saves it. Without a listed toolchain there is no provenance, so no document
// either; that and a failed save are the ends that exit 1.
export const runPlatformCheck = async (params: PlatformCheckRunParams): Promise<PlatformCheckRunEnd> =>
{
  const environment = params.environment;
  const deadlines = getCheckDeadlines({
    startedAtMs: params.startedAtMs,
    timeoutSeconds: environment.timeoutSeconds,
  });
  const signal = AbortSignal.timeout(Math.max(0, deadlines.hardStopMs - params.now()));
  const registryClient = createRegistryClient({
    baseUrl: environment.registryUrl,
    fetch: (input, init) =>
    {
      return params.fetch(input, { ...init, signal: signal });
    },
    token: null,
  });
  const listed = await registryClient.toolchains.getToolchainList({});

  if (!listed.success)
  {
    params.log('toolchain-not-listed', { reason: listed.error.code });

    return 'toolchain-not-listed';
  }

  const toolchain = findProvingToolchain(listed.value.toolchains, environment.compiler);

  if (toolchain === null)
  {
    params.log('toolchain-not-listed', { reason: 'the registry lists no toolchain with a proof kit for the compiler' });

    return 'toolchain-not-listed';
  }

  const answer = await decideCheckAnswer({
    run: params,
    toolchain: toolchain,
    registryClient: registryClient,
    deadlines: deadlines,
    signal: signal,
  });

  params.log('check-answered', { state: answer.state, cause: answer.cause.kind });

  const provenance: CheckProvenance = {
    ...toolchain.integrities,
    proofSystem: cargoRattleIdentity,
    bellVersion: params.bellVersion,
  };
  const saved = await params.storage.saveResultDocument(
    buildResultDocument({ identity: environment, provenance: provenance, answer: answer }),
  );

  if (saved.kind === 'failed')
  {
    params.log('result-not-saved', { reason: saved.reason });

    return 'result-not-saved';
  }

  params.log('result-saved', { state: answer.state });

  return 'result-saved';
};
