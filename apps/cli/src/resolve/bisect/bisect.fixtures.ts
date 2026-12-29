import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { SpecProjectManifestFields } from '@rattlebell/contract/manifest.fixtures';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';
import type { SpecLockedToolchains, SpecPublishedVersion } from '../../testing/resolver-world.ts';
import type { BisectPlan, StepVersions } from './bisect-plan.ts';
import type { BisectInputs } from './changes.ts';
import type { FoundSearch, RecordedState } from './found-culprits.ts';

import { listLockedRegistryVersions } from '../../lib/locked-packages.ts';
import { getSpecValue } from '../../testing/bell-result.ts';
import { listSpecPackagesAtVersions, toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { buildSpecCrateAnswer, specAcceptedAnswer, specRefusedAnswer } from '../../testing/proof-system.ts';
import {
  buildSpecDocumentLoader,
  buildSpecDocuments,
  buildSpecLocals,
  buildSpecVersionsLockfile,
  getSpecLockedVersions,
  listSpecPublishedVersions,
  listSpecVersions,
} from '../../testing/resolver-world.ts';
import { listStateVersions, loadStateGraph, planBisect } from './changes.ts';
import { buildProvedRecord, recordToAnswer } from './found-culprits.ts';
import { findNextMove } from './search.ts';

export type SpecBisect = {
  project: SpecProjectManifestFields;
  // The versions of each package of the registry, by name.
  packages: Record<string, SpecAgedVersion[]>;
  // The versions of each lockfile, by name.
  earlier: Record<string, string>;
  current: Record<string, string>;
  // The dependencies of a path dependency of both lockfiles, by name.
  locals?: Record<string, Record<string, string>>;
};

// The inputs between two lockfiles, each given by the version of its packages of the registry.
export const buildSpecPublishedBisectInputs = (
  params: Omit<BisectInputs, 'earlier' | 'current'> & {
    published: SpecPublishedVersion[];
    toolchains: SpecLockedToolchains;
    earlier: Record<string, string>;
    current: Record<string, string>;
  },
): BisectInputs =>
{
  const buildLockfile = (versions: Record<string, string>): LockfileFormat2 =>
  {
    return buildSpecVersionsLockfile({
      versions: versions,
      published: params.published,
      locals: params.locals,
      toolchains: params.toolchains,
    });
  };

  return {
    root: params.root,
    compiler: params.compiler,
    locals: params.locals,
    loadDocument: params.loadDocument,
    now: params.now,
    earlier: buildLockfile(params.earlier),
    current: buildLockfile(params.current),
  };
};

// A package that packages leaves out does not load.
export const buildSpecBisectInputs = (fixture: SpecBisect): BisectInputs =>
{
  const documents = buildSpecDocuments(fixture.packages);

  return buildSpecPublishedBisectInputs({
    root: buildSpecProjectManifest('app', fixture.project),
    compiler: null,
    locals: buildSpecLocals(fixture.locals),
    loadDocument: buildSpecDocumentLoader(documents),
    now: SPEC_NOW,
    published: listSpecPublishedVersions(documents),
    toolchains: {},
    earlier: fixture.earlier,
    current: fixture.current,
  });
};

// As listSpecPackagesAtVersions.
export const buildSpecStep = (versions: Record<string, string>): StepVersions =>
{
  return new Map(listSpecPackagesAtVersions(versions).map(({ name, version }) => [name, version]));
};

// http and json only fit together, and yaml stands behind them.
export const specBisectPlan: BisectPlan = {
  changes: [
    {
      lastStep: 3,
      needs: [],
      steps: [
        buildSpecStep({ http: '1.0.0', json: '1.0.0' }),
        buildSpecStep({ http: '1.0.0', json: '1.2.0' }),
        buildSpecStep({ http: '1.0.0', json: '1.4.0' }),
        buildSpecStep({ http: '3.0.0', json: '2.0.0' }),
      ],
    },
    {
      lastStep: 1,
      needs: [],
      steps: [buildSpecStep({ yaml: '2.0.0' }), buildSpecStep({ yaml: '1.0.0' })],
    },
  ],
  replacedStarts: [],
  leftOut: [
    { name: toSpecName('json'), version: toSpecVersion('1.1.0'), reason: { kind: 'yanked' } },
    { name: toSpecName('json'), version: toSpecVersion('1.3.0'), reason: { kind: 'unpublished' } },
    { name: toSpecName('http'), version: toSpecVersion('2.0.0'), reason: { kind: 'passed-over' } },
    { name: toSpecName('yaml'), version: toSpecVersion('1.5.0'), reason: { kind: 'yanked' } },
  ],
};

// Each http takes the json of its own major version alone, and http moves by a version of its own before that.
export const specHttpBeforeJson: SpecBisect = {
  project: { dependencies: { http: '*', json: '*' } },
  packages: {
    http: [
      { version: '1.0.0', dependencies: { json: '^1.0.0' } },
      { version: '1.5.0', dependencies: { json: '^1.0.0' } },
      { version: '2.0.0', dependencies: { json: '^2.0.0' } },
    ],
    json: listSpecVersions('1.0.0', '1.1.0', '1.2.0', '2.0.0'),
  },
  earlier: { http: '1.0.0', json: '1.0.0' },
  current: { http: '2.0.0', json: '2.0.0' },
};

// json leaves the graph with api 2.0.0, and comes back with web 2.0.0 or zip 2.0.0.
export const specJsonComingBack: SpecBisect = {
  project: { dependencies: { api: '*', web: '*', zip: '*' } },
  packages: {
    api: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }, { version: '2.0.0' }],
    json: listSpecVersions('1.0.0', '2.0.0'),
    web: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: '^2.0.0' } }],
    zip: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: '^2.0.0' } }],
  },
  earlier: { api: '1.0.0', json: '1.0.0', web: '1.0.0', zip: '1.0.0' },
  current: { api: '2.0.0', json: '2.0.0', web: '2.0.0', zip: '2.0.0' },
};

