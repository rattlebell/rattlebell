import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, VersionYank } from '@rattlebell/contract/index-document';
import type { PackageName } from '@rattlebell/contract/names';

import {
  buildLockedRegistryPackage,
  buildSpecIndexDocument,
  buildSpecLockfile,
  buildSpecManifest,
  toSpecName,
} from '../testing/dependency-commands.ts';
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

const rootWithoutWaivers = buildSpecManifest({});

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
      ['json', { success: true, value: buildSpecIndexDocument('json', ['1.2.0'], { yanks: { '1.2.0': yank } }) }],
      ['yaml', {
        success: true,
        value: buildSpecIndexDocument('yaml', ['0.2.0', '0.3.0'], { yanks: { '0.2.0': yank } }),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({
      yanked: [{ name: 'json', version: '1.2.0', yank: yank }],
      unchecked: [],
      unsafe: [],
      unaccepted: [],
    });
  });

  it('reports the name of a document that failed as unchecked with its error, and with no platform state', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([['json', { success: false, error: notFound }]]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({
      yanked: [],
      unchecked: [{ name: 'json', error: notFound }],
      unsafe: [],
      unaccepted: [],
    });
  });

  it('counts a locked version its document does not list as not yanked and without a platform state', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecIndexDocument('json', ['1.3.0'], {
          yanks: { '1.3.0': yank },
          platformStates: { '1.3.0': 'refused' },
        }),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({ yanked: [], unchecked: [], unsafe: [], unaccepted: [] });
  });

  it('skips a path package, which has no document', () =>
  {
    const lockfile = buildSpecLockfile({ local_lib: { source: 'path', path: '../lib', dependencies: [] } });

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: new Map(), root: rootWithoutWaivers });

    expect(report).toEqual({ yanked: [], unchecked: [], unsafe: [], unaccepted: [] });
  });

  it('reports a locked version of a name the root does not waive as unaccepted with its state, and an accepted one not', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
      toml: buildLockedRegistryPackage('toml', '2.0.0'),
    });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecIndexDocument('json', ['1.2.0'], { platformStates: { '1.2.0': 'pending' } }),
      }],
      ['yaml', {
        success: true,
        value: buildSpecIndexDocument('yaml', ['0.3.0'], { platformStates: { '0.3.0': 'refused' } }),
      }],
      ['toml', {
        success: true,
        value: buildSpecIndexDocument('toml', ['2.0.0'], { platformStates: { '2.0.0': 'accepted' } }),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report.unaccepted).toEqual([
      { name: 'json', version: '1.2.0', state: 'pending' },
      { name: 'yaml', version: '0.3.0', state: 'refused' },
    ]);
    expect(report.unsafe).toEqual([]);
  });

  it('reports a locked version of a package its registry does not check as unaccepted when the root does not waive it', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecIndexDocument('json', ['1.2.0'], {
          platformStates: { '1.2.0': 'accepted' },
          isCheckedByPlatform: false,
        }),
      }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({
      yanked: [],
      unchecked: [],
      unsafe: [],
      unaccepted: [{ name: 'json', version: '1.2.0', state: 'not-checked' }],
    });
  });

  it('reports a locked version the root waives with its state, accepted and not-checked too, and never as unaccepted', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
      toml: buildLockedRegistryPackage('toml', '2.0.0'),
    });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecIndexDocument('json', ['1.2.0'], { platformStates: { '1.2.0': 'undecided' } }),
      }],
      ['yaml', {
        success: true,
        value: buildSpecIndexDocument('yaml', ['0.3.0'], { platformStates: { '0.3.0': 'accepted' } }),
      }],
      ['toml', { success: true, value: buildSpecIndexDocument('toml', ['2.0.0'], { isCheckedByPlatform: false }) }],
    ]);

    const report = buildLockedVersionReport({
      lockfile: lockfile,
      documents: documents,
      root: buildSpecManifest({}, { json: '^1.0.0', yaml: '^0.3.0', toml: '^2.0.0' }),
    });

    expect(report).toEqual({
      yanked: [],
      unchecked: [],
      unsafe: [
        { name: 'json', version: '1.2.0', state: 'undecided' },
        { name: 'yaml', version: '0.3.0', state: 'accepted' },
        { name: 'toml', version: '2.0.0', state: 'not-checked' },
      ],
      unaccepted: [],
    });
  });
});
