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
import { searchWaitingGraph } from '../resolve.ts';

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
  // Why the first call that was tried does not stand; no other one does.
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
  // Those of the change that the call names.
  packages: PackageAtVersion[];
};

const getCallList = (root: ProjectManifest, name: PackageName): TakingCall['list'] =>
{
  return findTakingList(root, name) ?? 'dependencies';
};

const isListed = (root: ProjectManifest, name: PackageName): boolean =>
{
  return findTakingList(root, name) !== null;
};

// The call that names every package of the change; none for one package, or for those of two lists, since a call writes
// to one list alone.
const listJointCalls = (root: ProjectManifest, change: RestoredChange): RestoreCall[] =>
{
  const [list, ...furtherLists] = new Set(change.packages.map(({ name }) => getCallList(root, name)));

  return list === undefined || furtherLists.length > 0 || change.packages.length === 1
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
  return await searchWaitingGraph({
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
    const takingCall = buildTakingCall(call);
    const root = setManifestDependencies(params.inputs.root, takingCall);
    const search = await searchCallGraph(params.inputs, root);

    if (!search.success)
    {
      return search;
    }

    if (search.value.kind === 'found' && isChangeRestored(search.value.graph.lockfile, call.change))
    {
      const names = call.packages.map(({ name }) => name);
      const changes = listPackageChanges(params.inputs.current, search.value.graph.lockfile.packages);

      return {
        success: true,
        value: {
          kind: 'command',
          command: formatTakingCall({ call: takingCall, options: {}, registry: params.registry }),
          addsDependencies: names.filter((name) => !isListed(params.inputs.root, name)),
          movesAlong: changes.filter((change) => !names.includes(change.name)),
        },
      };
    }

    if (firstRefusal === null)
    {
      const refusal = await loadCallRefusal({ inputs: params.inputs, root: root, call: call, search: search.value });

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

  return { success: true, value: { kind: 'none', refusal: firstRefusal } };
};
