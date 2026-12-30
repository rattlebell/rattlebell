import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { KeptPackage, KeptPackageRecord } from '../lib/kept-programs.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { CommandOwnerRecord, ForeseenPackage, PackagePlan } from './keep-programs.ts';
import type { LoadedPackage } from './published-program.ts';

import { formatPackageCall } from '../lib/package-arguments.ts';
import { buildRegistryClient } from '../lib/registry.ts';
import { isVersionRefusalError } from '../resolve/published-package.ts';
import { buildRunDocumentLoader } from './install.ts';
import { foreseePackagePrograms, loadPackageToKeep, planPackagePrograms } from './keep-programs.ts';
import { findKeptRecords } from './kept-package-search.ts';

// What bell update -g, its dry run, and bell outdated -g share: which version a kept package moves to, and what that
// would change.

export const UPDATE_COMMAND_TEXT = 'bell update -g';

export type UpdateRun = {
  context: CommandContext;
  compilerFolderPath: string | null;
  loadDocument: LoadDocument;
  // --yes.
  isConfirmed: boolean;
};

export const buildUpdateRun = (
  context: CommandContext,
  options: { compilerFolderPath: string | null; isConfirmed: boolean; isDryRun: boolean; },
): UpdateRun =>
{
  // A preview reads the registry without replacing the answers a later offline run will use.
  const reader = options.isDryRun && context.offline === null
    ? { ...context, registry: buildRegistryClient(context, context.token) }
    : context;

  return {
    context: reader,
    compilerFolderPath: options.compilerFolderPath,
    loadDocument: buildRunDocumentLoader(reader),
    isConfirmed: options.isConfirmed,
  };
};

// Which kept packages a call names.
export type UpdateSelection = {
  // null for every one.
  names: PackageName[] | null;
  usage: string;
};

export const findRecordsToUpdate = (
  records: KeptPackageRecord[],
  selection: UpdateSelection,
): BellResult<KeptPackageRecord[]> =>
{
  return selection.names === null
    ? { success: true, value: records }
    : findKeptRecords({ records: records, names: selection.names, usage: selection.usage });
};

// The newest version bell takes, or the kept one while that is newer: a prerelease is taken by its name alone, so it is
// not among the versions the newest one comes from. A kept version bell refuses by now, such as after a yank, gives way
// to what the search for the newest one answered: an older version, or its refusal.
const loadUpdatedPackage = async (run: UpdateRun, keptPackage: KeptPackage): Promise<BellResult<LoadedPackage>> =>
{
  const addCall = formatPackageCall({
    context: run.context,
    commandText: 'bell add -g',
    options: { compiler: run.compilerFolderPath },
    name: keptPackage.name,
    version: null,
  });
  const loadVersion = (version: Version | null): Promise<BellResult<LoadedPackage>> =>
  {
    return loadPackageToKeep({
      context: run.context,
      compilerFolderPath: run.compilerFolderPath,
      loadDocument: run.loadDocument,
      keptPackage: keptPackage,
      young: { kind: 'wait' },
      name: keptPackage.name,
      version: version,
      // This command takes names alone.
      otherVersionFix: `Run \`${addCall}@<version>\` to take another version; \`bell info ${
        formatPackageDisplayName(keptPackage.name)
      }\` lists them.`,
      retryText: `\`${addCall}\``,
    });
  };
  const newest = await loadVersion(null);
  const isNewestTheAnswer = newest.success
    ? compareVersions(newest.value.resolved.version.version, keptPackage.version) >= 0
    : !isVersionRefusalError(newest.error);

  if (isNewestTheAnswer)
  {
    return newest;
  }

  const kept = await loadVersion(keptPackage.version);

  return !kept.success && isVersionRefusalError(kept.error) ? newest : kept;
};

type PackageUpdate = Parameters<typeof planPackagePrograms>[0];

