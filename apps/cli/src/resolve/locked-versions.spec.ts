import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { PackageDocument, VersionYank } from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import type { SpecPackageDocumentDetails, SpecWaivingLists } from '../testing/dependency-commands.ts';
import type { AnsweredLockedVersion, LockedVersionFindings, LockedVersionReport } from './locked-versions.ts';

import { overridesSchema } from '@rattlebell/contract/manifest';
import {
  buildSpecAcceptedCheck,
  buildSpecPackageVersion,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
  specDeprecation,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { specAcceptedElsewhereRefusal } from '@rattlebell/resolver/version-refusals.fixtures';

import {
  buildLockedRegistryPackage,
  buildSpecHttpDocument,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPackageDocument,
  emptyLockedVersionReport,
  specJsonDocument,
  toSpecName,
  toSpecVersion,
} from '../testing/dependency-commands.ts';
import { buildSpecIntegrity } from '../testing/package-documents.ts';
import {
  buildAdvisoryReport,
  buildLockedVersionReport,
  listDeprecatedVersions,
  listLockedVersionFindings,
  listUnansweredPackages,
  listUnprovedLockedVersions,
} from './locked-versions.ts';

// Late enough that every version buildSpecPackageDocument publishes is past the minimum release age.
const NOW = new Date('2026-06-01T00:00:00.000Z');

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

describe('listLockedVersionFindings', () =>
{
  const json = { name: toSpecName('json'), version: toSpecVersion('1.2.0') };
  const refused = { kind: 'not-accepted', state: 'refused' } as const;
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
      packages: {},
      locked: example.locked,
      root: buildSpecManifest({}, example.waivingLists),
      compiler: null,
      now: NOW,
      registry: null,
    });

    expect(listed).toEqual(example.expected);
  });

  describe('of an advisory', () =>
  {
    const advisory = buildSpecVersionAdvisory();

    type SpecAdvisoryLock = {
      dependencies?: Parameters<typeof buildSpecManifest>[0];
      waivingLists?: SpecWaivingLists;
      overrides?: Record<string, string>;
      details?: SpecPackageDocumentDetails;
      // What the document says of 1.4.2.
      fixed?: Partial<SpecPackageVersionParams>;
      // What the lockfile holds beside json, and the answers for those of the registry among them.
      dependents?: Record<string, LockedPackage>;
      answeredDependents?: AnsweredLockedVersion[];
    };

    // json locked at 1.2.0, whose advisory 1.4.2 fixes.
    const listAdvisoryFindings = (params: SpecAdvisoryLock): LockedVersionFindings =>
    {
      const document = buildSpecPackageDocument('json', ['1.2.0'], {
        advisories: { '1.2.0': [advisory] },
        ...params.details,
      });
      const fixed = buildSpecPackageVersion({
        publishedAt: '2026-05-30T18:00:00.000Z',
        ...params.fixed,
        name: 'json',
        version: '1.4.2',
      });

      return listLockedVersionFindings({
        packages: buildSpecLockfile({
          ...params.dependents,
          json: buildLockedRegistryPackage('json', '1.2.0'),
        }).packages,
        locked: [
          ...(params.answeredDependents ?? []),
          buildAnsweredVersion('json', '1.2.0', { ...document, versions: [...document.versions, fixed] }),
        ],
        root: {
          ...buildSpecManifest(params.dependencies ?? {}, params.waivingLists),
          overrides: overridesSchema.parse(params.overrides ?? {}),
        },
        compiler: null,
        now: NOW,
        registry: null,
      });
    };

    const wait = { comesOfAgeAt: '2026-06-02T18:00:00.000Z', remainingMs: 42 * 60 * 60 * 1000 };
    const finding = {
      kind: 'advisory',
      ...json,
      advisory: advisory,
      fixedReleaseAge: null,
      fixCommands: ['bell audit --fix'],
    };

    it('says when the fixed version is old enough, and how to take it now for a package the project lists', () =>
    {
      expect(listAdvisoryFindings({ dependencies: { json: '^1.0.0' } }).findings).toEqual([
        { ...finding, fixedReleaseAge: { wait: wait, takingCommands: ['bell add --allow-young json@^1.0.0'] } },
      ]);
    });

    it('names no command that takes a young version of a package the project does not list', () =>
    {
      expect(listAdvisoryFindings({}).findings).toEqual([
        { ...finding, fixedReleaseAge: { wait: wait, takingCommands: [] } },
      ]);
    });

    // http 1.0.0 locked with a dependency on json.
    const buildHttpLock = (answer: BellError | PackageDocument): SpecAdvisoryLock =>
    {
      return {
        dependents: { http: buildLockedRegistryPackage('http', '1.0.0', ['json']) },
        answeredDependents: [buildAnsweredVersion('http', '1.0.0', answer)],
      };
    };

    const buildDependentHttp = (jsonRange: string): SpecAdvisoryLock =>
    {
      return buildHttpLock(
        buildSpecPackageDocument('http', ['1.0.0'], { dependencies: { '1.0.0': { json: jsonRange } } }),
      );
    };

    // client 1.0.0 locked above an http that admits the fixed json.
    const buildClientLock = (answer: BellError | PackageDocument): SpecAdvisoryLock =>
    {
      const httpLock = buildDependentHttp('^1.0.0');

      return {
        dependents: { client: buildLockedRegistryPackage('client', '1.0.0', ['http']), ...httpLock.dependents },
        answeredDependents: [
          buildAnsweredVersion('client', '1.0.0', answer),
          ...(httpLock.answeredDependents ?? []),
        ],
      };
    };

    const httpOfLockedJson = buildSpecHttpDocument([{ json: '1.2.0' }]);

    it.each<{ title: string; lock: SpecAdvisoryLock; }>([
      { title: 'old enough', lock: { fixed: { publishedAt: '2025-01-01T00:00:00.000Z' } } },
      { title: 'yanked', lock: { fixed: { yank: yank } } },
      { title: 'unpublished', lock: { fixed: { state: 'unpublished' } } },
      { title: 'refused by the platform', lock: { fixed: { platform: 'refused' } } },
      {
        title: 'reached by another advisory',
        lock: { fixed: { advisories: [buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002', fixed: null })] } },
      },
      {
        title: 'kept out by an override of the project',
        lock: { dependencies: { json: '^1.0.0' }, overrides: { json: '1.2.0' } },
      },
      { title: 'outside the range of the project', lock: { dependencies: { json: '~1.2.0' } } },
      { title: 'of a package the project takes from a path', lock: { dependencies: { json: { path: '../json' } } } },
      { title: 'outside the range of a locked package', lock: buildDependentHttp('~1.2.0') },
      {
        title: 'asked for by a path dependency, whose range nobody read',
        lock: { dependents: { tools: { source: 'path', path: '../tools', dependencies: [toSpecName('json')] } } },
      },
      {
        title: 'asked for by a package whose document did not load',
        lock: buildHttpLock(registryFailed),
      },
      {
        title: 'in no combination the platform accepted a locked package with',
        lock: buildHttpLock(httpOfLockedJson),
      },
      {
        title: 'in no combination the platform accepted a package further up with',
        lock: buildClientLock(buildSpecPackageDocument('client', ['1.0.0'], {
          dependencies: { '1.0.0': { http: '^1.0.0' } },
          platforms: { '1.0.0': [buildSpecAcceptedCheck([{ http: '1.0.0', json: '1.2.0' }])] },
        })),
      },
      {
        title: 'admitted by an override of the project, but in no combination of a locked package',
        lock: { ...buildHttpLock(httpOfLockedJson), overrides: { json: '^1.0.0' } },
      },
      {
        title: 'below a package further up whose document did not load',
        lock: buildClientLock(registryFailed),
      },
    ])('names no wait for a fixed version that is $title', ({ lock }) =>
    {
      expect(listAdvisoryFindings(lock).findings).toEqual([finding]);
    });

    it.each<{ title: string; lock: SpecAdvisoryLock; }>([
      { title: 'the range of the locked package that depends on it', lock: buildDependentHttp('^1.0.0') },
      {
        title: 'an override of the project in place of every range',
        lock: { ...buildDependentHttp('~1.2.0'), overrides: { json: '^1.0.0' } },
      },
      {
        title: 'one of the combinations the platform accepted a locked package with',
        lock: buildHttpLock(buildSpecHttpDocument([{ json: '1.2.0' }, { json: '1.4.2' }])),
      },
      {
        title: 'an entry of unsafeDependencies that waives the combinations of the package above',
        lock: { ...buildHttpLock(httpOfLockedJson), waivingLists: { unsafeDependencies: { http: '^1.0.0' } } },
      },
    ])('says when a fixed version is old enough that is admitted by $title', ({ lock }) =>
    {
      const { findings } = listAdvisoryFindings(lock);

      // A waived package above gives a finding of its own.
      expect(findings.filter((fact) => fact.kind === 'advisory')).toEqual([
        { ...finding, fixedReleaseAge: { wait: wait, takingCommands: [] } },
      ]);
    });

    it('counts an unpublished version, and puts the advisory before the other facts', () =>
    {
      const { findings } = listAdvisoryFindings({
        details: { states: { '1.2.0': 'unpublished' }, yanks: { '1.2.0': yank } },
      });

      expect(findings.map((fact) => fact.kind)).toEqual(['advisory', 'yanked', 'unpublished']);
    });
  });

  it('names the registry of the call in each command of a fix', () =>
  {
    const listed = listLockedVersionFindings({
      packages: {},
      locked: [buildLockedJson({ yanks: { '1.2.0': yank } })],
      root: buildSpecManifest({}, { failedProofDependencies: { json: '1.2.0' } }),
      compiler: null,
      now: NOW,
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
    const report = buildLockedVersionReport({
      locked: example.locked,
      root: buildSpecManifest({}, { unsafeDependencies: example.unsafeDependencies }),
      compiler: null,
      registry: null,
    });

    expect(report).toEqual(example.expected);
  });

  it('lifts for an entry of failedProofDependencies its refused version, and no other locked one', () =>
  {
    const buildReport = (entryVersion: string): BellResult<LockedVersionReport> =>
    {
      return buildLockedVersionReport({
        locked: [
          buildAnsweredVersion(
            'json',
            '1.2.0',
            buildSpecPackageDocument('json', ['1.1.0', '1.2.0'], { platforms: { '1.2.0': 'refused' } }),
          ),
        ],
        root: buildSpecManifest({}, { failedProofDependencies: { json: entryVersion } }),
        compiler: null,
        registry: null,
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
    const report = buildLockedVersionReport({
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': 'uncheckable' } }),
        ),
      ],
      root: buildSpecManifest({}, { failedProofDependencies: { json: '1.2.0' } }),
      compiler: null,
      registry: null,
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
    const report = buildLockedVersionReport({
      locked: [
        buildAnsweredVersion(
          'json',
          '1.2.0',
          buildSpecPackageDocument('json', ['1.2.0'], { platforms: { '1.2.0': specAcceptedElsewhere } }),
        ),
      ],
      root: buildSpecManifest({}, { unsafeDependencies: { json: '^1.0.0' } }),
      compiler: specCompiler,
      registry: null,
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
      return buildLockedVersionReport({
        locked: [
          buildAnsweredVersion('http', '1.0.0', httpDocument),
          buildAnsweredVersion('json', jsonVersion, specJsonDocument),
        ],
        root: buildSpecManifest({}),
        compiler: specCompiler,
        registry: null,
      });
    };

    expect(buildReport('1.0.0')).toEqual({ success: true, value: emptyLockedVersionReport });
    expect(buildReport('1.1.0')).toEqual({
      success: false,
      error: buildRefusedHttpError('the platform accepted http 1.0.0 only with json 1.0.0'),
    });
  });
});
