import { describe, expect, it } from 'vitest';

import type { AdvisorySeverity } from '@rattlebell/contract/advisories';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { SpecProjectManifestFields } from '@rattlebell/contract/manifest.fixtures';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { SpecLockedToolchains } from '../testing/resolver-world.ts';
import type { AdvisoryFix } from './advisory-fix.ts';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import {
  buildSpecAcceptedCheck,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import {
  buildContradictingRootRanges,
  buildContradictingVersions,
} from '@rattlebell/resolver/contradicting-packages.fixtures';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedMacBuild, specLockedRelease } from '../testing/compiler-release.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { buildSpecUnfittingVersion, specUnfittingPackages } from '../testing/package-documents.ts';
import {
  buildSpecDocumentLoader,
  buildSpecDocuments,
  buildSpecLocals,
  buildSpecVersionsLockfile,
  getSpecLockedVersions,
  listSpecPublishedVersions,
  specDocumentError,
} from '../testing/resolver-world.ts';
import { planAdvisoryFix } from './advisory-fix.ts';
import { listHeldFixTexts } from './held-fix.ts';
import { loadAnsweredLockedVersions } from './load-documents.ts';
import { buildAdvisoryReport } from './locked-versions.ts';
import { resolveDependencies } from './resolve.ts';

type FixFixture = {
  project: SpecProjectManifestFields;
  // The versions of each package of the registry, by name.
  packages: Record<string, SpecAgedVersion[]>;
  locked: Record<string, string>;
  // The dependencies of each path dependency, by name.
  locals?: Record<string, Record<string, string>>;
  toolchains?: SpecLockedToolchains;
  // The one of the project; null when left out.
  compiler?: CompilerIdentity;
  registry?: string;
  // A package whose document does not load.
  failingName?: string;
};

const buildAffected = (
  version: string,
  fields: { severity?: AdvisorySeverity; id?: string; } & Partial<SpecAgedVersion> = {},
): SpecAgedVersion =>
{
  const { severity = 'high', id = 'RATTLEBELL-2026-0001', ...versionFields } = fields;

  return {
    version: version,
    advisories: [buildSpecVersionAdvisory({ id: id, severity: severity })],
    ...versionFields,
  };
};

// Accepted with the json of its own version alone, which its range asks for.
const buildHttpVersion = (version: string): SpecAgedVersion =>
{
  return {
    version: version,
    dependencies: { json: `^${version}` },
    platform: [buildSpecAcceptedCheck([{ json: version }])],
  };
};

// Too many packages that contradict each other for a search to prove that no graph holds them.
const contradictingPackages = buildContradictingVersions(13);

// The locked http admits only an older json without an advisory, and the newer http a newer one.
const buildBelowHttpFixture = (
  fields: { newHttpDependencies?: Record<string, string>; packages?: FixFixture['packages']; } = {},
): FixFixture =>
{
  return {
    project: { dependencies: { http: '^1.0.0' } },
    packages: {
      http: [
        { version: '1.0.0', dependencies: { json: '~1.2.0' } },
        { version: '1.1.0', dependencies: { json: '^1.4.0', ...fields.newHttpDependencies } },
      ],
      json: [{ version: '1.2.0' }, buildAffected('1.2.1'), { version: '1.4.2' }],
      ...fields.packages,
    },
    locked: { http: '1.0.0', json: '1.2.1' },
  };
};

const loadPlan = async (fixture: FixFixture): Promise<BellResult<AdvisoryFix>> =>
{
  const documents = buildSpecDocuments({ ...specUnfittingPackages, ...fixture.packages });
  const locals = buildSpecLocals(fixture.locals);
  const lockfile = buildSpecVersionsLockfile({
    versions: fixture.locked,
    published: listSpecPublishedVersions(documents),
    locals: locals,
    toolchains: fixture.toolchains ?? {},
  });
  const loadDocument = buildSpecDocumentLoader(documents.filter(({ name }) => name !== fixture.failingName));
  const locked = await loadAnsweredLockedVersions({
    loadDocument: loadDocument,
    versions: listLockedRegistryVersions(lockfile),
  });
  const report = buildAdvisoryReport(locked, fixture.registry ?? null);

  return await planAdvisoryFix({
    root: buildSpecProjectManifest('app', fixture.project),
    compiler: fixture.compiler ?? null,
    locals: locals,
    loadDocument: loadDocument,
    now: SPEC_NOW,
    lockfile: lockfile,
    affected: report.affected,
    registry: fixture.registry ?? null,
  });
};

const getResolvedTexts = (fix: AdvisoryFix): string[] =>
{
  return fix.resolved.map(({ name, version, advisory }) => `${name} ${version} ${advisory.id}`);
};

const plan = async (fixture: FixFixture): Promise<AdvisoryFix> =>
{
  return getSpecValue(await loadPlan(fixture));
};

const auditCommand = { kind: 'command', command: 'bell audit --fix' };
const jsonUpdateCommand = { kind: 'command', command: 'bell update json' };
const jsonEntryEdit = { kind: 'edit', text: 'Add "json" to minimumReleaseAgeExclude in rattlebell.json.' };

// The fix takes json 1.1.0, since 1.4.2 waits for its age, and a call of bell add would take the affected 1.5.0.
const movedBackFixture: FixFixture = {
  project: { dependencies: { json: '^1.0.0' } },
  packages: {
    json: [
      { version: '1.1.0' },
      buildAffected('1.2.0'),
      buildSpecUnfittingVersion('1.3.0'),
      { version: '1.4.2', hoursAgo: 30 },
      buildAffected('1.5.0'),
    ],
  },
  locked: { json: '1.2.0' },
};