// The package as its update takes it, for the update and for a plan alike.
export const loadPackageUpdate = async (
  run: UpdateRun,
  params: Pick<PackageUpdate, 'records' | 'vacatedLinkPaths'> & { keptPackage: KeptPackage; },
): Promise<BellResult<PackageUpdate>> =>
{
  const loaded = await loadUpdatedPackage(run, params.keptPackage);

  return loaded.success
    ? {
      success: true,
      value: {
        context: run.context,
        compilerFolderPath: run.compilerFolderPath,
        records: params.records,
        vacatedLinkPaths: params.vacatedLinkPaths,
        keptPackage: params.keptPackage,
        loaded: loaded.value,
        requestedPrograms: params.keptPackage.requestedPrograms,
        // Without a version, bell add -g would take the kept one.
        suggestedVersion: loaded.value.resolved.version.version,
        isConfirmed: run.isConfirmed,
        commandText: UPDATE_COMMAND_TEXT,
      },
    }
    : loaded;
};

type PlannedUpdateReady = {
  kind: 'ready';
  keptPackage: KeptPackage;
  loaded: LoadedPackage;
  plan: Pick<PackagePlan, 'isChanged' | 'needsConfirmation'>;
  foreseen: ForeseenPackage;
};

type PlannedUpdateFailed = {
  kind: 'failed';
  name: PackageName;
  // null where nobody can read the record.
  keptVersion: Version | null;
  error: BellError;
};

export type PlannedUpdate = PlannedUpdateReady | PlannedUpdateFailed;

// What the updates before a package would have left behind.
type ForeseenState = {
  records: CommandOwnerRecord[];
  vacatedLinkPaths: string[];
};

const planUpdate = async (
  run: UpdateRun,
  state: ForeseenState,
  record: KeptPackageRecord,
): Promise<PlannedUpdate> =>
{
  if (!record.keptPackage.success)
  {
    return { kind: 'failed', name: record.name, keptVersion: null, error: record.keptPackage.error };
  }

  const keptPackage = record.keptPackage.value;
  const fail = (error: BellError): PlannedUpdate =>
  {
    return { kind: 'failed', name: record.name, keptVersion: keptPackage.version, error: error };
  };
  const update = await loadPackageUpdate(run, { ...state, keptPackage: keptPackage });

  if (!update.success)
  {
    return fail(update.error);
  }

  const plan = await planPackagePrograms(update.value);

  if (!plan.success)
  {
    return fail(plan.error);
  }

  const foreseen = await foreseePackagePrograms(update.value, plan.value);

  return foreseen.success
    ? {
      kind: 'ready',
      keptPackage: keptPackage,
      loaded: update.value.loaded,
      plan: plan.value,
      foreseen: foreseen.value,
    }
    : fail(foreseen.error);
};

const foreseeState = (state: ForeseenState, planned: PlannedUpdate): ForeseenState =>
{
  if (planned.kind === 'failed')
  {
    return state;
  }

  const { name } = planned.keptPackage;

  return {
    records: state.records.map((record) =>
    {
      return record.name === name
        ? { name: name, keptPackage: { success: true, value: { name: name, commands: planned.foreseen.commands } } }
        : record;
    }),
    vacatedLinkPaths: [...state.vacatedLinkPaths, ...planned.foreseen.vacatedLinkPaths],
  };
};

// Plans the updates one after another, each as if those before it had happened, since one can give a command name away
// that the next one takes. It reads alone and takes no lock, so it shows the moment it runs in.
export const planKeptPackageUpdates = async (
  run: UpdateRun,
  selection: UpdateSelection,
): Promise<BellResult<PlannedUpdate[]>> =>
{
  const records = await run.context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return records;
  }

  const recordsToUpdate = findRecordsToUpdate(records.value, selection);

  if (!recordsToUpdate.success)
  {
    return recordsToUpdate;
  }

  const updates: PlannedUpdate[] = [];
  let state: ForeseenState = { records: records.value, vacatedLinkPaths: [] };

  for (const record of recordsToUpdate.value)
  {
    const planned = await planUpdate(run, state, record);

    updates.push(planned);
    state = foreseeState(state, planned);
  }

  return { success: true, value: updates };
};
