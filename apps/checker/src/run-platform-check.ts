import type { ChildProcessOutcome, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { CheckedProgram, CheckProvenance } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { SizedIntegrity, Version } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { CheckDeadlines, HardStopDistance } from './check/deadline.ts';
import type { CheckedVersion } from './check/versions.ts';
import type { CheckerEnvironment } from './checker/environment.ts';
import type { CheckerLog, CheckerLogEvent } from './checker/log.ts';
import type { CheckerUser } from './checker/user.ts';
import type { PackageSource } from './package-source.ts';
import type { PlatformCheckStorage } from './platform-check-storage.ts';
import type { ConfinedRun, ConfinedRunFault, ProverJob, ProverReport } from './prover-job.ts';
import type { ProvingToolchain } from './proving-toolchain.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import { buildPlatformCheckProgramKey, buildPlatformCheckResultKey } from '@rattlebell/contract/checks';
import { createRegistryClient } from '@rattlebell/contract/client';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { listPackageNames } from '@rattlebell/contract/names';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { buildTimedOutAnswer } from '@rattlebell/contract/reported-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { cargoRattleIdentity } from '@rattlebell/proof-system/cargo-rattle';

import { planCheckEntry } from './artifact-entry/plan-check-entry.ts';
import { saveArtifactEntry } from './artifact-entry/save-artifact-entry.ts';
import { getArtifactEntryMs, getCheckDeadlines, getCrateListTimeout, getProverTimeout } from './check/deadline.ts';
import { buildResultDocument } from './check/result-document.ts';
import { buildCheckCombination, listCheckedVersions } from './check/versions.ts';
import {
  buildCheckerHomePaths,
  clearCheckerTemporaryFolder,
  createCheckerFolders,
  runAsCheckerUser,
} from './checker/user.ts';
import { formatErrorCause } from './error-cause.ts';
import { loadProvingToolchain } from './load-proving-toolchain.ts';
import { createMemberPackageSource } from './member-package-source.ts';
import { loadProvedProgram } from './proved-program.ts';
import {
  buildAnswerReport,
  buildNoVerdictReport,
  buildProofFolderPath,
  buildProvedProgramPath,
  decideProverReport,
  parseCrateList,
  readCrateListLine,
} from './prover-job.ts';
import { createRoutePackageSource } from './route-package-source.ts';
import { prepareToolchainFolder } from './toolchain-folder.ts';

export type PlatformCheckRunEnd = 'result-saved' | 'result-not-saved' | 'toolchain-not-listed';

type PlatformCheckRunParams = {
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
  endCheckerProcesses: (onStderrLine: (line: string) => void) => Promise<ChildProcessOutcome>;
  now: () => number;
  log: CheckerLog;
};

// A check whose toolchain the registry lists, so it always ends with a result document.
type ListedCheck = {
  run: PlatformCheckRunParams;
  toolchain: ProvingToolchain;
  packageSource: PackageSource;
  // Of what the runner knows itself: a package under check could have written what a process of the checker user prints.
  provenance: CheckProvenance;
  deadlines: CheckDeadlines;
  // Aborts at the hard stop.
  signal: AbortSignal;
};

type CheckStep = 'toolchain' | 'tarballs' | 'crates' | 'proof' | 'programs' | 'artifacts';

const measureStep = async <T>(run: PlatformCheckRunParams, step: CheckStep, call: () => Promise<T>): Promise<T> =>
{
  const startedAtMs = run.now();
  const value = await call();

  run.log('step-ended', { step: step, durationMs: run.now() - startedAtMs });

  return value;
};

const loadCheckedVersions = async (check: ListedCheck): Promise<Result<CheckedVersion[], string>> =>
{
  const checkRun = await check.packageSource.loadCheckRun(check.run.environment);

  if (!checkRun.success)
  {
    return { success: false, error: `the registry answered the check with the error ${checkRun.error.code}` };
  }

  const combination = buildCheckCombination(check.run.environment, checkRun.value);

  if (!combination.success)
  {
    return combination;
  }

  const packages = collectResults(
    await Promise.all(listPackageNames(combination.value).map((name) => check.packageSource.loadPackage(name))),
  );

  if (!packages.success)
  {
    return {
      success: false,
      error: `the registry answered a package of the check with the error ${packages.error.code}`,
    };
  }

  return listCheckedVersions({ combination: combination.value, packages: packages.value });
};

// The runner compares each tarball with its integrity and reads no entry of it.
const spoolTarball = async (version: CheckedVersion, tarballFilePath: string): Promise<string | null> =>
{
  const tarballText = `the tarball of ${version.name} ${version.version}`;
  const loaded = await version.loadTarball();

  if (!loaded.success)
  {
    return `${tarballText} could not be loaded: ${loaded.error}`;
  }

  const spooled = await spoolVerifiedArchive({
    stream: loaded.value,
    archiveFilePath: tarballFilePath,
    expectedIntegrity: version.integrity,
    expectedSizeBytes: version.sizeBytes,
    rules: packageArchiveRules,
  });

  return spooled.success ? null : `${tarballText} is not the listed one: ${spooled.error.message}`;
};

const spoolTarballs = (
  versions: CheckedVersion[],
  tarballsFolderPath: string,
): Promise<Result<ProverJob['packages'], string>> =>
{
  return collectEachResult(versions, async (version): Promise<Result<ProverJob['packages'][number], string>> =>
  {
    const tarballFilePath = join(tarballsFolderPath, `${version.name}.tgz`);
    const fault = await spoolTarball(version, tarballFilePath);

    return fault === null
      ? {
        success: true,
        value: {
          name: version.name,
          version: version.version,
          integrity: version.integrity,
          tarballFilePath: tarballFilePath,
        },
      }
      : { success: false, error: fault };
  });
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

    const packages = await spoolTarballs(params.versions, paths.tarballsFolderPath);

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
      builtCrates: [],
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

type ConfinedCommandName = 'list-crates' | 'prove';

const stderrEvents: Record<ConfinedCommandName, CheckerLogEvent> = {
  'list-crates': 'crate-list-stderr',
  prove: 'prover-stderr',
};

// Starts this program again as the checker user over the job, and ends every process of that user after it.
const runConfined = async (params: {
  check: ListedCheck;
  commandName: ConfinedCommandName;
  timeout: ChildProcessTimeout;
}): Promise<ConfinedRun> =>
{
  const { run } = params.check;
  const logStderrLine = (line: string): void =>
  {
    run.log(stderrEvents[params.commandName], { line: line });
  };
  const command = await runAsCheckerUser({
    user: run.checkerUser,
    pathVariable: run.pathVariable,
    command: [
      ...run.programCommand,
      params.commandName,
      buildCheckerHomePaths(run.checkerUser.home).jobFilePath,
    ],
    timeout: params.timeout,
    onStderrLine: logStderrLine,
  });
  // The command has ended, but a process below it may live on.
  const processesEnd = await run.endCheckerProcesses(logStderrLine);

  return { ...command, processesEnd: processesEnd };
};

const getHardStopDistance = (check: ListedCheck): HardStopDistance =>
{
  return { hardStopMs: check.deadlines.hardStopMs, nowMs: check.run.now() };
};

// An entry never costs a verdict, so an error nobody expects of one is a reason too.
const attemptEntry = async <T>(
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

type EntryPlanning = Result<ArtifactEntryPlan, ConfinedRunFault>;

const NO_ENTRY_TIME_REASON = 'the hard stop leaves the entry no time';

// The plan stands before the prover process starts, so nothing that process writes reaches the key.
const planEntry = async (check: ListedCheck, versions: CheckedVersion[]): Promise<EntryPlanning> =>
{
  const timeout = getCrateListTimeout(getHardStopDistance(check));

  if (timeout === null)
  {
    return { success: false, error: { kind: 'timed-out', reason: NO_ENTRY_TIME_REASON } };
  }

  const line = readCrateListLine(
    await runConfined({ check: check, commandName: 'list-crates', timeout: timeout }),
  );

  if (!line.success && line.error.kind === 'processes-live-on')
  {
    return line;
  }

  // Whatever the end of the list was, so the proof has the room on the disk that the unpacked packages took.
  const cleared = await attemptEntry(() => clearCheckerTemporaryFolder(check.run.checkerUser));

  if (!cleared.success)
  {
    return {
      success: false,
      error: {
        kind: 'failed',
        reason: line.success ? cleared.error : `${line.error.reason}, and ${cleared.error}`,
      },
    };
  }

  if (!line.success)
  {
    return line;
  }

  const plan = await attemptEntry(() =>
  {
    const crateList = parseCrateList(line.value);

    return crateList.success
      ? planCheckEntry({
        crateList: crateList.value,
        versions: versions,
        rootName: check.run.environment.name,
        compiler: check.toolchain.compiler,
        provenance: check.provenance,
      })
      : crateList;
  });

  return plan.success ? plan : { success: false, error: { kind: 'failed', reason: plan.error } };
};

const runProver = async (check: ListedCheck): Promise<ProverReport> =>
{
  const timeout = getProverTimeout(getHardStopDistance(check));

  return timeout === null
    ? buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds))
    : decideProverReport(
      await runConfined({ check: check, commandName: 'prove', timeout: timeout }),
      check.run.environment.timeoutSeconds,
    );
};

type CheckProof = {
  report: ProverReport;
  // null for a check that asks for no entry, and for one that ended before its crate list.
  entryPlanning: EntryPlanning | null;
};

const buildUnprovedCheck = (reason: string): CheckProof =>
{
  return { report: buildNoVerdictReport(reason), entryPlanning: null };
};

const proveCheck = async (check: ListedCheck): Promise<CheckProof> =>
{
  const versions = await loadCheckedVersions(check);

  if (!versions.success)
  {
    return buildUnprovedCheck(versions.error);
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
    return buildUnprovedCheck(toolchainFolderPath.error);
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
    return buildUnprovedCheck(proverInput.error);
  }

  const entryPlanning = check.run.environment.savesArtifacts
    ? await measureStep(check.run, 'crates', () => planEntry(check, versions.value))
    : null;

  // A process that lives on could take the prover process over, since both have one uid.
  if (entryPlanning !== null && !entryPlanning.success && entryPlanning.error.kind === 'processes-live-on')
  {
    return buildUnprovedCheck(entryPlanning.error.reason);
  }

  return {
    report: await measureStep(check.run, 'proof', () => runProver(check)),
    entryPlanning: entryPlanning,
  };
};

const decideCheck = async (check: ListedCheck): Promise<CheckProof> =>
{
  const proof = await proveCheck(check);
  const { answer } = proof.report;

  if (answer.state !== 'undecided' || answer.cause.kind !== 'no-verdict')
  {
    return proof;
  }

  check.run.log('check-undecided', { reason: answer.cause.message });

  // A load the hard stop aborted fails with a cause of its own.
  return check.signal.aborted
    ? { ...proof, report: buildAnswerReport(buildTimedOutAnswer(check.run.environment.timeoutSeconds)) }
    : proof;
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

  const saved = await check.run.storage.saveObject({
    buildKey: (task) => buildPlatformCheckProgramKey({ ...task, programName: program.name }),
    body: { kind: 'bytes', bytes: loaded.value },
    contentType: 'application/octet-stream',
  }, check.signal);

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

const saveEntryFiles = (
  check: ListedCheck,
  plan: ArtifactEntryPlan,
): Promise<Result<SizedIntegrity, string>> | Result<SizedIntegrity, string> =>
{
  const { home, uid } = check.run.checkerUser;
  const entryMs = getArtifactEntryMs(getHardStopDistance(check));

  if (entryMs === null)
  {
    return { success: false, error: NO_ENTRY_TIME_REASON };
  }

  return saveArtifactEntry({
    plan: plan,
    proofFolderPath: buildProofFolderPath(buildCheckerHomePaths(home)),
    ownerUid: uid,
    storage: check.run.storage,
    signal: AbortSignal.any([check.signal, AbortSignal.timeout(entryMs)]),
  });
};

// Of an accepted version alone. Answers null, and logs why, where the entry does not stand whole.
const saveEntry = async (check: ListedCheck, planning: EntryPlanning): Promise<SizedIntegrity | null> =>
{
  const saved: Result<SizedIntegrity, string> = planning.success
    ? await measureStep(check.run, 'artifacts', () => attemptEntry(() => saveEntryFiles(check, planning.value)))
    : { success: false, error: planning.error.reason };

  if (!saved.success)
  {
    check.run.log('artifact-entry-not-saved', { reason: saved.error });

    return null;
  }

  return saved.value;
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
  const fetchUntilHardStop: typeof fetch = (input, init) =>
  {
    return params.fetch(input, { ...init, signal: signal });
  };
  const registryClient = createRegistryClient({
    baseUrl: params.environment.registryUrl,
    fetch: fetchUntilHardStop,
    token: null,
  });
  const publicSource = createRoutePackageSource({
    routes: registryClient.packages,
    loadTarball: (name, version) =>
    {
      return params.storage.loadRegistryObject(buildTarballKey(name, version), signal);
    },
  });
  const packageSource = params.environment.memberAccess === null
    ? publicSource
    : createMemberPackageSource({
      registryUrl: params.environment.registryUrl,
      fetch: fetchUntilHardStop,
      memberAccess: params.environment.memberAccess,
      publicSource: publicSource,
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
    packageSource: packageSource,
    provenance: {
      ...toolchain.value.integrities,
      proofSystem: cargoRattleIdentity,
      bellVersion: params.bellVersion,
    },
    deadlines: deadlines,
    signal: signal,
  };
  const { report: { answer, programs }, entryPlanning } = await decideCheck(check);

  params.log('check-answered', { state: answer.state, cause: answer.cause.kind });

  const saves = programs.length === 0
    ? { programs: [], unsavedPrograms: [] }
    : await measureStep(params, 'programs', () => savePrograms(check, programs));

  const artifactEntry = answer.state === 'accepted' && entryPlanning !== null
    ? await saveEntry(check, entryPlanning)
    : null;
  const document = buildResultDocument({
    identity: params.environment,
    provenance: check.provenance,
    answer: answer,
    programs: saves.programs,
    unsavedPrograms: saves.unsavedPrograms,
    artifactEntry: artifactEntry,
  });
  // The last save of a check, since the registry reads the check as answered once the document stands.
  const saved = await params.storage.saveObject({
    buildKey: buildPlatformCheckResultKey,
    body: { kind: 'bytes', bytes: JSON.stringify(document) },
    contentType: 'application/json',
  }, null);

  if (!saved.success)
  {
    params.log('result-not-saved', { reason: saved.error });

    return 'result-not-saved';
  }

  params.log('result-saved', { state: answer.state });

  return 'result-saved';
};
