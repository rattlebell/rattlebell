import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, VersionYank } from '@rattlebell/contract/index-document';
import type { PackageName } from '@rattlebell/contract/names';

import { scopeSchema } from '@rattlebell/contract/names';

import {
  buildLockedRegistryPackage,
  buildSpecIntegrity,
  buildSpecLockfile,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { buildSpecIndexVersion } from '../testing/index-versions.ts';
import { buildLockfileYankReport } from './locked-yanks.ts';

const yank: VersionYank = {
  message: 'Corrupts the cache on Windows; use 1.2.1.',
  yankedAt: '2026-12-01T00:00:00.000Z',
};

const notFound: BellError = {
  code: 'not-found',
  message: 'The registry holds no package json.',
  fix: 'Check the name.',
};

const buildSpecDocument = (name: string, versions: { version: string; yank: VersionYank | null; }[]): IndexDocument =>
{
  const indexVersions = versions.map((entry) =>
  {
    return buildSpecIndexVersion({
      name: name,
      version: entry.version,
      integrity: buildSpecIntegrity(name, entry.version),
      publishedAt: '2025-01-01T00:00:00.000Z',
      yank: entry.yank,
    });
  });

  return {
    name: toSpecName(name),
    owner: scopeSchema.parse('acme'),
    versions: indexVersions,
    isCheckedByPlatform: false,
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

describe('buildLockfileYankReport', () =>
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

    const report = buildLockfileYankReport({ lockfile: lockfile, documents: documents });

    expect(report).toEqual({ yanked: [{ name: 'json', version: '1.2.0', yank: yank }], unchecked: [] });
  });

  it('reports the name of a document that failed as unchecked with its error', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([['json', { success: false, error: notFound }]]);

    const report = buildLockfileYankReport({ lockfile: lockfile, documents: documents });

    expect(report).toEqual({ yanked: [], unchecked: [{ name: 'json', error: notFound }] });
  });

  it('counts a locked version its document does not list as not yanked', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([
      ['json', { success: true, value: buildSpecDocument('json', [{ version: '1.3.0', yank: yank }]) }],
    ]);

    const report = buildLockfileYankReport({ lockfile: lockfile, documents: documents });

    expect(report).toEqual({ yanked: [], unchecked: [] });
  });

  it('skips a path package, which has no document', () =>
  {
    const lockfile = buildSpecLockfile({ local_lib: { source: 'path', path: '../lib', dependencies: [] } });

    const report = buildLockfileYankReport({ lockfile: lockfile, documents: new Map() });

    expect(report).toEqual({ yanked: [], unchecked: [] });
  });
});
