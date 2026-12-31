import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageDocument, VersionYank } from '@rattlebell/contract/package-document';

import type { SpecPackageDocumentDetails, SpecWaivingLists } from '../testing/dependency-commands.ts';
import type { AnsweredLockedVersion, LockedVersionFindings, LockedVersionReport } from './locked-versions.ts';

import {
  buildSpecAcceptedCheck,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
  specDeprecation,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';
import { specAcceptedElsewhereRefusal } from '@rattlebell/resolver/version-refusals.fixtures';

import {
  buildLockedRegistryPackage,
  buildSpecHttpDocument,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPackageDocument,
  buildSpecPinnedLockfile,
  emptyLockedVersionReport,
  specJsonDocument,
  toSpecName,
  toSpecVersion,
} from '../testing/dependency-commands.ts';
import { buildSpecAgedPackageDocument, buildSpecIntegrity } from '../testing/package-documents.ts';
import {
  buildAdvisoryReport,
  buildLockedVersionReport,
  listDeprecatedVersions,
  listLockedVersionFindings,
  listProvedLockedVersions,
  listUnansweredPackages,
  listUnprovedLockedVersions,
} from './locked-versions.ts';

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

const buildAnsweredVersion = (
  name: string,
  version: string,
  answer: BellError | PackageDocument,
): AnsweredLockedVersion =>
{
  return {
    name: toSpecName(name),
    version: toSpecVersion(version),
    integrity: buildSpecIntegrity(name, version),
    document: 'code' in answer ? { success: false, error: answer } : { success: true, value: answer },
  };
};

// The report of the lockfile that holds these versions, in a project that pins specCompiler or no compiler.
const reportLockedVersions = (params: {
  locked: AnsweredLockedVersion[];
  root: ProjectManifest;
  isPinned: boolean;
}): BellResult<LockedVersionReport> =>
{
  const packages = Object.fromEntries(
    params.locked.map(({ name, version }) => [name, buildLockedRegistryPackage(name, version)]),
  );

  return buildLockedVersionReport({
    locked: params.locked,
    root: params.root,
    lockfile: params.isPinned ? buildSpecPinnedLockfile(packages) : buildSpecLockfile(packages),
    now: SPEC_NOW,
    registry: null,
  });
};

const buildRefusedHttpError = (reasonText: string): BellError =>
{
  return {
    code: 'version-not-accepted',
    message:
      `rattlebell.lock locks versions that are held back: http 1.0.0 (${reasonText}). A frozen install resolves nothing, so it cannot move them.`,
    fix:
      'Run `bell install --no-frozen-lockfile`, which moves http to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
  };
};

describe('listUnprovedLockedVersions', () =>
{
  it('lists each version the asked compiler did not prove, and each package whose document did not load', () =>
  {
    const listed = listUnprovedLockedVersions({
      locked: [
        buildAnsweredVersion('json', '1.2.0', buildSpecPackageDocument('json', ['1.2.0'])),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecPackageDocument('yaml', ['0.3.0'], { platforms: { '0.3.0': specAcceptedElsewhere } }),
        ),
        buildAnsweredVersion(
          'toml',
          '2.0.0',
          buildSpecPackageDocument('toml', ['2.0.0'], { platforms: { '2.0.0': 'refused' } }),
        ),
        buildAnsweredVersion('csv', '3.0.0', notFound),
      ],
      compiler: specCompiler,
    });

    expect(listed).toEqual({
      unproved: [
        {
          name: toSpecName('yaml'),
          version: toSpecVersion('0.3.0'),
          reason: specAcceptedElsewhereRefusal,
        },
        {
          name: toSpecName('toml'),
          version: toSpecVersion('2.0.0'),
          reason: { kind: 'not-accepted', state: 'refused' },
        },
      ],
      unchecked: [{ name: toSpecName('csv'), error: notFound }],
    });
  });
});