describe('planAdvisoryFix', () =>
{
  it('moves a package to the nearest version of its range no advisory reaches, and nothing else', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0', yaml: '^1.0.0' } },
      packages: {
        json: [
          { version: '1.1.0' },
          buildAffected('1.2.0'),
          buildAffected('1.4.1'),
          { version: '1.4.2' },
          { version: '1.5.0' },
          { version: '2.0.0' },
        ],
        yaml: [{ version: '1.0.0' }, { version: '1.1.0' }],
      },
      locked: { json: '1.2.0', yaml: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.4.2', yaml: '1.0.0' });
    expect(getResolvedTexts(fix)).toEqual(['json 1.2.0 RATTLEBELL-2026-0001']);
    expect(fix.held).toEqual([]);
  });

  it('answers the lockfile as it came without an affected package', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [{ version: '1.0.0' }, { version: '1.1.0' }] },
      locked: { json: '1.0.0' },
    });

    expect(fix).toMatchObject({ lockfile: { packages: { json: { version: '1.0.0' } } }, resolved: [], held: [] });
  });

  it('takes a farther version of the package before it moves a second one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0', text: '^1.0.0' } },
      packages: {
        json: [
          buildAffected('1.0.0', { dependencies: { text: '^1.0.0' } }),
          { version: '1.1.0', dependencies: { text: '^1.1.0' } },
          { version: '1.2.0', dependencies: { text: '^1.0.0' } },
        ],
        text: [{ version: '1.0.0' }, { version: '1.1.0' }],
      },
      locked: { json: '1.0.0', text: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.2.0', text: '1.0.0' });
  });

  it('moves a second package to its nearest version only where the fix needs it', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0', text: '^1.0.0', yaml: '^1.0.0' } },
      packages: {
        json: [
          buildAffected('1.0.0', { dependencies: { text: '^1.0.0' } }),
          { version: '1.1.0', dependencies: { text: '^1.1.0' } },
        ],
        text: [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }],
        yaml: [{ version: '1.0.0' }, { version: '1.1.0' }],
      },
      locked: { json: '1.0.0', text: '1.0.0', yaml: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.1.0', text: '1.1.0', yaml: '1.0.0' });
  });

  it('brings in no new affected version, neither of a locked package nor of a new one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0', text: '^1.0.0' } },
      packages: {
        json: [
          buildAffected('1.0.0', { dependencies: { text: '^1.0.0' } }),
          { version: '1.1.0', dependencies: { text: '^1.1.0', bytes: '^1.0.0' } },
        ],
        text: [{ version: '1.0.0' }, buildAffected('1.1.0'), { version: '1.2.0' }],
        bytes: [{ version: '1.0.0' }, buildAffected('1.1.0')],
      },
      locked: { json: '1.0.0', text: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ bytes: '1.0.0', json: '1.1.0', text: '1.2.0' });
  });

  it('takes the accepted versions of a waived package before a nearer one the platform has not accepted', async () =>
  {
    const fix = await plan({
      project: { unsafeDependencies: { json: '^1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), { version: '1.0.1', platform: 'pending' }, { version: '1.0.2' }],
      },
      locked: { json: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.0.2' });
  });

  it('moves a second package whose lock is too young by itself, as an install does', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0', text: '^1.0.0', yaml: '^1.0.0' }, minimumReleaseAgeExclude: ['yaml'] },
      packages: {
        json: [buildAffected('1.0.0'), { version: '1.1.0' }],
        text: [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 1 }],
        yaml: [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 1 }],
      },
      locked: { json: '1.0.0', text: '1.1.0', yaml: '1.1.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.1.0', text: '1.0.0', yaml: '1.1.0' });
  });

  it('takes an older version where no newer one stands, and says which newer one is held', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [{ version: '1.0.0' }, { version: '1.1.0' }, buildAffected('1.2.0'), { version: '2.0.0' }],
      },
      locked: { json: '1.2.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.1.0' });
    expect(getResolvedTexts(fix)).toEqual(['json 1.2.0 RATTLEBELL-2026-0001']);
    expect(fix.held).toMatchObject([{
      name: 'json',
      lockedVersion: '1.2.0',
      tookVersion: '1.1.0',
      reason: { kind: 'out-of-range', version: '2.0.0', releaseAge: null },
      steps: [{ kind: 'command', command: 'bell add json@^2.0.0' }, jsonUpdateCommand, auditCommand],
    }]);
  });

  it('moves the package above to a newer version before it takes an older version of the affected one', async () =>
  {
    const fix = await plan(buildBelowHttpFixture());

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.1.0', json: '1.4.2' });
    expect(fix.held).toEqual([]);
  });

  it('takes an older version only of the package that has no newer one', async () =>
  {
    const belowHttp = buildBelowHttpFixture();
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0', xml: '^1.0.0' } },
      packages: { ...belowHttp.packages, xml: [{ version: '1.0.0' }, buildAffected('1.1.0')] },
      locked: { ...belowHttp.locked, xml: '1.1.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.1.0', json: '1.4.2', xml: '1.0.0' });
    expect(fix.held).toMatchObject([{ name: 'xml', tookVersion: '1.0.0', reason: { kind: 'none-published' } }]);
  });

  it('takes an older version where the search for a newer one gives up, and says so', async () =>
  {
    const fix = await plan(buildBelowHttpFixture({
      newHttpDependencies: buildContradictingRootRanges(13),
      packages: contradictingPackages,
    }));

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.0.0', json: '1.2.0' });
    expect(fix.held).toMatchObject([{
      name: 'json',
      tookVersion: '1.2.0',
      reason: { kind: 'no-graph', version: '1.4.2', hasGivenUp: true },
      steps: [],
    }]);
  });

  it('says that every newer version is affected where it took an older one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [{ version: '1.0.0' }, buildAffected('1.1.0'), buildAffected('1.2.0')] },
      locked: { json: '1.1.0' },
    });

    expect(fix.held).toEqual([{
      name: 'json',
      lockedVersion: '1.1.0',
      tookVersion: '1.0.0',
      reason: { kind: 'none-published' },
      steps: [],
    }]);
  });

  it('moves all affected packages at once, though none of them moves by itself', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0', json: '^1.0.0' } },
      packages: {
        http: [
          buildAffected('1.0.0', { dependencies: { json: '1.0.0' } }),
          { version: '1.1.0', dependencies: { json: '1.1.0' } },
        ],
        json: [buildAffected('1.0.0'), { version: '1.1.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.1.0', json: '1.1.0' });
    expect(fix.held).toEqual([]);
  });

  it('joins the packages one by one where not all move together, the most severe first', async () =>
  {
    const buildFixture = (alphaSeverity: AdvisorySeverity, betaSeverity: AdvisorySeverity): FixFixture =>
    {
      return {
        project: { dependencies: { alpha: '^1.0.0', beta: '^1.0.0', gamma: '^1.0.0', text: '^1.0.0' } },
        packages: {
          alpha: [
            buildAffected('1.0.0', { severity: alphaSeverity }),
            { version: '1.1.0', dependencies: { text: '1.1.0' } },
          ],
          beta: [
            buildAffected('1.0.0', { severity: betaSeverity }),
            { version: '1.1.0', dependencies: { text: '1.2.0' } },
          ],
          gamma: [buildAffected('1.0.0', { severity: 'low' }), { version: '1.1.0' }],
          text: [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }],
        },
        locked: { alpha: '1.0.0', beta: '1.0.0', gamma: '1.0.0', text: '1.0.0' },
      };
    };

    const alphaFirst = await plan(buildFixture('critical', 'medium'));
    const betaFirst = await plan(buildFixture('medium', 'critical'));

    expect(getSpecLockedVersions(alphaFirst.lockfile))
      .toEqual({ alpha: '1.1.0', beta: '1.0.0', gamma: '1.1.0', text: '1.1.0' });
    expect(getSpecLockedVersions(betaFirst.lockfile))
      .toEqual({ alpha: '1.0.0', beta: '1.1.0', gamma: '1.1.0', text: '1.2.0' });
    expect(alphaFirst.held).toMatchObject([{
      name: 'beta',
      tookVersion: null,
      reason: { kind: 'no-graph', version: '1.1.0', hasGivenUp: false },
      steps: [],
    }]);
  });

  it('ranks a package by the most severe of its advisories, and resolves each of them', async () =>
  {
    const jsonAdvisories = [
      buildSpecVersionAdvisory({ severity: 'low' }),
      buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002', severity: 'critical' }),
    ];
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0', json: '^1.0.0', text: '^1.0.0' } },
      packages: {
        http: [buildAffected('1.0.0'), { version: '1.1.0', dependencies: { text: '1.1.0' } }],
        json: [
          { version: '1.0.0', advisories: jsonAdvisories },
          { version: '1.1.0', dependencies: { text: '1.2.0' } },
        ],
        text: [{ version: '1.0.0' }, { version: '1.1.0' }, { version: '1.2.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0', text: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.0.0', json: '1.1.0', text: '1.2.0' });
    expect(getResolvedTexts(fix)).toEqual(['json 1.0.0 RATTLEBELL-2026-0001', 'json 1.0.0 RATTLEBELL-2026-0002']);
  });

  it('keeps the toolchains of the lockfile, that of a Mac included', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [buildAffected('1.0.0'), { version: '1.1.0' }] },
      locked: { json: '1.0.0' },
      toolchains: { toolchain: specLockedRelease, macToolchain: specLockedMacBuild },
    });

    expect(fix.lockfile).toMatchObject({
      toolchain: specLockedRelease,
      macToolchain: specLockedMacBuild,
      packages: { json: { version: '1.1.0' } },
    });
  });

  it('ends with the error of a document that does not load', async () =>
  {
    const error = getSpecError(
      await loadPlan({
        project: { dependencies: { json: '^1.0.0', yaml: '^1.0.0' } },
        packages: { json: [buildAffected('1.0.0'), { version: '1.1.0' }], yaml: [{ version: '1.0.0' }] },
        locked: { json: '1.0.0', yaml: '1.0.0' },
        failingName: 'yaml',
      }),
    );

    expect(error).toEqual(specDocumentError);
  });
});

