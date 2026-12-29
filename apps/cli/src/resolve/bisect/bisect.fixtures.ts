import type { BellError } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { SpecProjectManifestFields } from '@rattlebell/contract/manifest.fixtures';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';
import type { BisectInputs, BisectPlan } from './changes.ts';

import { listLockedRegistryVersions } from '../../lib/locked-packages.ts';
import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { buildSpecAgedPackageDocument, buildSpecIntegrity } from '../../testing/package-documents.ts';

const NOW = new Date('2026-06-01T00:00:00.000Z');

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

export const specDocumentError: BellError = {
  code: 'registry-unreachable',
  message: 'The registry did not answer.',
  fix: 'Run the command again.',
};

const buildLockfile = (versions: Record<string, string>, locals: SpecBisect['locals'] = {}): LockfileFormat2 =>
{
  const registryEntries = Object.entries(versions).map(([name, version]): [string, object] =>
  {
    return [name, {
      source: 'registry',
      version: version,
      integrity: buildSpecIntegrity(name, version),
      dependencies: [],
    }];
  });
  const pathEntries = Object.entries(locals).map(([name, dependencies]): [string, object] =>
  {
    return [name, { source: 'path', path: `../${name}`, dependencies: Object.keys(dependencies) }];
  });

  return lockfileFormat2Schema.parse({
    formatVersion: 2,
    packages: Object.fromEntries([...registryEntries, ...pathEntries]),
  });
};

// A package that packages leaves out does not load.
export const buildSpecBisectInputs = (fixture: SpecBisect): BisectInputs =>
{
  const documents = Object.entries(fixture.packages).map(([name, versions]): PackageDocument =>
  {
    return buildSpecAgedPackageDocument({ name: name, now: NOW, versions: versions });
  });

  return {
    root: buildSpecProjectManifest('app', fixture.project),
    compiler: null,
    locals: Object.fromEntries(
      Object.entries(fixture.locals ?? {}).map(([name, dependencies]) =>
      {
        return [
          packageNameSchema.parse(name),
          { manifest: buildSpecProjectManifest(name, { dependencies: dependencies }), path: `../${name}` },
        ];
      }),
    ),
    loadDocument: (name) =>
    {
      const document = documents.find((candidate) => candidate.name === name);

      return Promise.resolve(
        document === undefined ? { success: false, error: specDocumentError } : { success: true, value: document },
      );
    },
    now: NOW,
    earlier: buildLockfile(fixture.earlier, fixture.locals),
    current: buildLockfile(fixture.current, fixture.locals),
  };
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
