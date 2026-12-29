import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { SpecProjectManifestFields } from '@rattlebell/contract/manifest.fixtures';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';
import type { SpecLockedToolchains, SpecPublishedVersion } from '../../testing/resolver-world.ts';
import type { BisectedVersion, BisectInputs, BisectPlan } from './changes.ts';

import { listLockedRegistryVersions } from '../../lib/locked-packages.ts';
import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import {
  buildSpecDocumentLoader,
  buildSpecDocuments,
  buildSpecLocals,
  buildSpecVersionsLockfile,
  listSpecPublishedVersions,
  specResolverNow,
} from '../../testing/resolver-world.ts';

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
    now: specResolverNow,
    published: listSpecPublishedVersions(documents),
    toolchains: {},
    earlier: fixture.earlier,
    current: fixture.current,
  });
};

// Of the version of each package, by name.
export const listSpecBisectedVersions = (versions: Record<string, string>): BisectedVersion[] =>
{
  return Object.entries(versions).map(([name, version]) =>
  {
    return { name: toSpecName(name), version: toSpecVersion(version) };
  });
};

// http and json only fit together, and yaml stands behind them.
export const specBisectPlan: BisectPlan = {
  changes: [
    {
      lastStep: 3,
      needs: [],
      packages: [
        {
          kind: 'moved',
          name: toSpecName('http'),
          leftVersion: toSpecVersion('1.0.0'),
          tookVersion: toSpecVersion('3.0.0'),
        },
        {
          kind: 'moved',
          name: toSpecName('json'),
          leftVersion: toSpecVersion('1.0.0'),
          tookVersion: toSpecVersion('2.0.0'),
        },
      ],
      steps: [
        new Map([[toSpecName('http'), toSpecVersion('1.0.0')], [toSpecName('json'), toSpecVersion('1.0.0')]]),
        new Map([[toSpecName('http'), toSpecVersion('1.0.0')], [toSpecName('json'), toSpecVersion('1.2.0')]]),
        new Map([[toSpecName('http'), toSpecVersion('1.0.0')], [toSpecName('json'), toSpecVersion('1.4.0')]]),
        new Map([[toSpecName('http'), toSpecVersion('3.0.0')], [toSpecName('json'), toSpecVersion('2.0.0')]]),
      ],
    },
    {
      lastStep: 1,
      needs: [],
      packages: [{
        kind: 'moved',
        name: toSpecName('yaml'),
        leftVersion: toSpecVersion('2.0.0'),
        tookVersion: toSpecVersion('1.0.0'),
      }],
      steps: [
        new Map([[toSpecName('yaml'), toSpecVersion('2.0.0')]]),
        new Map([[toSpecName('yaml'), toSpecVersion('1.0.0')]]),
      ],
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

export const getSpecLockedVersions = (lockfile: LockfileFormat2): Record<string, string> =>
{
  return Object.fromEntries(listLockedRegistryVersions(lockfile).map(({ name, version }) => [name, version]));
};