describe('planAdvisoryFix on a version younger than the minimum release age', () =>
{
  it.each<{ title: string; fixture: FixFixture; versions: Record<string, string>; }>([
    {
      title: 'a direct dependency',
      fixture: {
        project: { dependencies: { json: '^1.0.0' } },
        packages: {
          json: [buildAffected('1.0.0'), { version: '1.1.0', hoursAgo: 3 }, { version: '1.2.0', hoursAgo: 2 }],
        },
        locked: { json: '1.0.0' },
      },
      versions: { json: '1.1.0' },
    },
    {
      title: 'a package below it',
      fixture: {
        project: { dependencies: { http: '^1.0.0' } },
        packages: {
          http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
          json: [buildAffected('1.0.0'), { version: '1.1.0', hoursAgo: 3 }],
        },
        locked: { http: '1.0.0', json: '1.0.0' },
      },
      versions: { http: '1.0.0', json: '1.1.0' },
    },
    {
      title: 'a package before a step back to an older version',
      fixture: {
        project: { dependencies: { json: '^1.0.0' } },
        packages: { json: [{ version: '0.9.0' }, buildAffected('1.0.0'), { version: '1.1.0', hoursAgo: 3 }] },
        locked: { json: '1.0.0' },
      },
      versions: { json: '1.1.0' },
    },
  ])('takes the nearest fix of $title, and names it', async ({ fixture, versions }) =>
  {
    const fix = await plan(fixture);

    expect(getSpecLockedVersions(fix.lockfile)).toEqual(versions);
    expect(fix.held).toEqual([]);
    expect(fix.youngFixes).toEqual([{
      name: 'json',
      version: '1.1.0',
      publishedAt: '2026-05-31T21:00:00.000Z',
      ageMs: 3 * 60 * 60 * 1000,
      closedAdvisories: [buildSpecVersionAdvisory()],
    }]);
  });

  it('takes a farther version that is old enough before the young one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [buildAffected('1.0.0'), { version: '1.1.0', hoursAgo: 3 }, { version: '1.2.0' }] },
      locked: { json: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.2.0' });
    expect(fix.youngFixes).toEqual([]);
  });

  it('waits for a young version of another package the fix needs, and names it', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
        json: [buildAffected('1.0.0'), { version: '1.1.0', hoursAgo: 3, dependencies: { bytes: '^1.0.0' } }],
        bytes: [{ version: '1.0.0', hoursAgo: 24 }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.0.0', json: '1.0.0' });
    expect(fix.youngFixes).toEqual([]);
    expect(fix.held).toMatchObject([{
      name: 'json',
      reason: {
        kind: 'too-young',
        version: '1.1.0',
        releaseAge: {
          wait: { comesOfAgeAt: '2026-06-03T00:00:00.000Z', remainingMs: 172_800_000 },
          entries: ['bytes'],
          youngVersions: [{ name: 'bytes', version: '1.0.0' }],
        },
      },
    }]);
    expect(fix.held.flatMap(listHeldFixTexts)).toEqual([
      'Stays locked, because the minimum release age keeps out 1.1.0, which no advisory reaches. An install takes it together with bytes 1.0.0, which is too young, from 2026-06-03T00:00:00.000Z, in 2 days.',
      'Add "bytes" to minimumReleaseAgeExclude in rattlebell.json.',
      'Run `bell audit --fix`.',
    ]);
  });

  it('names no wait for a young fix the ranges alone keep out', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [buildAffected('1.0.0'), { version: '2.0.0', hoursAgo: 1 }] },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '2.0.0', releaseAge: null },
      steps: [{ kind: 'command', command: 'bell add json@^2.0.0' }, auditCommand],
    }]);
  });

  it.each<{ title: string; json: SpecAgedVersion[]; held: object[]; }>([
    {
      title: 'an advisory reaches it',
      json: [buildAffected('1.0.0'), buildAffected('1.1.0', { id: 'RATTLEBELL-2026-0002', hoursAgo: 3 })],
      held: [{ reason: { kind: 'none-published' } }],
    },
    {
      title: 'it closes one of several advisories alone',
      json: [
        {
          version: '1.0.0',
          advisories: [buildSpecVersionAdvisory(), buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' })],
        },
        buildAffected('1.1.0', { id: 'RATTLEBELL-2026-0002', hoursAgo: 3 }),
      ],
      held: [{ reason: { kind: 'none-published' } }],
    },
    {
      title: 'the advisory was withdrawn',
      json: [{ version: '1.0.0' }, { version: '1.1.0', hoursAgo: 3 }],
      held: [],
    },
    {
      title: 'the registry sends no word on its advisories',
      json: [buildAffected('1.0.0'), { version: '1.1.0', hoursAgo: 3, advisories: null }],
      held: [{ reason: { kind: 'too-young', version: '1.1.0', releaseAge: { youngVersions: [{ name: 'json' }] } } }],
    },
  ])('lets no version skip the age where $title', async ({ json, held }) =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: json },
      locked: { json: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.0.0' });
    expect(fix.youngFixes).toEqual([]);
    expect(fix.held).toHaveLength(held.length);
    expect(fix.held).toMatchObject(held);
  });
});