describe('listProvedLockedVersions', () =>
{
  const json = buildAnsweredVersion('json', '1.0.0', specJsonDocument);
  const http = buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.0.0' }]));

  it('names each version accepted for the compiler with the versions locked below it, an unpublished one too', () =>
  {
    const unpublished = buildSpecPackageDocument('text', ['2.0.0'], { states: { '2.0.0': 'unpublished' } });
    const elsewhere = buildSpecPackageDocument('yaml', ['0.3.0'], { platforms: { '0.3.0': specAcceptedElsewhere } });
    const listed = listProvedLockedVersions({
      locked: [
        http,
        json,
        buildAnsweredVersion('text', '2.0.0', unpublished),
        buildAnsweredVersion('yaml', '0.3.0', elsewhere),
        buildAnsweredVersion('csv', '3.0.0', notFound),
        buildAnsweredVersion('toml', '9.0.0', buildSpecPackageDocument('toml', ['2.0.0'])),
      ],
      compiler: specCompiler,
    });

    expect(listed).toEqual({ proved: ['http', 'json', 'text'], unchecked: [{ name: 'csv', error: notFound }] });
  });

  it.each([
    { title: 'another version below it', below: [buildAnsweredVersion('json', '1.1.0', specJsonDocument)] },
    { title: 'a package of a path below it', below: [] },
  ])('names no version locked with $title than the platform checked', ({ below }) =>
  {
    expect(listProvedLockedVersions({ locked: [http, ...below], compiler: specCompiler }).proved).not.toContain('http');
  });

  it('names no version whose locked archive is another one than the platform checked', () =>
  {
    const mirrored = { ...json, integrity: buildSpecIntegrity('json', 'of another registry') };

    expect(listProvedLockedVersions({ locked: [mirrored], compiler: specCompiler }).proved).toEqual([]);
  });

  it('names no version above a package whose locked archive is another one than the platform checked', () =>
  {
    const mirroredJson = { ...json, integrity: buildSpecIntegrity('json', 'of another registry') };

    expect(listProvedLockedVersions({ locked: [http, mirroredJson], compiler: specCompiler }).proved).toEqual([]);
  });

  it('names no version above a package two levels below it whose locked archive is another one', () =>
  {
    const mid = buildAnsweredVersion(
      'mid',
      '1.0.0',
      buildSpecPackageDocument('mid', ['1.0.0'], {
        dependencies: { '1.0.0': { json: '^1.0.0' } },
        platforms: { '1.0.0': [buildSpecAcceptedCheck([{ json: '1.0.0' }])] },
      }),
    );
    const top = buildAnsweredVersion(
      'top',
      '1.0.0',
      buildSpecPackageDocument('top', ['1.0.0'], {
        dependencies: { '1.0.0': { mid: '^1.0.0' } },
        platforms: { '1.0.0': [buildSpecAcceptedCheck([{ mid: '1.0.0', json: '1.0.0' }])] },
      }),
    );
    const mirroredJson = { ...json, integrity: buildSpecIntegrity('json', 'of another registry') };

    expect(listProvedLockedVersions({ locked: [top, mid, json], compiler: specCompiler }).proved)
      .toEqual(['top', 'mid', 'json']);
    expect(listProvedLockedVersions({ locked: [top, mid, mirroredJson], compiler: specCompiler }).proved)
      .toEqual([]);
  });

  it('names no version above a package its document does not list at the locked version', () =>
  {
    const unlistedJson = buildAnsweredVersion('json', '1.0.0', buildSpecPackageDocument('json', ['1.1.0']));

    expect(listProvedLockedVersions({ locked: [http, unlistedJson], compiler: specCompiler }).proved).toEqual([]);
  });

  it('names none without a compiler', () =>
  {
    expect(listProvedLockedVersions({ locked: [http, json], compiler: null }).proved).toEqual([]);
  });
});

