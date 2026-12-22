import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, VersionYank } from '@rattlebell/contract/index-document';

import type { AnsweredLockedVersion, LockedVersionReport } from './locked-versions.ts';

import {
  buildSpecIndexDocument,
  buildSpecIntegrity,
  buildSpecManifest,
  emptyLockedPlatformReport,
  emptyLockfileYankReport,
  toSpecName,
  toSpecVersion,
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

const emptyReport: LockedVersionReport = { ...emptyLockfileYankReport, ...emptyLockedPlatformReport };

const buildAnsweredVersion = (
  name: string,
  version: string,
  answer: BellError | IndexDocument,
): AnsweredLockedVersion =>
{
  return {
    name: toSpecName(name),
    version: toSpecVersion(version),
    integrity: buildSpecIntegrity(name, version),
    document: 'code' in answer ? { success: false, error: answer } : { success: true, value: answer },
  };
};

describe('buildLockedVersionReport', () =>
{
  it.each<{
    title: string;
    locked: AnsweredLockedVersion[];
    unsafeDependencies: Record<string, string>;
    expected: BellResult<LockedVersionReport>;
  }>([
    {
      title: 'reports a locked version whose document holds a yank, and no locked version that is not yanked',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecIndexDocument('json', ['1.2.0'], { yanks: { '1.2.0': yank } }),
        ),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecIndexDocument('yaml', ['0.2.0', '0.3.0'], { yanks: { '0.2.0': yank } }),
        ),
      ],
      unsafeDependencies: {},
      expected: {
        success: true,
        value: {
          ...emptyReport,
          yanked: [{ name: toSpecName('json'), version: toSpecVersion('1.2.0'), yank: yank }],
        },
      },
    },
    {
      title: 'fails with the first failed document in the order of the lockfile',
      locked: [
        buildAnsweredVersion('json', '1.2.0', notFound),
        buildAnsweredVersion('yaml', '0.3.0', registryFailed),
      ],
      unsafeDependencies: {},
      expected: { success: false, error: notFound },
    },
    {
      title: 'fails with the error of a failed document before a refused version that stands ahead of it',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecIndexDocument('json', ['1.2.0'], { platformStates: { '1.2.0': 'refused' } }),
        ),
        buildAnsweredVersion('yaml', '0.3.0', registryFailed),
      ],
      unsafeDependencies: {},
      expected: { success: false, error: registryFailed },
    },
    {
      title: 'reports a waived name whose document failed as unchecked with its error, and with no platform state',
      locked: [buildAnsweredVersion('json', '1.2.0', notFound)],
      unsafeDependencies: { json: '^1.0.0' },
      expected: {
        success: true,
        value: { ...emptyReport, unchecked: [{ name: toSpecName('json'), error: notFound }] },
      },
    },
    {
      title: 'stays silent on a waived locked version its document does not list',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecIndexDocument('json', ['1.3.0'], {
            yanks: { '1.3.0': yank },
            platformStates: { '1.3.0': 'refused' },
          }),
        ),
      ],
      unsafeDependencies: { json: '^1.0.0' },
      expected: { success: true, value: emptyReport },
    },
    {
      title: 'fails on a locked version its document does not list for a name the root does not waive',
      locked: [buildAnsweredVersion('json', '1.2.0', buildSpecIndexDocument('json', ['1.3.0']))],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: {
          code: 'version-not-accepted',
          message:
            'rattlebell.lock locks versions that are held back: json 1.2.0 (not listed by its registry). A frozen install resolves nothing, so it cannot move them.',
          fix:
            'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
        },
      },
    },
    {
      title: 'fails on an unpublished locked version the platform accepted for a name the root does not waive',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecIndexDocumentFromVersions({
            name: 'json',
            versions: [
              buildSpecIndexVersion({
                name: 'json',
                version: '1.2.0',
                integrity: buildSpecIntegrity('json', '1.2.0'),
                publishedAt: '2025-01-01T00:00:00.000Z',
                state: 'unpublished',
              }),
            ],
          }),
        ),
      ],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: {
          code: 'version-not-accepted',
          message:
            'rattlebell.lock locks versions that are held back: json 1.2.0 (unpublished). A frozen install resolves nothing, so it cannot move them.',
          fix:
            'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
        },
      },
    },
    {
      title: 'names every refused version with its state in one error, and an accepted one not',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecIndexDocument('json', ['1.2.0'], { platformStates: { '1.2.0': 'pending' } }),
        ),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecIndexDocument('yaml', ['0.3.0'], { platformStates: { '0.3.0': 'refused' } }),
        ),
        buildAnsweredVersion(
          'toml',
          '2.0.0',
          buildSpecIndexDocument('toml', ['2.0.0'], { platformStates: { '2.0.0': 'accepted' } }),
        ),
        buildAnsweredVersion(
          'zip',
          '1.0.0',
          buildSpecIndexDocument('zip', ['1.0.0'], {
            platformStates: { '1.0.0': 'accepted' },
            isCheckedByPlatform: false,
          }),
        ),
        buildAnsweredVersion(
          'csv',
          '3.0.0',
          buildSpecIndexDocument('csv', ['3.0.0'], { platformStates: { '3.0.0': 'undecided' } }),
        ),
        buildAnsweredVersion('acme__xml', '4.0.0', buildSpecIndexDocument('acme__xml', ['4.1.0'])),
      ],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: {
          code: 'version-not-accepted',
          message:
            'rattlebell.lock locks versions that are held back: json 1.2.0 (pending at the platform), yaml 0.3.0 (refused at the platform), zip 1.0.0 (not checked by its registry), csv 3.0.0 (undecided at the platform), @acme/xml 4.0.0 (not listed by its registry). A frozen install resolves nothing, so it cannot move them.',
          fix:
            'Run `bell install --no-frozen-lockfile`, which moves json, yaml, zip, csv, @acme/xml each to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
        },
      },
    },
    {
      title:
        'reports a locked version the root waives with its state, accepted and not-checked too, and never refuses it',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecIndexDocument('json', ['1.2.0'], { platformStates: { '1.2.0': 'undecided' } }),
        ),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecIndexDocument('yaml', ['0.3.0'], { platformStates: { '0.3.0': 'accepted' } }),
        ),
        buildAnsweredVersion(
          'toml',
          '2.0.0',
          buildSpecIndexDocument('toml', ['2.0.0'], { isCheckedByPlatform: false }),
        ),
      ],
      unsafeDependencies: { json: '^1.0.0', yaml: '^0.3.0', toml: '^2.0.0' },
      expected: {
        success: true,
        value: {
          ...emptyReport,
          unsafe: [
            { name: toSpecName('json'), version: toSpecVersion('1.2.0'), state: 'undecided' },
            { name: toSpecName('yaml'), version: toSpecVersion('0.3.0'), state: 'accepted' },
            { name: toSpecName('toml'), version: toSpecVersion('2.0.0'), state: 'not-checked' },
          ],
        },
      },
    },
  ])('$title', (example) =>
  {
    const report = buildLockedVersionReport({
      locked: example.locked,
      root: buildSpecManifest({}, example.unsafeDependencies),
    });

    expect(report).toEqual(example.expected);
  });
});
