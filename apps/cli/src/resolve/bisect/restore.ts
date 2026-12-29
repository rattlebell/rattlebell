import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageAtVersion, PackageName } from '@rattlebell/contract/names';
import type { CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { setManifestDependencies } from '@rattlebell/contract/manifest';
import { buildExactRange } from '@rattlebell/contract/versions';
import { buildCandidateContext, findCombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChange } from '../../lib/locked-packages.ts';
import type { TakingCall } from '../release-age-exclusion.ts';
import type { ProjectGraphSearch, ProjectGraphSearchUnsuccessful } from '../resolve.ts';
import type { BisectInputs } from './changes.ts';
import type { RestoredChange } from './found-culprits.ts';

import { listPackageChanges } from '../../lib/locked-packages.ts';
import { findTakingList, formatTakingCall } from '../release-age-exclusion.ts';
import { searchInstallableGraph } from '../resolve.ts';

type RestoreCommand = {
  kind: 'command';
  command: string;
  // The packages the call makes direct dependencies of the project; empty where the project lists each already.
  addsDependencies: PackageName[];
  // What the call moves beside the packages it names.
  movesAlong: PackageChange[];
};

type RestoreRefusal = CombinedVersionRefusal | ProjectGraphSearchUnsuccessful;

export type RestoreNone = {
  kind: 'none';
  // Why the first call that was tried does not stand; no other one that was tried does.
  refusal: RestoreRefusal;
};

// An error or an interrupt came before it was known.
type RestoreUnsettled = {
  kind: 'unsettled';
  // A sentence.
  reason: string;
};

// The way back to the last version that proves.
export type Restore = RestoreCommand | RestoreNone | RestoreUnsettled;

// One call of bell add, with exact versions.
type RestoreCall = {
  change: RestoredChange;
  list: TakingCall['list'];
  // Those the call names, of the change and of its other updates.
  packages: PackageAtVersion[];
};

// A call that brings its change back.
type RestoringCall = {
  call: RestoreCall;
  // The one the call leads to.
  lockfile: LockfileFormat2;
};

type SearchedCall = {
  // As the call writes it.
  root: ProjectManifest;
  search: ProjectGraphSearch;
  // null where the call does not bring its change back.
  restoring: RestoringCall | null;
};

const getCallList = (root: ProjectManifest, name: PackageName): TakingCall['list'] =>
{
  return findTakingList(root, name) ?? 'dependencies';
};

const isListed = (root: ProjectManifest, name: PackageName): boolean =>
{
  return findTakingList(root, name) !== null;
};

// null for packages of two lists, since a call writes to one list alone.
const findJointList = (root: ProjectManifest, change: RestoredChange): TakingCall['list'] | null =>
{
  const [list, ...furtherLists] = new Set(change.packages.map(({ name }) => getCallList(root, name)));

  return list === undefined || furtherLists.length > 0 ? null : list;
};

// The call that names every package of the change; none for one package.
const listJointCalls = (root: ProjectManifest, change: RestoredChange): RestoreCall[] =>
{
  const list = findJointList(root, change);

  return list === null || change.packages.length === 1
    ? []
    : [{ change: change, list: list, packages: change.packages }];
};

// In the order to try them. One change that goes back is enough, since the proof accepted the others beside it.
const listRestoreCalls = (root: ProjectManifest, changes: RestoredChange[]): RestoreCall[] =>
{
  const singles = changes.flatMap((change) => change.culprits.map((culprit) => ({ change: change, culprit: culprit })));
  const orderedSingles = [
    ...singles.filter(({ culprit }) => isListed(root, culprit.name)),
    ...singles.filter(({ culprit }) => !isListed(root, culprit.name)),
  ];

  return [
    ...orderedSingles.map(({ change, culprit }): RestoreCall =>
    {
      return { change: change, list: getCallList(root, culprit.name), packages: [culprit] };
    }),
    ...changes.flatMap((change) => listJointCalls(root, change)),
  ];
};

const buildTakingCall = (call: RestoreCall): TakingCall =>
{
  return {
    list: call.list,
    entries: call.packages.map(({ name, version }) => [name, buildExactRange(version)]),
  };
};

// The search of bell add for the call.
const searchCallGraph = async (
  inputs: BisectInputs,
  root: ProjectManifest,
): Promise<BellResult<ProjectGraphSearch>> =>
{
  return await searchInstallableGraph({
    root: root,
    compiler: inputs.compiler,
    locals: inputs.locals,
    loadDocument: inputs.loadDocument,
    now: inputs.now,
    locked: inputs.current,
    arrangeVersions: (versions) => versions,
  });
};

// A package the graph no longer holds stands at no other version either.
const isChangeRestored = (lockfile: LockfileFormat2, change: RestoredChange): boolean =>
{
  return change.packages.every(({ name, version }) =>
  {
    return (findLockedRegistryPackage(lockfile, name)?.version ?? version) === version;
  }) && change.broughtAlong.every(({ name, version }) =>
  {
    return findLockedRegistryPackage(lockfile, name)?.version !== version;
  });
};

const searchCall = async (inputs: BisectInputs, call: RestoreCall): Promise<BellResult<SearchedCall>> =>
{
  const root = setManifestDependencies(inputs.root, buildTakingCall(call));
  const search = await searchCallGraph(inputs, root);

  if (!search.success)
  {
    return search;
  }

  const restoring = search.value.kind === 'found' && isChangeRestored(search.value.graph.lockfile, call.change)
    ? { call: call, lockfile: search.value.graph.lockfile }
    : null;

  return { success: true, value: { root: root, search: search.value, restoring: restoring } };
};

// Adds the updates to the call one by one, less each that leaves it without a graph, such as one yanked since, up to the
// first call that brings the change back. null where the updates run out before.
const loadGrownCall = async (params: {
  inputs: BisectInputs;
  call: RestoreCall;
  updates: PackageAtVersion[];
}): Promise<BellResult<RestoringCall | null>> =>
{
  let { call } = params;

  for (const update of params.updates)
  {
    const widerCall: RestoreCall = { ...call, packages: [...call.packages, update] };
    const wider = await searchCall(params.inputs, widerCall);

    if (!wider.success)
    {
      return wider;
    }

    if (wider.value.restoring !== null)
    {
      return { success: true, value: wider.value.restoring };
    }

    if (wider.value.search.kind === 'found')
    {
      call = widerCall;
    }
  }

  return { success: true, value: null };
};

// Leaves out each update that the call does not need to bring the change back.
const loadNarrowedCall = async (inputs: BisectInputs, grown: RestoringCall): Promise<BellResult<RestoringCall>> =>
{
  const { change, packages } = grown.call;
  // The last update is needed, since the call before it did not bring the change back.
  const candidates = packages.slice(change.packages.length, -1).toReversed();
  let narrowed = grown;

  for (const update of candidates)
  {
    const narrower = await searchCall(inputs, {
      ...narrowed.call,
      packages: narrowed.call.packages.filter(({ name }) => name !== update.name),
    });

    if (!narrower.success)
    {
      return narrower;
    }

    narrowed = narrower.value.restoring ?? narrowed;
  }

  return { success: true, value: narrowed };
};

// The call that names the whole change and other updates, none of which it can do without. null where growing the call
// finds none, which does not prove that there is none.
const loadWidenedCall = async (
  inputs: BisectInputs,
  change: RestoredChange,
): Promise<BellResult<RestoringCall | null>> =>
{
  const list = findJointList(inputs.root, change);

  if (list === null)
  {
    return { success: true, value: null };
  }

  const updates = change.otherUpdates.filter(({ name }) => getCallList(inputs.root, name) === list);
  const grown = await loadGrownCall({
    inputs: inputs,
    call: { change: change, list: list, packages: change.packages },
    // Those the project does not list come last, since the call would add them to its list.
    updates: [
      ...updates.filter(({ name }) => isListed(inputs.root, name)),
      ...updates.filter(({ name }) => !isListed(inputs.root, name)),
    ],
  });

  if (!grown.success || grown.value === null)
  {
    return grown;
  }

  return await loadNarrowedCall(inputs, grown.value);
};

const buildRestoreCommand = (params: {
  inputs: BisectInputs;
  restoring: RestoringCall;
  registry: string | null;
}): RestoreCommand =>
{
  const { call, lockfile } = params.restoring;
  const names = call.packages.map(({ name }) => name);

  return {
    kind: 'command',
    command: formatTakingCall({ call: buildTakingCall(call), options: {}, registry: params.registry }),
    addsDependencies: names.filter((name) => !isListed(params.inputs.root, name)),
    movesAlong: listPackageChanges(params.inputs.current, lockfile.packages)
      .filter((change) => !names.includes(change.name)),
  };
};

const loadCallRefusal = async (params: {
  inputs: BisectInputs;
  // As the call writes it.
  root: ProjectManifest;
  call: RestoreCall;
  search: ProjectGraphSearch;
}): Promise<BellResult<RestoreRefusal>> =>
{
  const context = buildCandidateContext({
    root: params.root,
    compiler: params.inputs.compiler,
    now: params.inputs.now,
    locked: params.inputs.current,
  });

  for (const { name, version } of params.call.packages)
  {
    const document = await params.inputs.loadDocument(name);

    if (!document.success)
    {
      return document;
    }

    const refusal = findCombinedVersionRefusal({
      context: context,
      name: name,
      document: document.value,
      version: version,
    });

    if (refusal !== null)
    {
      return { success: true, value: refusal };
    }
  }

  // A graph that leaves a package of the change elsewhere is none for the way back.
  return { success: true, value: { kind: params.search.kind === 'gave-up' ? 'gave-up' : 'no-graph' } };
};

export const loadRestore = async (params: {
  inputs: BisectInputs;
  changes: RestoredChange[];
  // The value of --registry the command needs, null for none.
  registry: string | null;
}): Promise<BellResult<Restore>> =>
{
  let firstRefusal: RestoreRefusal | null = null;

  for (const call of listRestoreCalls(params.inputs.root, params.changes))
  {
    const searched = await searchCall(params.inputs, call);

    if (!searched.success)
    {
      return searched;
    }

    const { root, search, restoring } = searched.value;

    if (restoring !== null)
    {
      return {
        success: true,
        value: buildRestoreCommand({ inputs: params.inputs, restoring: restoring, registry: params.registry }),
      };
    }

    if (firstRefusal === null)
    {
      const refusal = await loadCallRefusal({ inputs: params.inputs, root: root, call: call, search: search });

      if (!refusal.success)
      {
        return refusal;
      }

      firstRefusal = refusal.value;
    }
  }

  if (firstRefusal === null)
  {
    throw new Error('A bisect found a change without a package.');
  }

  // The last resort, since these calls take back updates that no proof blames.
  for (const change of params.changes)
  {
    const widened = await loadWidenedCall(params.inputs, change);

    if (!widened.success)
    {
      return widened;
    }

    if (widened.value !== null)
    {
      return {
        success: true,
        value: buildRestoreCommand({ inputs: params.inputs, restoring: widened.value, registry: params.registry }),
      };
    }
  }

  return { success: true, value: { kind: 'none', refusal: firstRefusal } };
};