describe('listLockedVersionFindings', () =>
{
  const json = { name: toSpecName('json'), version: toSpecVersion('1.2.0') };
  const refused = { kind: 'not-accepted', state: 'refused' } as const;
  const advisory = buildSpecVersionAdvisory();
  const acceptedWaiver = { state: 'accepted', platformRefusal: null, combinationRefusal: null } as const;

  // json 1.2.0 with what its document says of it.
  const buildLockedJson = (details: SpecPackageDocumentDetails): AnsweredLockedVersion =>
  {
    return buildAnsweredVersion('json', '1.2.0', buildSpecPackageDocument('json', ['1.2.0'], details));
  };

  const unlistedJson = buildAnsweredVersion('json', '1.2.0', buildSpecPackageDocument('json', ['1.3.0']));

  it.each<{
    title: string;
    locked: AnsweredLockedVersion[];
    waivingLists: SpecWaivingLists;
    expected: LockedVersionFindings;
  }>([
    {
      title: 'finds nothing of a version the platform accepted',
      locked: [buildLockedJson({})],
      waivingLists: {},
      expected: { findings: [], unchecked: [] },
    },
    {
      title: 'finds a yanked version with its yank',
      locked: [buildLockedJson({ yanks: { '1.2.0': yank } })],
      waivingLists: {},
      expected: {
        findings: [{ kind: 'yanked', ...json, yank: yank, fixCommands: ['bell update json'] }],
        unchecked: [],
      },
    },
    {
      title: 'finds an unpublished version',
      locked: [buildLockedJson({ states: { '1.2.0': 'unpublished' } })],
      waivingLists: {},
      expected: { findings: [{ kind: 'unpublished', ...json, fixCommands: ['bell update json'] }], unchecked: [] },
    },
    {
      title: 'finds a version its document does not list',
      locked: [unlistedJson],
      waivingLists: {},
      expected: { findings: [{ kind: 'not-listed', ...json, fixCommands: ['bell update json'] }], unchecked: [] },
    },
    {
      title: 'finds a version its document does not list as that alone, also for a waived name',
      locked: [unlistedJson],
      waivingLists: { unsafeDependencies: { json: '^1.0.0' } },
      expected: { findings: [{ kind: 'not-listed', ...json, fixCommands: ['bell update json'] }], unchecked: [] },
    },
    {
      title: 'finds a refused version with the reason',
      locked: [buildLockedJson({ platforms: { '1.2.0': 'refused' } })],
      waivingLists: {},
      expected: {
        findings: [{ kind: 'not-accepted', ...json, reason: refused, fixCommands: ['bell update json'] }],
        unchecked: [],
      },
    },
    {
      title: 'finds a version the platform accepted only with another graph',
      locked: [
        buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.0.0' }])),
        buildAnsweredVersion('json', '1.1.0', specJsonDocument),
      ],
      waivingLists: {},
      expected: {
        findings: [{
          kind: 'not-accepted',
          name: toSpecName('http'),
          version: toSpecVersion('1.0.0'),
          reason: {
            kind: 'combination-missing',
            holder: { name: toSpecName('http'), version: toSpecVersion('1.0.0') },
            acceptedWith: [{ [toSpecName('json')]: toSpecVersion('1.0.0') }],
          },
          fixCommands: ['bell update http'],
        }],
        unchecked: [],
      },
    },
    {
      title:
        'finds a version its entry of unsafeDependencies lifts as waived, and goes back under the range of the entry',
      locked: [buildLockedJson({ platforms: { '1.2.0': 'undecided' } })],
      waivingLists: { unsafeDependencies: { json: '>=1.0.0' } },
      expected: {
        findings: [{
          kind: 'waived',
          ...json,
          list: 'unsafeDependencies',
          state: 'undecided',
          platformRefusal: { kind: 'not-accepted', state: 'undecided' },
          combinationRefusal: null,
          fixCommands: [`bell add 'json@>=1.0.0'`],
        }],
        unchecked: [],
      },
    },
    {
      title: 'finds a refused version of unsafeDependencies as not accepted, since the entry does not lift that',
      locked: [buildLockedJson({ platforms: { '1.2.0': 'refused' } })],
      waivingLists: { unsafeDependencies: { json: '^1.0.0' } },
      expected: {
        findings: [{ kind: 'not-accepted', ...json, reason: refused, fixCommands: ['bell update json'] }],
        unchecked: [],
      },
    },
    {
      title: 'finds an accepted version whose entry is no longer needed as waived without a refusal',
      locked: [buildLockedJson({})],
      waivingLists: { unsafeDependencies: { json: '^1.0.0' } },
      expected: {
        findings: [{
          kind: 'waived',
          ...json,
          list: 'unsafeDependencies',
          ...acceptedWaiver,
          fixCommands: ['bell add json@^1.0.0'],
        }],
        unchecked: [],
      },
    },
    {
      title: 'finds the refused version an entry of failedProofDependencies names as waived',
      locked: [buildLockedJson({ platforms: { '1.2.0': 'refused' } })],
      waivingLists: { failedProofDependencies: { json: '1.2.0' } },
      expected: {
        findings: [{
          kind: 'waived',
          ...json,
          list: 'failedProofDependencies',
          state: 'refused',
          platformRefusal: refused,
          combinationRefusal: null,
          fixCommands: ['bell add json'],
        }],
        unchecked: [],
      },
    },
    {
      title:
        'finds a refused version as not accepted when failedProofDependencies names another one, and still adds it',
      locked: [buildLockedJson({ platforms: { '1.2.0': 'refused' } })],
      waivingLists: { failedProofDependencies: { json: '1.1.0' } },
      expected: {
        findings: [{ kind: 'not-accepted', ...json, reason: refused, fixCommands: ['bell add json'] }],
        unchecked: [],
      },
    },
    {
      title: 'finds an accepted version as waived when failedProofDependencies names another one',
      locked: [buildLockedJson({})],
      waivingLists: { failedProofDependencies: { json: '1.1.0' } },
      expected: {
        findings: [{
          kind: 'waived',
          ...json,
          list: 'failedProofDependencies',
          ...acceptedWaiver,
          fixCommands: ['bell add json'],
        }],
        unchecked: [],
      },
    },
    {
      title: 'finds two facts of a yanked version of failedProofDependencies the platform accepts by now',
      locked: [buildLockedJson({ yanks: { '1.2.0': yank } })],
      waivingLists: { failedProofDependencies: { json: '1.2.0' } },
      expected: {
        findings: [
          { kind: 'yanked', ...json, yank: yank, fixCommands: ['bell add json', 'bell update json'] },
          {
            kind: 'waived',
            ...json,
            list: 'failedProofDependencies',
            ...acceptedWaiver,
            fixCommands: ['bell add json'],
          },
        ],
        unchecked: [],
      },
    },
    {
      title: 'finds an unpublished version the platform refused as both',
      locked: [buildLockedJson({ states: { '1.2.0': 'unpublished' }, platforms: { '1.2.0': 'refused' } })],
      waivingLists: {},
      expected: {
        findings: [
          { kind: 'unpublished', ...json, fixCommands: ['bell update json'] },
          { kind: 'not-accepted', ...json, reason: refused, fixCommands: ['bell update json'] },
        ],
        unchecked: [],
      },
    },
    {
      title: 'finds an advisory that reaches an unpublished version, before the other facts',
      locked: [
        buildLockedJson({
          advisories: { '1.2.0': [advisory] },
          states: { '1.2.0': 'unpublished' },
          yanks: { '1.2.0': yank },
        }),
      ],
      waivingLists: {},
      expected: {
        findings: [
          { kind: 'advisory', ...json, advisory: advisory, fixCommands: ['bell audit --fix'] },
          { kind: 'yanked', ...json, yank: yank, fixCommands: ['bell update json'] },
          { kind: 'unpublished', ...json, fixCommands: ['bell update json'] },
        ],
        unchecked: [],
      },
    },
    {
      title: 'names a package whose document did not load as unchecked, and goes on with the others',
      locked: [buildAnsweredVersion('csv', '3.0.0', notFound), buildLockedJson({ yanks: { '1.2.0': yank } })],
      waivingLists: {},
      expected: {
        findings: [{ kind: 'yanked', ...json, yank: yank, fixCommands: ['bell update json'] }],
        unchecked: [{ name: toSpecName('csv'), error: notFound }],
      },
    },
  ])('$title', (example) =>
  {
    const listed = listLockedVersionFindings({
      locked: example.locked,
      root: buildSpecManifest({}, example.waivingLists),
      compiler: null,
      registry: null,
    });

    expect(listed).toEqual(example.expected);
  });

  it('names the registry of the call in each command of a fix', () =>
  {
    const listed = listLockedVersionFindings({
      locked: [buildLockedJson({ yanks: { '1.2.0': yank } })],
      root: buildSpecManifest({}, { failedProofDependencies: { json: '1.2.0' } }),
      compiler: null,
      registry: 'https://registry.example.com',
    });

    expect(listed.findings.map((finding) => finding.fixCommands)).toEqual([
      [
        'bell add --registry https://registry.example.com json',
        'bell update --registry https://registry.example.com json',
      ],
      ['bell add --registry https://registry.example.com json'],
    ]);
  });
});