// Without api 2.0.0 no graph holds json.
export const buildSpecApiBringingJson = (jsonRange: string): SpecBisect =>
{
  return {
    project: { dependencies: { api: '*' } },
    packages: {
      api: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { json: jsonRange } }],
      json: listSpecVersions('1.0.0', '2.0.0'),
    },
    earlier: { api: '1.0.0', json: '1.0.0' },
    current: { api: '2.0.0', json: '2.0.0' },
  };
};

// zlib is new in the project, and comes with web 2.0.0 or zip 2.0.0.
export const specZlibComingIn: SpecBisect = {
  project: { dependencies: { web: '*', zip: '*' } },
  packages: {
    web: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { zlib: '*' } }],
    zip: [{ version: '1.0.0' }, { version: '2.0.0', dependencies: { zlib: '*' } }],
    zlib: listSpecVersions('1.0.0'),
  },
  earlier: { web: '1.0.0', zip: '1.0.0' },
  current: { web: '2.0.0', zip: '2.0.0', zlib: '1.0.0' },
};

// The project listed zlib itself at the time of the earlier lockfile, and does so no more.
export const specZlibInBoth: SpecBisect = {
  ...specZlibComingIn,
  earlier: { ...specZlibComingIn.earlier, zlib: '1.0.0' },
};

// The whole search without a proof system: the project gets its answer from the versions of the whole graph of each state.
export const searchSpecBisect = async (
  fixture: SpecBisect,
  answerProject: (versions: Record<string, string>) => CheckAnswer,
): Promise<{ inputs: BisectInputs; search: FoundSearch; }> =>
{
  const inputs = buildSpecBisectInputs(fixture);
  const plan = getSpecValue(await planBisect(inputs));
  const recorded: RecordedState[] = [];

  for (;;)
  {
    const answered = recorded.map(({ state, record }) => ({ state: state, answer: recordToAnswer(record) }));
    const move = findNextMove(plan.changes, answered);

    if (move.kind === 'found')
    {
      return { inputs: inputs, search: { plan: plan, found: move.found, recorded: recorded } };
    }

    if (move.kind !== 'prove')
    {
      throw new Error(`Expected a culprit, and the search ended with ${move.kind}.`);
    }

    const search = getSpecValue(await loadStateGraph({ inputs: inputs, plan: plan, state: move.state }));

    if (search.kind !== 'found')
    {
      throw new Error(`Expected a graph for the state ${move.state.join(', ')}.`);
    }

    const versions = listStateVersions({ plan: plan, state: move.state, lockfile: search.lockfile });
    const answer = answerProject(getSpecLockedVersions(search.lockfile));

    recorded.push({
      state: move.state,
      record: buildProvedRecord(versions, [buildSpecCrateAnswer('app', answer)]),
      graphVersions: listLockedRegistryVersions(search.lockfile),
    });
  }
};

export const refuseSpecNewestJson = (versions: Record<string, string>): CheckAnswer =>
{
  return versions['json'] === '2.0.0' ? specRefusedAnswer : specAcceptedAnswer;
};

export const refuseSpecNewestZlib = (versions: Record<string, string>): CheckAnswer =>
{
  return versions['zlib'] === '1.0.0' ? specRefusedAnswer : specAcceptedAnswer;
};
