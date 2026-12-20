import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, VersionYank } from '@rattlebell/contract/index-document';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckState } from '@rattlebell/contract/platform-checks';

import { scopeSchema } from '@rattlebell/contract/names';

import {
  buildLockedRegistryPackage,
  buildSpecIntegrity,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPlatformChecks,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { buildSpecIndexVersion } from '../testing/index-versions.ts';
import { buildLockedVersionReport } from './locked-versions.ts';

const yank: VersionYank = {
  message: 'Corrupts the cache on Windows; use 1.2.1.',
  yankedAt: '2026-12-01T00:00:00.000Z',
};

const notFound: BellError = {
  code: 'not-found',
  message: 'The registry holds no package json.',
  fix: 'Check the name.',
};

type VersionFixture = {
  version: string;
  yank: VersionYank | null;
  platform?: PlatformCheckState;
};

const buildSpecDocument = (name: string, versions: VersionFixture[], isCheckedByPlatform = false): IndexDocument =>
{
  const indexVersions = versions.map((entry) =>
  {
    return buildSpecIndexVersion({
      name: name,
      version: entry.version,
      integrity: buildSpecIntegrity(name, entry.version),
      publishedAt: '2025-01-01T00:00:00.000Z',
      yank: entry.yank,
      platformChecks: entry.platform === undefined ? [] : buildSpecPlatformChecks(entry.platform),
    });
  });

  return {
    name: toSpecName(name),
    owner: scopeSchema.parse('acme'),
    versions: indexVersions,
    isCheckedByPlatform: isCheckedByPlatform,
  };
};

const buildDocuments = (
  entries: [string, BellResult<IndexDocument>][],
): Map<PackageName, BellResult<IndexDocument>> =>
{
  return new Map(entries.map(([name, document]): [PackageName, BellResult<IndexDocument>] =>
  {
    return [toSpecName(name), document];
  }));
};

describe('buildLockedVersionReport', () =>
{
  it('reports a locked version whose document holds a yank, and no locked version that is not yanked', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    });
    const documents = buildDocuments([
      ['json', { success: true, value: buildSpecDocument('json', [{ version: '1.2.0', yank: yank }]) }],
      ['yaml', {
        success: true,
        value: buildSpecDocument('yaml', [{ version: '0.2.0', yank: yank }, { version: '0.3.0', yank: null }]),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, unsafeDependencies: {} });

    expect(report).toEqual({
      yanked: [{ name: 'json', version: '1.2.0', yank: yank }],
      unchecked: [],
      unsafe: [],
      notCheckedByPlatform: ['json', 'yaml'],
      unaccepted: [],
    });
  });

  it('reports the name of a document that failed as unchecked with its error, and as neither checked nor unchecked by the platform', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([['json', { success: false, error: notFound }]]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, unsafeDependencies: {} });

    expect(report).toEqual({
      yanked: [],
      unchecked: [{ name: 'json', error: notFound }],
      unsafe: [],
      notCheckedByPlatform: [],
      unaccepted: [],
    });
  });

  it('counts a locked version its document does not list as not yanked and without a platform state', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecDocument('json', [{ version: '1.3.0', yank: yank, platform: 'refused' }], true),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, unsafeDependencies: {} });

    expect(report).toEqual({ yanked: [], unchecked: [], unsafe: [], notCheckedByPlatform: [], unaccepted: [] });
  });

  it('skips a path package, which has no document', () =>
  {
    const lockfile = buildSpecLockfile({ local_lib: { source: 'path', path: '../lib', dependencies: [] } });

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: new Map(), unsafeDependencies: {} });

    expect(report).toEqual({ yanked: [], unchecked: [], unsafe: [], notCheckedByPlatform: [], unaccepted: [] });
  });

  it('reports a locked version of a name the root does not waive as unaccepted with its state, and an accepted one not', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
      toml: buildLockedRegistryPackage('toml', '2.0.0'),
    });
    const documents = buildDocuments([
      ['json', { success: true, value: buildSpecDocument('json', [{ version: '1.2.0', yank: null }], true) }],
      ['yaml', {
        success: true,
        value: buildSpecDocument('yaml', [{ version: '0.3.0', yank: null, platform: 'refused' }], true),
      }],
      ['toml', {
        success: true,
        value: buildSpecDocument('toml', [{ version: '2.0.0', yank: null, platform: 'accepted' }], true),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, unsafeDependencies: {} });

    expect(report.unaccepted).toEqual([
      { name: 'json', version: '1.2.0', state: 'pending' },
      { name: 'yaml', version: '0.3.0', state: 'refused' },
    ]);
    expect(report.unsafe).toEqual([]);
  });

  it('reports a locked version the root waives with its state, accepted too, and never as unaccepted', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
      toml: buildLockedRegistryPackage('toml', '2.0.0'),
    });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecDocument('json', [{ version: '1.2.0', yank: null, platform: 'undecided' }], true),
      }],
      ['yaml', {
        success: true,
        value: buildSpecDocument('yaml', [{ version: '0.3.0', yank: null, platform: 'accepted' }], true),
      }],
      ['toml', { success: true, value: buildSpecDocument('toml', [{ version: '2.0.0', yank: null }]) }],
    ]);

    const report = buildLockedVersionReport({
      lockfile: lockfile,
      documents: documents,
      unsafeDependencies: buildSpecManifest({}, { json: '^1.0.0', yaml: '^0.3.0', toml: '^2.0.0' }).unsafeDependencies,
    });

    expect(report).toEqual({
      yanked: [],
      unchecked: [],
      unsafe: [
        { name: 'json', version: '1.2.0', state: 'undecided' },
        { name: 'yaml', version: '0.3.0', state: 'accepted' },
      ],
      notCheckedByPlatform: ['toml'],
      unaccepted: [],
    });
  });
});
