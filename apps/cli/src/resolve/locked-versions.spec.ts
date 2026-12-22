import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, VersionYank } from '@rattlebell/contract/index-document';
import type { PackageName } from '@rattlebell/contract/names';

import {
  buildLockedRegistryPackage,
  buildSpecIndexDocument,
  buildSpecIntegrity,
  buildSpecLockfile,
  buildSpecManifest,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { buildSpecIndexDocumentFromVersions, buildSpecIndexVersion } from '../testing/index-versions.ts';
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

const registryFailed: BellError = {
  code: 'internal',
  message: 'The registry failed.',
  fix: 'Retry.',
};

const rootWithoutWaivers = buildSpecManifest({});

const emptyReport = { yanked: [], unchecked: [], unsafe: [] };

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
      success: true,
      value: { ...emptyReport, yanked: [{ name: 'json', version: '1.2.0', yank: yank }] },
    });
  });

  it('fails with the error of a document that did not load for a name the root does not waive', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([['json', { success: false, error: notFound }]]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({ success: false, error: notFound });
  });

  it('fails with the first failed document in the order of the lockfile', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    });
    const documents = buildDocuments([
      ['yaml', { success: false, error: registryFailed }],
      ['json', { success: false, error: notFound }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({ success: false, error: notFound });
  });

  it('fails with the error of a failed document before a refused version that stands ahead of it', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    });
    const documents = buildDocuments([
      ['json', {
        success: true,
        value: buildSpecIndexDocument('json', ['1.2.0'], { platformStates: { '1.2.0': 'refused' } }),
      }],
      ['yaml', { success: false, error: registryFailed }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({ success: false, error: registryFailed });
  });

  it('reports a waived name whose document failed as unchecked with its error, and with no platform state', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([['json', { success: false, error: notFound }]]);

    const report = buildLockedVersionReport({
      lockfile: lockfile,
      documents: documents,
      root: buildSpecManifest({}, { json: '^1.0.0' }),
    });

    expect(report).toEqual({
      success: true,
      value: { ...emptyReport, unchecked: [{ name: 'json', error: notFound }] },
    });
  });

  it('stays silent on a waived locked version its document does not list', () =>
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

    const report = buildLockedVersionReport({
      lockfile: lockfile,
      documents: documents,
      root: buildSpecManifest({}, { json: '^1.0.0' }),
    });

    expect(report).toEqual({ success: true, value: emptyReport });
  });

  it('fails on a locked version its document does not list for a name the root does not waive', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const documents = buildDocuments([['json', { success: true, value: buildSpecIndexDocument('json', ['1.3.0']) }]]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.2.0 (not listed by its registry). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
  });

  it('fails on an unpublished locked version the platform accepted for a name the root does not waive', () =>
  {
    const lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.2.0') });
    const unpublished = buildSpecIndexVersion({
      name: 'json',
      version: '1.2.0',
      integrity: buildSpecIntegrity('json', '1.2.0'),
      publishedAt: '2025-01-01T00:00:00.000Z',
      state: 'unpublished',
    });
    const document = buildSpecIndexDocumentFromVersions({ name: 'json', versions: [unpublished] });
    const documents = buildDocuments([['json', { success: true, value: document }]]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.2.0 (unpublished). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
  });

  it('skips a path package, which has no document', () =>
  {
    const lockfile = buildSpecLockfile({ local_lib: { source: 'path', path: '../lib', dependencies: [] } });

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: new Map(), root: rootWithoutWaivers });

    expect(report).toEqual({ success: true, value: emptyReport });
  });

  it('names every refused version with its state in one error, and an accepted one not', () =>
  {
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.2.0'),
      yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
      toml: buildLockedRegistryPackage('toml', '2.0.0'),
      zip: buildLockedRegistryPackage('zip', '1.0.0'),
      csv: buildLockedRegistryPackage('csv', '3.0.0'),
      xml: buildLockedRegistryPackage('xml', '4.0.0'),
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
      ['zip', {
        success: true,
        value: buildSpecIndexDocument('zip', ['1.0.0'], {
          platformStates: { '1.0.0': 'accepted' },
          isCheckedByPlatform: false,
        }),
      }],
      ['csv', {
        success: true,
        value: buildSpecIndexDocument('csv', ['3.0.0'], { platformStates: { '3.0.0': 'undecided' } }),
      }],
      ['xml', { success: true, value: buildSpecIndexDocument('xml', ['4.1.0']) }],
    ]);

    const report = buildLockedVersionReport({ lockfile: lockfile, documents: documents, root: rootWithoutWaivers });

    expect(report).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.2.0 (pending at the platform), yaml 0.3.0 (refused at the platform), zip 1.0.0 (not checked by its registry), csv 3.0.0 (undecided at the platform), xml 4.0.0 (not listed by its registry). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json, yaml, zip, csv, xml each to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
  });

  it('reports a locked version the root waives with its state, accepted and not-checked too, and never refuses it', () =>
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
      success: true,
      value: {
        ...emptyReport,
        unsafe: [
          { name: 'json', version: '1.2.0', state: 'undecided' },
          { name: 'yaml', version: '0.3.0', state: 'accepted' },
          { name: 'toml', version: '2.0.0', state: 'not-checked' },
        ],
      },
    });
  });
});