describe('listDeprecatedVersions', () =>
{
  it('lists each package locked at a deprecated version, and none whose document did not load or list it', () =>
  {
    const deprecations = { '1.2.0': specDeprecation };
    const jsonDocument = buildSpecPackageDocument('json', ['1.0.0', '1.2.0'], { deprecations: deprecations });
    const yamlDocument = buildSpecPackageDocument('yaml', ['1.0.0', '1.2.0'], { deprecations: deprecations });

    expect(listDeprecatedVersions([
      buildAnsweredVersion('json', '1.2.0', jsonDocument),
      buildAnsweredVersion('yaml', '1.0.0', yamlDocument),
      buildAnsweredVersion('toml', '1.2.0', buildSpecPackageDocument('toml', ['1.0.0'])),
      buildAnsweredVersion('csv', '1.2.0', notFound),
    ])).toEqual([{ name: 'json', version: '1.2.0', deprecation: specDeprecation }]);
  });

  it('lists no package locked at a deprecated version that is unpublished', () =>
  {
    const document = buildSpecPackageDocument('json', ['1.0.0'], {
      states: { '1.0.0': 'unpublished' },
      deprecations: { '1.0.0': specDeprecation },
    });

    expect(listDeprecatedVersions([buildAnsweredVersion('json', '1.0.0', document)])).toEqual([]);
  });
});

