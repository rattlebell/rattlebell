import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { findDependencyList, setManifestDependencies } from '@rattlebell/contract/manifest';
import { buildExactRange } from '@rattlebell/contract/versions';
import { VERSION_TRY_MAX_COUNT } from '@rattlebell/resolver/search';
import { buildCandidateContext, findCombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChange } from '../../lib/locked-packages.ts';
import type { TakingCall } from '../release-age-exclusion.ts';
import type { ProjectGraphSearch } from '../resolve.ts';
import type { FoundCulprit, FoundPackage } from './bisect-result.ts';
import type { BisectInputs } from './changes.ts';

import { listPackageChanges } from '../../lib/locked-packages.ts';
import { formatTakingCall } from '../release-age-exclusion.ts';
import { searchProjectGraph } from '../resolve.ts';

type RestoreCommand = {
  kind: 'command';
  command: string;
  // The packages the call makes direct dependencies of the project; empty where the project lists each already.
  addsDependencies: PackageName[];
  // What the call moves beside the packages it names.
  movesAlong: PackageChange[];
};

type RestoreRefusal = CombinedVersionRefusal | Exclude<ProjectGraphSearch, { kind: 'found'; }>;

type RestoreNone = {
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

type RestoredChange = Pick<FoundCulprit, 'packages'>;

// One call of bell add, with exact versions.
type RestoreCall = {
  change: RestoredChange;
  // Those of the change that the call names.
  packages: [FoundPackage, ...FoundPackage[]];
};

// --allow-failed-proof refuses a version that is proved, so a package listed there moves over to dependencies.
const getCallList = (root: ProjectManifest, name: PackageName): TakingCall['list'] =>
{
  return findDependencyList(root, name) === 'unsafeDependencies' ? 'unsafeDependencies' : 'dependencies';
};

const isListed = (root: ProjectManifest, name: PackageName): boolean =>
{
  return findDependencyList(root, name) !== null;
};

// In the order to try them. One change that goes back is enough, since the proof accepted the others beside it.
const listRestoreCalls = (root: ProjectManifest, changes: RestoredChange[]): RestoreCall[] =>
{
  const singleCalls = changes.flatMap((change) =>
  {
    return change.packages.map((found): RestoreCall => ({ change: change, packages: [found] }));
  });
  const jointCalls = changes.flatMap((change): RestoreCall[] =>
  {
    const lists = new Set(change.packages.map(({ name }) => getCallList(root, name)));

    return change.packages.length > 1 && lists.size === 1 ? [{ change: change, packages: change.packages }] : [];
  });

  return [
    ...singleCalls.filter(({ packages: [found] }) => isListed(root, found.name)),
    ...singleCalls.filter(({ packages: [found] }) => !isListed(root, found.name)),
    ...jointCalls,
  ];
};

const buildTakingCall = (root: ProjectManifest, call: RestoreCall): TakingCall =>
{
  return {
    list: getCallList(root, call.packages[0].name),
    entries: call.packages.map(({ name, lastGoodVersion }) => [name, buildExactRange(lastGoodVersion)]),
  };
};

// The search of bell add for the call, which releases no package from its lock.
const searchCallGraph = async (
  inputs: BisectInputs,
  root: ProjectManifest,
): Promise<BellResult<ProjectGraphSearch>> =>
{
  return await searchProjectGraph({
    root: root,
    compiler: inputs.compiler,
    locals: inputs.locals,
    loadDocument: inputs.loadDocument,
    now: inputs.now,
    locked: inputs.current,
    young: { kind: 'wait' },
    targets: new Set(),
    liftedNames: new Set(),
    arrangeVersions: (versions) => versions,
    budget: { versionTriesLeft: VERSION_TRY_MAX_COUNT },
  });
};

const isChangeRestored = (lockfile: LockfileFormat2, change: RestoredChange): boolean =>
{
  return change.packages.every(({ name, lastGoodVersion }) =>
  {
    return findLockedRegistryPackage(lockfile, name)?.version === lastGoodVersion;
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

  for (const { name, lastGoodVersion } of params.call.packages)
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
      version: lastGoodVersion,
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
  // Those that turn the answer.
  culprits: [RestoredChange, ...RestoredChange[]];
  // The value of --registry the command needs, null for none.
  registry: string | null;
}): Promise<BellResult<Restore>> =>
{
  let firstRefusal: RestoreRefusal | null = null;

  for (const call of listRestoreCalls(params.inputs.root, params.culprits))
  {
    const takingCall = buildTakingCall(params.inputs.root, call);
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