describe('planAdvisoryFix on a package it holds', () =>
{
  it.each<{ title: string; versions: SpecAgedVersion[]; }>([
    {
      title: 'accepted with another compiler before a nearer one whose check still runs',
      versions: [{ version: '1.1.0', platform: 'pending' }, { version: '1.2.0', platform: specAcceptedElsewhere }],
    },
    {
      title: 'that is old enough before a nearer young one',
      versions: [{ version: '1.1.0', platform: 'pending', hoursAgo: 1 }, { version: '1.2.0', platform: 'pending' }],
    },
  ])('names the version $title where no graph stands', async ({ versions }) =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [buildAffected('1.0.0'), ...versions] },
      locked: { json: '1.0.0' },
      compiler: specCompiler,
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'not-accepted', version: '1.2.0', waiver: { command: 'bell add json@^1.2.0 --unsafe' } },
    }]);
  });

  it('names bell add --allow-young for a listed package that waits for its age alone', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), buildSpecUnfittingVersion('1.0.1'), { version: '1.1.0', hoursAgo: 48 }],
      },
      locked: { json: '1.0.0' },
      registry: 'https://r.test',
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.0.0' });
    expect(fix.resolved).toEqual([]);
    expect(fix.held).toEqual([{
      name: 'json',
      lockedVersion: '1.0.0',
      tookVersion: null,
      reason: {
        kind: 'too-young',
        version: '1.1.0',
        releaseAge: {
          wait: { comesOfAgeAt: '2026-06-02T00:00:00.000Z', remainingMs: 86_400_000 },
          entries: ['json'],
          youngVersions: [{
            name: 'json',
            version: '1.1.0',
            publishedAt: '2026-05-30T00:00:00.000Z',
            reason: {
              kind: 'too-young',
              comesOfAgeAt: '2026-06-02T00:00:00.000Z',
              remainingMs: 86_400_000,
              acceptanceRefusal: null,
            },
          }],
        },
      },
      steps: [
        { kind: 'command', command: 'bell add --allow-young --registry https://r.test json@^1.0.0' },
        { kind: 'command', command: 'bell audit --fix --registry https://r.test' },
      ],
    }]);
  });

  it('names the entries of minimumReleaseAgeExclude for a package below another one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
        json: [
          buildAffected('1.0.0'),
          buildSpecUnfittingVersion('1.0.1'),
          { version: '1.1.0', hoursAgo: 48, dependencies: { bytes: '^1.0.0' } },
        ],
        bytes: [{ version: '1.0.0', hoursAgo: 24 }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      name: 'json',
      reason: { kind: 'too-young', releaseAge: { wait: { remainingMs: 172_800_000 }, entries: ['bytes', 'json'] } },
      steps: [
        { kind: 'edit', text: 'Add "bytes", "json" to minimumReleaseAgeExclude in rattlebell.json.' },
        auditCommand,
      ],
    }]);
  });

  it.each<{ title: string; near: string; farther: string; kind: string; }>([
    { title: 'inside the range', near: '1.0.1', farther: '1.0.5', kind: 'too-young' },
    { title: 'outside the range', near: '2.0.1', farther: '2.0.5', kind: 'out-of-range' },
  ])('names the version $title that an install takes first, and only what that one waits for', async (example) =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [
          buildAffected('1.0.0'),
          { version: example.near, dependencies: { util: '^2.0.0', foo: '^2.0.0' } },
          { version: example.farther, dependencies: { util: '^2.0.0' } },
        ],
        util: [{ version: '2.0.0', hoursAgo: 67 }],
        foo: [{ version: '2.0.0', hoursAgo: 12 }],
      },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      name: 'json',
      reason: {
        kind: example.kind,
        version: example.farther,
        releaseAge: {
          wait: { remainingMs: 5 * 60 * 60 * 1000 },
          entries: ['util'],
          youngVersions: [{ name: 'util', version: '2.0.0' }],
        },
      },
    }]);
  });

  it.each<{ title: string; packages: FixFixture['packages']; failingName?: string; entry: string; }>([
    {
      title: 'takes a newer version that is old enough and affected',
      packages: {
        json: [
          buildAffected('1.2.0'),
          buildSpecUnfittingVersion('1.3.0'),
          { version: '1.4.2', hoursAgo: 30 },
          buildAffected('1.5.0'),
        ],
      },
      entry: 'json',
    },
    {
      title: 'keeps the locked version, above the older one without an advisory',
      packages: { json: [{ version: '1.1.5', hoursAgo: 30 }, buildAffected('1.2.0')] },
      entry: 'json',
    },
    {
      title: 'takes an affected version of the package below in place of the young one',
      packages: {
        json: [buildAffected('1.2.0'), { version: '1.4.2', dependencies: { text: '^2.0.0' } }],
        text: [buildAffected('2.0.0'), buildSpecUnfittingVersion('2.0.1'), { version: '2.1.0', hoursAgo: 30 }],
      },
      entry: 'text',
    },
    {
      title: 'fails on a document the fix does not need',
      packages: {
        json: [
          buildAffected('1.2.0'),
          buildSpecUnfittingVersion('1.3.0'),
          { version: '1.4.2', hoursAgo: 30 },
          buildAffected('1.5.0', { dependencies: { yaml: '^1.0.0' } }),
        ],
      },
      failingName: 'yaml',
      entry: 'json',
    },
  ])('names the entries for a listed package where bell add --allow-young $title', async (example) =>
  {
    const fixture: FixFixture = {
      project: { dependencies: { json: '^1.0.0' } },
      packages: example.packages,
      locked: { json: '1.2.0' },
    };

    if (example.failingName !== undefined)
    {
      fixture.failingName = example.failingName;
    }

    const fix = await plan(fixture);

    expect(fix.held).toMatchObject([{
      name: 'json',
      reason: { kind: 'too-young', releaseAge: { entries: [example.entry] } },
      steps: [
        { kind: 'edit', text: `Add "${example.entry}" to minimumReleaseAgeExclude in rattlebell.json.` },
        auditCommand,
      ],
    }]);
  });

  it.each<{ title: string; fixture: FixFixture; steps: object[]; }>([
    {
      title: 'updates a listed package before the audit',
      fixture: movedBackFixture,
      steps: [jsonEntryEdit, jsonUpdateCommand, auditCommand],
    },
    {
      title: 'updates a package below another one before the audit',
      fixture: {
        project: { dependencies: { http: '^1.0.0' } },
        packages: {
          http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
          json: [
            { version: '1.1.0' },
            buildAffected('1.2.0'),
            buildSpecUnfittingVersion('1.3.0'),
            { version: '1.4.2', hoursAgo: 30 },
          ],
        },
        locked: { http: '1.0.0', json: '1.2.0' },
      },
      steps: [jsonEntryEdit, jsonUpdateCommand, auditCommand],
    },
    {
      title: 'updates a package after a call of bell add that names it alone',
      fixture: {
        project: { dependencies: { json: '^1.0.0' } },
        packages: {
          json: [
            { version: '1.1.0' },
            buildAffected('1.2.0'),
            buildSpecUnfittingVersion('1.3.0'),
            { version: '1.4.2', hoursAgo: 30 },
          ],
        },
        locked: { json: '1.2.0' },
      },
      steps: [
        { kind: 'command', command: 'bell add --allow-young json@^1.0.0' },
        jsonUpdateCommand,
        auditCommand,
      ],
    },
    {
      title: 'updates a package after a call of bell add that names it beside the young package above it',
      fixture: {
        project: { dependencies: { http: '^1.0.0', json: '^1.0.0' } },
        packages: {
          http: [
            { version: '1.0.0', dependencies: { json: '^1.0.0', text: '^1.0.0' } },
            { version: '2.0.0', hoursAgo: 30, dependencies: { json: '^1.0.0', text: '>=1.0.0' } },
          ],
          json: [
            { version: '1.1.0' },
            buildAffected('1.2.0'),
            { version: '1.4.2', dependencies: { text: '^2.0.0' } },
          ],
          text: [{ version: '1.0.0' }, { version: '2.0.0' }],
        },
        locked: { http: '1.0.0', json: '1.2.0', text: '1.0.0' },
      },
      steps: [
        { kind: 'command', command: 'bell add --allow-young http@^2.0.0 json@^1.0.0' },
        jsonUpdateCommand,
        auditCommand,
      ],
    },
    {
      title: 'updates a package after the change of its override',
      fixture: {
        project: { dependencies: { json: '^1.0.0' }, overrides: { json: '<1.4.0' } },
        packages: { json: [{ version: '1.1.0' }, buildAffected('1.2.0'), { version: '1.4.2' }] },
        locked: { json: '1.2.0' },
      },
      steps: [
        {
          kind: 'edit',
          text:
            'Change the override of json in rattlebell.json to a range that the accepted version 1.4.2 satisfies; `bell info json` lists its versions.',
        },
        jsonUpdateCommand,
        auditCommand,
      ],
    },
  ])('$title where it moved the package to an older version', async ({ fixture, steps }) =>
  {
    const fix = await plan(fixture);

    expect(fix.held).toMatchObject([{ name: 'json', tookVersion: '1.1.0', steps: steps }]);
  });

  it('reaches the newer version of a package it moved to an older one once its steps are taken', async () =>
  {
    const project = { ...movedBackFixture.project, minimumReleaseAgeExclude: ['json'] };
    const fix = await plan(movedBackFixture);
    const updated = getSpecValue(
      await resolveDependencies({
        root: buildSpecProjectManifest('app', project),
        compiler: null,
        locals: {},
        loadDocument: buildSpecDocumentLoader(
          buildSpecDocuments({ ...specUnfittingPackages, ...movedBackFixture.packages }),
        ),
        now: SPEC_NOW,
        young: { kind: 'wait' },
        locked: fix.lockfile,
        released: new Set([toSpecName('json')]),
        registry: null,
      }),
    );

    expect(getSpecLockedVersions(updated.lockfile)).toEqual({ json: '1.5.0' });

    const fixAfterUpdate = await plan({ ...movedBackFixture, project: project, locked: { json: '1.5.0' } });

    expect(getSpecLockedVersions(fixAfterUpdate.lockfile)).toEqual({ json: '1.4.2' });
  });

  it('names the call whose entry covers the scope of the young version, also where it takes another one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { acme__json: '^1.0.0' } },
      packages: {
        acme__json: [
          buildAffected('1.0.0'),
          buildSpecUnfittingVersion('1.0.1'),
          { version: '1.1.0', hoursAgo: 48 },
          buildAffected('1.2.0', { hoursAgo: 24, dependencies: { acme__bytes: '^1.0.0' } }),
        ],
        acme__bytes: [{ version: '1.0.0', hoursAgo: 24 }],
      },
      locked: { acme__json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'too-young', version: '1.1.0', releaseAge: { entries: ['acme__json'] } },
      steps: [{ kind: 'command', command: 'bell add --allow-young @acme/json@^1.0.0' }, auditCommand],
    }]);
  });

  it('names the call that writes the entry of another package whose lock is too young and has no older version', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0', text: '^1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), { version: '1.1.0' }],
        text: [{ version: '1.0.0', hoursAgo: 1 }],
      },
      locked: { json: '1.0.0', text: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ json: '1.0.0', text: '1.0.0' });
    expect(fix.held).toMatchObject([{
      name: 'json',
      reason: { kind: 'too-young', version: '1.1.0', releaseAge: { entries: ['text'] } },
      steps: [{ kind: 'command', command: 'bell add --allow-young json@^1.0.0' }, auditCommand],
    }]);
  });

  it('names one call for a range and the age together', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), buildSpecUnfittingVersion('1.0.1'), { version: '2.0.0', hoursAgo: 1 }],
      },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '2.0.0', releaseAge: { entries: ['json'] } },
      steps: [{ kind: 'command', command: 'bell add --allow-young json@^2.0.0' }, auditCommand],
    }]);
  });

  it('names the entries before the call for a range whose newest version is old enough and affected', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [
          buildAffected('1.0.0'),
          buildSpecUnfittingVersion('1.0.1'),
          { version: '2.0.0', hoursAgo: 1 },
          buildAffected('2.1.0'),
        ],
      },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '2.0.0', releaseAge: { entries: ['json'] } },
      steps: [
        { kind: 'edit', text: 'Add "json" to minimumReleaseAgeExclude in rattlebell.json.' },
        { kind: 'command', command: 'bell add json@^2.0.0' },
        auditCommand,
      ],
    }]);
  });

  it('names the entries beside an override the project has to change by hand', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' }, overrides: { json: '1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), buildSpecUnfittingVersion('1.0.1'), { version: '1.1.0', hoursAgo: 1 }],
      },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '1.1.0', rangeChanges: [{ kind: 'override' }] },
      steps: [
        {
          kind: 'edit',
          text:
            'Change the override of json in rattlebell.json to a range that the accepted version 1.1.0 satisfies; `bell info json` lists its versions.',
        },
        { kind: 'edit', text: 'Add "json" to minimumReleaseAgeExclude in rattlebell.json.' },
        auditCommand,
      ],
    }]);
  });

  it('names the range of the package above it, whose newer version takes the fixed one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: [buildHttpVersion('1.0.0'), buildHttpVersion('2.0.0')],
        json: [buildAffected('1.0.0'), { version: '2.0.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      name: 'json',
      reason: { kind: 'out-of-range', version: '2.0.0', rangeChanges: [{ kind: 'declared' }] },
      steps: [{ kind: 'command', command: 'bell add http@^2.0.0' }, auditCommand],
    }]);
  });

  it('names edits in place of two calls that need each other', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0' }, unsafeDependencies: { json: '^1.0.0' } },
      packages: {
        http: [buildHttpVersion('1.0.0'), buildHttpVersion('2.0.0')],
        json: [buildAffected('1.0.0'), { version: '2.0.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(fix.held[0]?.steps).toEqual([
      {
        kind: 'edit',
        text:
          'Change the range of http in rattlebell.json to one that the accepted version 2.0.0 satisfies; `bell info http` lists its versions.',
      },
      {
        kind: 'edit',
        text:
          'Change the range of json in rattlebell.json to one that the accepted version 2.0.0 satisfies; `bell info json` lists its versions.',
      },
      auditCommand,
    ]);
  });

  it('names the override that stands in the way', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' }, overrides: { json: '1.0.0' } },
      packages: { json: [buildAffected('1.0.0'), { version: '1.1.0' }] },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '1.1.0', rangeChanges: [{ kind: 'override' }] },
      steps: [
        {
          kind: 'edit',
          text:
            'Change the override of json in rattlebell.json to a range that the accepted version 1.1.0 satisfies; `bell info json` lists its versions.',
        },
        auditCommand,
      ],
    }]);
  });

  it('names a new override where the range of a waived package keeps the fixed version out', async () =>
  {
    const fix = await plan({
      project: { unsafeDependencies: { http: '^1.0.0' } },
      packages: {
        http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
        json: [buildAffected('1.0.0'), { version: '2.0.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '2.0.0', rangeChanges: [{ kind: 'override' }] },
      steps: [
        {
          kind: 'edit',
          text:
            'Add "json": "^2.0.0" to overrides in rattlebell.json, which then holds in place of every range on json.',
        },
        auditCommand,
      ],
    }]);
  });

  it('names the range of a path dependency', async () =>
  {
    const fix = await plan({
      project: { dependencies: { helper: { path: '../helper' } } },
      packages: { json: [buildAffected('1.0.0'), { version: '2.0.0' }] },
      locked: { json: '1.0.0' },
      locals: { helper: { json: '^1.0.0' } },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', version: '2.0.0' },
      steps: [
        {
          kind: 'edit',
          text:
            'Change the range of json in the rattlebell.json of the path dependency helper to one that the accepted version 2.0.0 satisfies; `bell info json` lists its versions.',
        },
        auditCommand,
      ],
    }]);
  });

  it('names a release before a nearer prerelease outside the range, and the prerelease where nothing else is left', async () =>
  {
    const prerelease = { version: '2.0.0-rc.1' };
    const buildFixture = (versions: SpecAgedVersion[]): FixFixture =>
    {
      return {
        project: { dependencies: { json: '^1.0.0' } },
        packages: { json: [buildAffected('1.0.0'), ...versions] },
        locked: { json: '1.0.0' },
      };
    };

    const withRelease = await plan(buildFixture([prerelease, { version: '2.0.0' }]));
    const withoutRelease = await plan(buildFixture([prerelease]));

    expect(withRelease.held).toMatchObject([{ reason: { kind: 'out-of-range', version: '2.0.0' } }]);
    expect(withoutRelease.held).toMatchObject([{ reason: { kind: 'out-of-range', version: '2.0.0-rc.1' } }]);
  });

  it('keeps the locked prerelease of a package above it in place', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '1.0.0-rc.1', json: '^1.0.0' } },
      packages: {
        http: [{ version: '1.0.0-rc.1', dependencies: { json: '>=1.0.0' } }, { version: '1.0.0' }],
        json: [buildAffected('1.0.0'), { version: '2.0.0' }],
      },
      locked: { http: '1.0.0-rc.1', json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'out-of-range', rangeChanges: [{ accepted: { name: 'json', version: '2.0.0' } }] },
      steps: [{ kind: 'command', command: 'bell add json@^2.0.0' }, auditCommand],
    }]);
  });

  it('names the package of the registry whose range keeps every fixed version out', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: [buildHttpVersion('1.0.0')],
        json: [buildAffected('1.0.0'), { version: '2.0.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: {
        kind: 'kept-out',
        version: '2.0.0',
        requirements: [{ range: '^1.0.0', requester: { kind: 'registry', name: 'http', version: '1.0.0' } }],
      },
      steps: [
        {
          kind: 'edit',
          text:
            'Depend on another version of http, whose range on json the accepted version 2.0.0 satisfies, or ask its maintainers to publish one.',
        },
        auditCommand,
      ],
    }]);
  });

  it('says that no versions fit together where the platform accepted the package above it with the locked one alone', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: [buildHttpVersion('1.0.0')],
        json: [buildAffected('1.0.0'), { version: '1.1.0' }],
      },
      locked: { http: '1.0.0', json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'no-graph', version: '1.1.0', hasGivenUp: false },
      steps: [],
    }]);
  });

  it('names the yanked versions, for which no step helps', async () =>
  {
    const yank = { message: 'Broken.', yankedAt: '2026-05-20T00:00:00.000Z' };
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), { version: '1.1.0', yank: yank }, { version: '1.2.0', yank: yank }],
      },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{ reason: { kind: 'yanked', versions: ['1.2.0', '1.1.0'] }, steps: [] }]);
  });

  it('says that an advisory reaches every published version', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [buildAffected('1.0.0'), buildAffected('1.1.0'), { version: '1.2.0', state: 'unpublished' }],
      },
      locked: { json: '1.0.0' },
    });

    expect(fix.held).toMatchObject([{ reason: { kind: 'none-published' }, steps: [] }]);
  });

  it('says of the only version without an advisory that it is an older one', async () =>
  {
    const fix = await plan({
      project: { dependencies: { json: '^2.0.0' } },
      packages: { json: [{ version: '1.5.0' }, buildAffected('2.0.0')] },
      locked: { json: '2.0.0' },
    });

    expect(fix.held).toMatchObject([{ tookVersion: null, reason: { kind: 'out-of-range', version: '1.5.0' } }]);
    expect(fix.held.flatMap(listHeldFixTexts)).toEqual([
      'Stays locked, because the ranges of the dependencies keep out 1.5.0, an older version no advisory reaches.',
      'Run `bell add json@^1.5.0`.',
      'Run `bell audit --fix`.',
    ]);
  });

  it.each<{
    title: string;
    project: SpecProjectManifestFields;
    versions: SpecAgedVersion[];
    lockedVersion?: string;
    waivedVersion: string;
    command: string;
  }>([
    {
      title: 'a caret range on the nearest version',
      project: { dependencies: { json: '^1.0.0' } },
      versions: [
        buildAffected('1.0.0'),
        { version: '1.1.0', platform: 'pending' },
        { version: '1.2.0', platform: 'pending' },
      ],
      waivedVersion: '1.1.0',
      command: 'bell add json@^1.1.0 --unsafe',
    },
    {
      title: 'the exact version where the caret range admits an affected one',
      project: { dependencies: { json: '^1.0.0' } },
      versions: [buildAffected('1.0.0'), { version: '1.1.0', platform: 'pending' }, buildAffected('1.2.0')],
      waivedVersion: '1.1.0',
      command: 'bell add json@1.1.0 --unsafe',
    },
    {
      title: 'the exact version of a failed proof where nothing else is left',
      project: { dependencies: { json: '^1.0.0' } },
      versions: [
        buildAffected('1.0.0'),
        { version: '1.1.0', platform: 'refused' },
        { version: '1.2.0', platform: 'refused' },
      ],
      waivedVersion: '1.1.0',
      command: 'bell add json@1.1.0 --allow-failed-proof',
    },
    {
      title: 'a farther version that --unsafe takes before one whose proof failed',
      project: { dependencies: { json: '^1.0.0' } },
      versions: [
        buildAffected('1.0.0'),
        { version: '1.1.0', platform: 'refused' },
        { version: '1.2.0', platform: 'uncheckable' },
      ],
      waivedVersion: '1.2.0',
      command: 'bell add json@^1.2.0 --unsafe',
    },
    {
      title: '--allow-young for a version that is too young as well',
      project: { dependencies: { json: '^1.0.0' } },
      versions: [buildAffected('1.0.0'), { version: '1.1.0', platform: 'pending', hoursAgo: 1 }],
      waivedVersion: '1.1.0',
      command: 'bell add --allow-young json@^1.1.0 --unsafe',
    },
    {
      title: 'a version outside the range of the project, which the call replaces',
      project: { dependencies: { json: '^1.0.0' } },
      versions: [buildAffected('1.0.0'), { version: '2.0.0', platform: 'pending' }],
      waivedVersion: '2.0.0',
      command: 'bell add json@^2.0.0 --unsafe',
    },
    {
      title: 'an older version where no newer one is left',
      project: { dependencies: { json: '^2.0.0' } },
      versions: [{ version: '1.5.0', platform: 'pending' }, buildAffected('2.0.0')],
      lockedVersion: '2.0.0',
      waivedVersion: '1.5.0',
      command: 'bell add json@^1.5.0 --unsafe',
    },
  ])('waives $title', async ({ project, versions, lockedVersion = '1.0.0', waivedVersion, command }) =>
  {
    const fix = await plan({ project: project, packages: { json: versions }, locked: { json: lockedVersion } });

    expect(fix.held).toMatchObject([{
      reason: { kind: 'not-accepted', version: waivedVersion, waiver: { command: command }, requirements: [] },
      steps: [],
    }]);
  });

  it('names what keeps a version out beside the platform: the range of another package, and an override', async () =>
  {
    const json = [buildAffected('1.0.0'), { version: '2.0.0', platform: 'pending' as const }];
    const belowHttp = await plan({
      project: { dependencies: { http: '^1.0.0', json: '^1.0.0' } },
      packages: { http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }], json: json },
      locked: { http: '1.0.0', json: '1.0.0' },
    });
    const overridden = await plan({
      project: { dependencies: { json: '>=1.0.0' }, overrides: { json: '^1.0.0' } },
      packages: { json: json },
      locked: { json: '1.0.0' },
    });

    expect(belowHttp.held).toMatchObject([{
      reason: { kind: 'not-accepted', requirements: [{ requester: { kind: 'registry', name: 'http' } }] },
    }]);
    expect(overridden.held).toMatchObject([{
      reason: { kind: 'not-accepted', requirements: [{ range: '^1.0.0', overriddenRange: '>=1.0.0' }] },
    }]);
  });

  it('gives up on a package that is too hard to search, and leaves the others their fix', async () =>
  {
    const fix = await plan({
      project: { dependencies: { http: '^1.0.0', json: '^1.0.0', yaml: '^1.0.0' } },
      packages: {
        http: [buildAffected('1.0.0', { severity: 'low' }), { version: '1.1.0' }],
        json: [
          buildAffected('1.0.0', { severity: 'critical' }),
          { version: '1.1.0', dependencies: buildContradictingRootRanges(13) },
        ],
        yaml: [
          buildAffected('1.0.0', { severity: 'low' }),
          buildSpecUnfittingVersion('1.0.1'),
          { version: '1.1.0', hoursAgo: 1 },
        ],
        ...contradictingPackages,
      },
      locked: { http: '1.0.0', json: '1.0.0', yaml: '1.0.0' },
    });

    expect(getSpecLockedVersions(fix.lockfile)).toEqual({ http: '1.1.0', json: '1.0.0', yaml: '1.0.0' });
    expect(fix.held).toMatchObject([
      { name: 'json', reason: { kind: 'no-graph', version: '1.1.0', hasGivenUp: true }, steps: [] },
      { name: 'yaml', reason: { kind: 'too-young', version: '1.1.0' } },
    ]);
  });
});