describe('buildAdvisoryReport', () =>
{
  it('lists one entry per advisory in the order of the lockfile, then of the document, also of an unpublished version', () =>
  {
    const first = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0007' });
    const second = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' });

    expect(buildAdvisoryReport([
      buildAnsweredVersion(
        'yaml',
        '1.0.0',
        buildSpecPackageDocument('yaml', ['1.0.0'], {
          states: { '1.0.0': 'unpublished' },
          advisories: { '1.0.0': [second] },
        }),
      ),
      buildAnsweredVersion(
        'json',
        '1.2.0',
        buildSpecPackageDocument('json', ['1.0.0', '1.2.0'], {
          advisories: { '1.0.0': [second], '1.2.0': [first, second] },
        }),
      ),
    ], 'https://registry.example.com')).toEqual({
      affected: [
        { name: 'yaml', version: '1.0.0', advisory: second },
        { name: 'json', version: '1.2.0', advisory: first },
        { name: 'json', version: '1.2.0', advisory: second },
      ],
      unserved: [],
      fixCommand: 'bell audit --fix --registry https://registry.example.com',
    });
  });

  it('tells a registry that sends no advisories from one that knows none and from a document that says nothing', () =>
  {
    expect(buildAdvisoryReport([
      buildAnsweredVersion(
        'json',
        '1.0.0',
        buildSpecPackageDocument('json', ['1.0.0'], { advisories: { '1.0.0': null } }),
      ),
      buildAnsweredVersion('yaml', '1.0.0', buildSpecPackageDocument('yaml', ['1.0.0'])),
      buildAnsweredVersion('toml', '1.2.0', buildSpecPackageDocument('toml', ['1.0.0'])),
      buildAnsweredVersion('csv', '1.2.0', notFound),
    ], null)).toEqual({ affected: [], unserved: ['json'], fixCommand: null });
  });
});

