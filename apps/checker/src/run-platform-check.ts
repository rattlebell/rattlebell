import type { CheckedProgram } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { EntryPlanning, ListedCheck, PlatformCheckRunParams } from './check/listed-check.ts';
import type { ProverReport } from './prover-job.ts';

import { buildEndingFetch } from '@rattlebell/contract/bound-fetch';
import { buildPlatformCheckProgramKey, buildPlatformCheckResultKey } from '@rattlebell/contract/checks';
import { createRegistryClient } from '@rattlebell/contract/client';
import { buildTarballKey } from '@rattlebell/contract/registry-layout';
import { cargoRattleIdentity } from '@rattlebell/proof-system/cargo-rattle';

import { saveArtifactEntry } from './artifact-entry/save-artifact-entry.ts';
import { getArtifactEntryMs, getCheckDeadlines } from './check/deadline.ts';
import { attemptEntry, getHardStopDistance, measureStep, NO_ENTRY_TIME_REASON } from './check/listed-check.ts';
import { decideCheck } from './check/prove-check.ts';
import { buildResultDocument } from './check/result-document.ts';
import { buildCheckerHomePaths } from './checker/user.ts';
import { loadProvingToolchain } from './load-proving-toolchain.ts';
import { createMemberPackageSource } from './member-package-source.ts';
import { loadProvedProgram } from './proved-program.ts';
import { buildProofFolderPath, buildProvedProgramPath } from './prover-job.ts';
import { createRoutePackageSource } from './route-package-source.ts';

export type PlatformCheckRunEnd = 'result-saved' | 'result-not-saved' | 'toolchain-not-listed';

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
  const fetchUntilHardStop = buildEndingFetch(params.fetch, signal);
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
  const { report: { answer, programs }, ownEntryPlanning } = await decideCheck(check);

  params.log('check-answered', { state: answer.state, cause: answer.cause.kind });

  const saves = programs.length === 0
    ? { programs: [], unsavedPrograms: [] }
    : await measureStep(params, 'programs', () => savePrograms(check, programs));

  const artifactEntry = answer.state === 'accepted' && ownEntryPlanning !== null
    ? await saveEntry(check, ownEntryPlanning)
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