describe('listUnansweredPackages', () =>
{
  it('lists each package whose document did not load, but none the root waives', () =>
  {
    const unanswered = listUnansweredPackages({
      root: buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { yaml: '^0.3.0' } }),
      locked: [
        buildAnsweredVersion('csv', '3.0.0', notFound),
        buildAnsweredVersion('json', '1.2.0', specJsonDocument),
        buildAnsweredVersion('toml', '2.0.0', registryFailed),
        buildAnsweredVersion('yaml', '0.3.0', registryFailed),
      ],
    });

    expect(unanswered).toEqual([
      { name: 'csv', error: notFound },
      { name: 'toml', error: registryFailed },
    ]);
  });
});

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
          buildSpecPackageDocument('json', ['1.2.0'], { yanks: { '1.2.0': yank } }),
        ),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecPackageDocument('yaml', ['0.2.0', '0.3.0'], { yanks: { '0.2.0': yank } }),
        ),
      ],
      unsafeDependencies: {},
      expected: {
        success: true,
        value: {
          ...emptyLockedVersionReport,
          yanks: {
            yanked: [{ name: toSpecName('json'), version: toSpecVersion('1.2.0'), yank: yank }],
            unchecked: [],
          },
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
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': 'refused' } }),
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
        value: {
          ...emptyLockedVersionReport,
          yanks: { yanked: [], unchecked: [{ name: toSpecName('json'), error: notFound }] },
        },
      },
    },
    {
      title: 'stays silent on a waived locked version its document does not list',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.3.0'], {
            yanks: { '1.3.0': yank },
            platforms: { '1.3.0': 'refused' },
          }),
        ),
      ],
      unsafeDependencies: { json: '^1.0.0' },
      expected: { success: true, value: emptyLockedVersionReport },
    },
    {
      title: 'fails on a locked version its document does not list for a name the root does not waive',
      locked: [buildAnsweredVersion('json', '1.2.0', buildSpecPackageDocument('json', ['1.3.0']))],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: {
          code: 'version-not-accepted',
          message:
            'rattlebell.lock locks versions that are held back: json 1.2.0 (not listed by its registry). A frozen install resolves nothing, so it cannot move them.',
          fix:
            'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
        },
      },
    },
    {
      title: 'fails on an unpublished locked version the platform accepted for a name the root does not waive',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], { states: { '1.2.0': 'unpublished' } }),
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
            'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
        },
      },
    },
    {
      title: 'names every refused version with its state in one error, and an accepted one not',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': 'pending' } }),
        ),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecPackageDocument('yaml', ['0.3.0'], { platforms: { '0.3.0': 'refused' } }),
        ),
        buildAnsweredVersion(
          'toml',
          '2.0.0',
          buildSpecPackageDocument('toml', ['2.0.0'], { platforms: { '2.0.0': 'accepted' } }),
        ),
        buildAnsweredVersion(
          'zip',
          '1.0.0',
          buildSpecPackageDocument('zip', ['1.0.0'], { platforms: { '1.0.0': 'not-checked' } }),
        ),
        buildAnsweredVersion(
          'ini',
          '5.0.0',
          buildSpecPackageDocument('ini', ['5.0.0'], { platforms: { '5.0.0': 'uncheckable' } }),
        ),
        buildAnsweredVersion(
          'csv',
          '3.0.0',
          buildSpecPackageDocument('csv', ['3.0.0'], { platforms: { '3.0.0': 'undecided' } }),
        ),
        buildAnsweredVersion('acme__xml', '4.0.0', buildSpecPackageDocument('acme__xml', ['4.1.0'])),
      ],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: {
          code: 'version-not-accepted',
          message:
            'rattlebell.lock locks versions that are held back: json 1.2.0 (its check at the platform still runs), yaml 0.3.0 (the platform refused its proof), zip 1.0.0 (the platform has not checked it, and checks it only when somebody asks), ini 5.0.0 (the platform cannot check it, which is no fault found in it), csv 3.0.0 (undecided at the platform), @acme/xml 4.0.0 (not listed by its registry). A frozen install resolves nothing, so it cannot move them.',
          fix:
            'Run `bell install --no-frozen-lockfile`, which moves json, yaml, zip, ini, csv, @acme/xml each to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies or failedProofDependencies, and commit rattlebell.lock.',
        },
      },
    },
    {
      title: 'fails on a refused locked version an entry of unsafeDependencies does not lift, an unpublished one too',
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], {
            states: { '1.2.0': 'unpublished' },
            platforms: { '1.2.0': 'refused' },
          }),
        ),
      ],
      unsafeDependencies: { json: '^1.0.0' },
      expected: {
        success: false,
        error: {
          code: 'version-not-accepted',
          message:
            'rattlebell.lock locks versions that are held back: json 1.2.0 (the platform refused its proof). A frozen install resolves nothing, so it cannot move them.',
          fix:
            'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to failedProofDependencies, and commit rattlebell.lock.',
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
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': 'undecided' } }),
        ),
        buildAnsweredVersion(
          'yaml',
          '0.3.0',
          buildSpecPackageDocument('yaml', ['0.3.0'], { platforms: { '0.3.0': 'accepted' } }),
        ),
        buildAnsweredVersion(
          'toml',
          '2.0.0',
          buildSpecPackageDocument('toml', ['2.0.0'], { platforms: { '2.0.0': 'not-checked' } }),
        ),
      ],
      unsafeDependencies: { json: '^1.0.0', yaml: '^0.3.0', toml: '^2.0.0' },
      expected: {
        success: true,
        value: {
          ...emptyLockedVersionReport,
          platform: {
            unsafe: [
              {
                name: toSpecName('json'),
                version: toSpecVersion('1.2.0'),
                list: 'unsafeDependencies',
                state: 'undecided',
                platformRefusal: { kind: 'not-accepted', state: 'undecided' },
                combinationRefusal: null,
              },
              {
                name: toSpecName('yaml'),
                version: toSpecVersion('0.3.0'),
                list: 'unsafeDependencies',
                state: 'accepted',
                platformRefusal: null,
                combinationRefusal: null,
              },
              {
                name: toSpecName('toml'),
                version: toSpecVersion('2.0.0'),
                list: 'unsafeDependencies',
                state: 'not-checked',
                platformRefusal: { kind: 'not-accepted', state: 'not-checked' },
                combinationRefusal: null,
              },
            ],
          },
        },
      },
    },
    {
      title: 'stands by a locked graph the platform accepted, though it accepted a newer one since',
      locked: [
        buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.0.0' }, { json: '1.1.0' }])),
        buildAnsweredVersion('json', '1.0.0', specJsonDocument),
      ],
      unsafeDependencies: {},
      expected: { success: true, value: emptyLockedVersionReport },
    },
    {
      title: 'fails on a pair of locked versions nobody accepted',
      locked: [
        buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.0.0' }])),
        buildAnsweredVersion('json', '1.1.0', specJsonDocument),
      ],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: buildRefusedHttpError('the platform accepted http 1.0.0 only with json 1.0.0'),
      },
    },
    {
      title: 'fails on a locked graph whose combination the registry no longer lists',
      locked: [
        buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.1.0' }])),
        buildAnsweredVersion('json', '1.0.0', specJsonDocument),
      ],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: buildRefusedHttpError('the platform accepted http 1.0.0 only with json 1.1.0'),
      },
    },
    {
      title: 'fails on a locked version with dependencies whose registry lists no combinations',
      locked: [
        buildAnsweredVersion(
          'http',
          '1.0.0',
          buildSpecPackageDocument('http', ['1.0.0'], {
            dependencies: { '1.0.0': { json: '^1.0.0' } },
            platforms: { '1.0.0': [buildSpecAcceptedCheck([])] },
          }),
        ),
        buildAnsweredVersion('json', '1.0.0', specJsonDocument),
      ],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: buildRefusedHttpError(
          'accepted at the platform, but its registry does not list with which dependencies',
        ),
      },
    },
    {
      // Only the registry entries reach the report, so a json locked from a path and a json whose entry was dropped by
      // hand, with the dependency of http on it, read alike.
      title: 'fails on a locked version whose dependency the lockfile takes from a path or no longer holds',
      locked: [buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.0.0' }]))],
      unsafeDependencies: {},
      expected: {
        success: false,
        error: buildRefusedHttpError('the platform accepted http 1.0.0 only with json 1.0.0'),
      },
    },
    {
      title: 'reports a waived version the platform accepted only with another graph than the locked one',
      locked: [
        buildAnsweredVersion('http', '1.0.0', buildSpecHttpDocument([{ json: '1.0.0' }])),
        buildAnsweredVersion('json', '1.1.0', specJsonDocument),
      ],
      unsafeDependencies: { http: '^1.0.0' },
      expected: {
        success: true,
        value: {
          ...emptyLockedVersionReport,
          platform: {
            unsafe: [{
              name: toSpecName('http'),
              version: toSpecVersion('1.0.0'),
              list: 'unsafeDependencies',
              state: 'accepted',
              platformRefusal: null,
              combinationRefusal: {
                kind: 'combination-missing',
                holder: { name: toSpecName('http'), version: toSpecVersion('1.0.0') },
                acceptedWith: [{ [toSpecName('json')]: toSpecVersion('1.0.0') }],
              },
            }],
          },
        },
      },
    },
  ])('$title', (example) =>
  {
    const report = reportLockedVersions({
      locked: example.locked,
      root: buildSpecManifest({}, { unsafeDependencies: example.unsafeDependencies }),
      isPinned: false,
    });

    expect(report).toEqual(example.expected);
  });

  it('lifts for an entry of failedProofDependencies its refused version, and no other locked one', () =>
  {
    const buildReport = (entryVersion: string): BellResult<LockedVersionReport> =>
    {
      return reportLockedVersions({
        locked: [
          buildAnsweredVersion(
            'json',
            '1.2.0',
            buildSpecPackageDocument('json', ['1.1.0', '1.2.0'], { platforms: { '1.2.0': 'refused' } }),
          ),
        ],
        root: buildSpecManifest({}, { failedProofDependencies: { json: entryVersion } }),
        isPinned: false,
      });
    };

    expect(buildReport('1.2.0')).toEqual({
      success: true,
      value: {
        ...emptyLockedVersionReport,
        platform: {
          unsafe: [{
            name: 'json',
            version: '1.2.0',
            list: 'failedProofDependencies',
            state: 'refused',
            platformRefusal: { kind: 'not-accepted', state: 'refused' },
            combinationRefusal: null,
          }],
        },
      },
    });
    expect(buildReport('1.1.0')).toMatchObject({ success: false, error: { code: 'version-not-accepted' } });
  });

  it('lifts no version the platform cannot check for an entry of failedProofDependencies', () =>
  {
    const report = reportLockedVersions({
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': 'uncheckable' } }),
        ),
      ],
      root: buildSpecManifest({}, { failedProofDependencies: { json: '1.2.0' } }),
      isPinned: false,
    });

    expect(report).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.2.0 (the platform cannot check it, which is no fault found in it). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
  });

  it('reports a waived version another compiler than the one of the project proved with both compilers', () =>
  {
    const report = reportLockedVersions({
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': specAcceptedElsewhere } }),
        ),
      ],
      root: buildSpecManifest({}, { unsafeDependencies: { json: '^1.0.0' } }),
      isPinned: true,
    });

    expect(report).toEqual({
      success: true,
      value: {
        ...emptyLockedVersionReport,
        platform: {
          unsafe: [{
            name: 'json',
            version: '1.2.0',
            list: 'unsafeDependencies',
            state: 'accepted-elsewhere',
            platformRefusal: specAcceptedElsewhereRefusal,
            combinationRefusal: null,
          }],
        },
      },
    });
  });

  it('holds the locked graph against the combinations of the compiler of the project, not those of another', () =>
  {
    const httpDocument = buildSpecPackageDocument('http', ['1.0.0'], {
      dependencies: { '1.0.0': { json: '^1.0.0' } },
      platforms: {
        '1.0.0': [
          buildSpecAcceptedCheck([{ json: '1.1.0' }], specOtherCompiler),
          buildSpecAcceptedCheck([{ json: '1.0.0' }]),
        ],
      },
    });
    const buildReport = (jsonVersion: string): BellResult<LockedVersionReport> =>
    {
      return reportLockedVersions({
        locked: [
          buildAnsweredVersion('http', '1.0.0', httpDocument),
          buildAnsweredVersion('json', jsonVersion, specJsonDocument),
        ],
        root: buildSpecManifest({}),
        isPinned: true,
      });
    };

    expect(buildReport('1.0.0')).toEqual({ success: true, value: emptyLockedVersionReport });
    expect(buildReport('1.1.0')).toEqual({
      success: false,
      error: buildRefusedHttpError('the platform accepted http 1.0.0 only with json 1.0.0'),
    });
  });

  it('names each locked version that closes an advisory younger than the minimum release age, as a lock holds it', () =>
  {
    const first = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0001' });
    const second = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' });
    // The second advisory shows that the fix was incomplete, and a nearer version came out after it.
    const json = buildSpecAgedPackageDocument({
      name: 'json',
      now: SPEC_NOW,
      versions: [
        { version: '1.0.0', advisories: [first, second] },
        { version: '1.0.1', hoursAgo: 1 },
        { version: '1.1.0', hoursAgo: 3, advisories: [second] },
      ],
    });
    const yaml = buildSpecAgedPackageDocument({
      name: 'yaml',
      now: SPEC_NOW,
      versions: [{ version: '0.3.0' }, { version: '0.4.0', hoursAgo: 3 }],
    });

    expect(reportLockedVersions({
      locked: [
        buildAnsweredVersion('csv', '3.0.0', registryFailed),
        buildAnsweredVersion('json', '1.1.0', json),
        buildAnsweredVersion('yaml', '0.4.0', yaml),
      ],
      root: buildSpecManifest({}, { unsafeDependencies: { csv: '^3.0.0' } }),
      isPinned: true,
    })).toMatchObject({
      success: true,
      value: {
        youngFixes: [{
          name: 'json',
          version: '1.1.0',
          publishedAt: '2026-05-31T21:00:00.000Z',
          ageMs: 10_800_000,
          closedAdvisories: [first],
        }],
      },
    });
  });
});
