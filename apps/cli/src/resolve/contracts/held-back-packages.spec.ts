import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, VersionAdvisory } from '@rattlebell/contract/package-document';
import type { RangeRequirement } from '@rattlebell/resolver/search';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import {
  buildSpecAcceptedCheck,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecVersionAdvisory,
} from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { HeldBackPackage, HeldBackPackageToTake, ResolvedGraph } from './held-back-packages.ts';

import {
  buildLockedRegistryPackage,
  buildSpecLockfile,
  toSpecName,
  toSpecVersion,
} from '../../testing/dependency-commands.ts';
import {
  buildSpecLostClause,
  buildSpecReviewedPackage,
  buildSpecUncomparedPackage,
} from './contract-review.fixtures.ts';
import { listHeldBackPackages } from './held-back-packages.ts';

type SpecGraphPackage = {
  version: string;
  // The ranges it asks for.
  asks?: Record<string, string>;
  // The combinations the platform accepted it with; any, where left out.
  acceptedWith?: Record<string, string>[];
  advisories?: VersionAdvisory[];
};

type SpecGraph = Record<string, SpecGraphPackage>;

const buildGraph = (packages: SpecGraph): ResolvedGraph =>
{
  return {
    lockfile: buildSpecLockfile(Object.fromEntries(
      Object.entries(packages).map(([name, { version, asks }]) =>
      {
        return [name, buildLockedRegistryPackage(name, version, Object.keys(asks ?? {}))];
      }),
    )),
    requirements: Object.entries(packages).flatMap(([requester, { version, asks }]) =>
    {
      return Object.entries(asks ?? {}).map(([name, range]): RangeRequirement =>
      {
        return {
          name: toSpecName(name),
          range: rangeSchema.parse(range),
          overriddenRange: null,
          requester: { kind: 'registry', name: toSpecName(requester), version: toSpecVersion(version) },
        };
      });
    }),
  };
};

// The document of each package of the graphs, which lists the versions they hold.
const buildDocuments = (graphs: SpecGraph[]): Map<PackageName, PackageDocument> =>
{
  const names = new Set(graphs.flatMap((graph) => Object.keys(graph)));

  return new Map([...names].map((name) =>
  {
    const held = new Map(graphs.flatMap((graph) =>
    {
      const entry = graph[name];

      return entry === undefined ? [] : [[entry.version, entry] as const];
    }));
    const versions = [...held.values()].map(({ version, asks = {}, acceptedWith = [{}], advisories = [] }) =>
    {
      return buildSpecPackageVersion({
        name: name,
        version: version,
        dependencies: asks,
        platform: [buildSpecAcceptedCheck(acceptedWith)],
        advisories: advisories,
      });
    });

    return [toSpecName(name), buildSpecPackageDocumentFromVersions({ name: name, versions: versions })];
  }));
};

const buildWeaker = (name: string, version: string): HeldBackPackage['causes'][number] =>
{
  return buildSpecReviewedPackage(
    { name: name, previousVersion: '1.0.0', version: version },
    [buildSpecLostClause(`${name}::parse`)],
  );
};

type SpecHeldBack = HeldBackPackageToTake['heldBack'] & Pick<HeldBackPackageToTake, 'callsToTry'>;

const listHeldBack = (params: {
  // The plan, which moves nothing.
  plan: SpecGraph;
  unrestricted: SpecGraph;
  leftOut: HeldBackPackage['causes'];
  // The names of unsafeDependencies in the manifest.
  waivedNames?: string[];
}): SpecHeldBack[] =>
{
  const plan = buildGraph(params.plan);
  const waivedEntries = (params.waivedNames ?? []).map((name): [string, string] => [name, '*']);

  return listHeldBackPackages({
    previous: plan.lockfile,
    unrestricted: buildGraph(params.unrestricted),
    plan: plan,
    root: buildSpecProjectManifest('app', { unsafeDependencies: Object.fromEntries(waivedEntries) }),
    leftOut: params.leftOut,
    documents: buildDocuments([params.plan, params.unrestricted]),
  }).map(({ heldBack, callsToTry }) => ({ ...heldBack, callsToTry: callsToTry }));
};

const findHeldBack = (heldBack: SpecHeldBack[], name: string): SpecHeldBack | undefined =>
{
  return heldBack.find((held) => held.name === name);
};

describe('listHeldBackPackages', () =>
{
  it('finds a cause behind a package between, and names no package whose range admits the version', () =>
  {
    const json = buildWeaker('json', '1.1.0');
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { codec: '^1.0.0', log: '^1.0.0' } },
        codec: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0' },
        log: { version: '1.0.0', asks: { json: '^1.0.0' } },
      },
      unrestricted: {
        http: { version: '1.1.0', asks: { codec: '^1.1.0', log: '^1.0.0' } },
        codec: { version: '1.1.0', asks: { json: '^1.1.0' } },
        json: { version: '1.1.0' },
        log: { version: '1.0.0', asks: { json: '^1.0.0' } },
      },
      leftOut: [json],
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({
      causes: [json],
      callsToTry: [['http', 'codec', 'json'], null],
    });
    expect(findHeldBack(heldBack, 'json')).toMatchObject({
      causes: [json],
      callsToTry: [['json'], ['json', 'codec', 'log', 'http']],
    });
    expect(findHeldBack(heldBack, 'log')).toBeUndefined();
  });

  it('names the dependents of a package the update would drop, since they have to stop asking for it', () =>
  {
    const http = buildWeaker('http', '2.0.0');
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { legacy: '^1.0.0' } },
        legacy: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0' },
      },
      unrestricted: { http: { version: '2.0.0' }, json: { version: '2.0.0' } },
      leftOut: [http],
    });

    expect(findHeldBack(heldBack, 'json')).toMatchObject({
      causes: [http],
      callsToTry: [['json', 'legacy', 'http']],
    });
    expect(findHeldBack(heldBack, 'legacy')).toBeUndefined();
  });

  it('tries what has to move, then what depends on the package too, then every package', () =>
  {
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0' },
        web: { version: '1.0.0', asks: { http: '^1.0.0' } },
        yaml: { version: '1.0.0' },
      },
      unrestricted: {
        http: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.1.0' },
        // The plan lacks it, so no call may name it.
        toml: { version: '1.0.0', asks: { json: '^1.0.0' } },
        web: { version: '1.0.0', asks: { http: '^1.0.0' } },
        yaml: { version: '1.0.0' },
      },
      leftOut: [buildWeaker('json', '1.1.0')],
    });

    expect(findHeldBack(heldBack, 'json')?.callsToTry).toEqual([['json'], ['json', 'http', 'web'], null]);
  });

  it('follows a package the plan lacks, and leaves it out of the calls', () =>
  {
    const json = buildWeaker('json', '1.1.0');
    const heldBack = listHeldBack({
      plan: { http: { version: '1.0.0' }, json: { version: '1.0.0' } },
      unrestricted: {
        http: { version: '1.1.0', asks: { codec: '^1.0.0' } },
        codec: { version: '1.0.0', asks: { json: '^1.1.0' } },
        json: { version: '1.1.0' },
      },
      leftOut: [json],
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({ causes: [json], callsToTry: [['http', 'json']] });
  });

  it('names its own version first, then the left-out ones below it, newest first', () =>
  {
    const [newest, middle, lowest] = ['1.3.0', '1.2.0', '1.1.0'].map((version) => buildWeaker('json', version));

    if (newest === undefined || middle === undefined || lowest === undefined)
    {
      throw new Error('The spec builds three versions.');
    }

    const heldBack = listHeldBack({
      plan: { json: { version: '1.0.0' } },
      unrestricted: { json: { version: '1.3.0' } },
      leftOut: [lowest, buildWeaker('yaml', '1.2.0'), newest, middle],
    });

    expect(heldBack).toMatchObject([{ causes: [newest, middle, lowest] }]);
    expect(heldBack[0]?.causes).toHaveLength(3);
  });

  it('takes the entry of a locked version without contracts for every other version', () =>
  {
    const missing = buildSpecUncomparedPackage(
      { name: 'json', previousVersion: '1.0.0', version: '1.1.0' },
      { versionWithoutContracts: toSpecVersion('1.0.0') },
    );
    const heldBack = listHeldBack({
      plan: { json: { version: '1.0.0' } },
      unrestricted: { json: { version: '1.3.0' } },
      leftOut: [buildWeaker('yaml', '1.1.0'), missing],
    });

    expect(heldBack.map(({ causes }) => causes)).toEqual([[missing]]);
  });

  it('names a package kept from an older version of its own, and none that only stays with it', () =>
  {
    const json: HeldBackPackage['causes'][number] = {
      ...buildWeaker('json', '1.1.0'),
      previousVersion: toSpecVersion('1.2.0'),
    };
    const heldBack = listHeldBack({
      plan: { codec: { version: '1.2.0' }, json: { version: '1.2.0', asks: { codec: '^1.2.0' } } },
      unrestricted: { codec: { version: '1.1.0' }, json: { version: '1.1.0', asks: { codec: '~1.1.0' } } },
      leftOut: [json],
    });

    expect(heldBack).toMatchObject([
      { name: 'json', tookVersion: '1.2.0', heldBackVersion: '1.1.0', causes: [json] },
    ]);
  });

  it('names every version left out, and its package in the first call, where nothing tells the cause', () =>
  {
    const leftOut: HeldBackPackage['causes'] = [buildWeaker('json', '1.1.0'), buildWeaker('yaml', '1.1.0')];
    const heldBack = listHeldBack({
      plan: { http: { version: '1.0.0' }, json: { version: '1.0.0' }, yaml: { version: '1.0.0' } },
      unrestricted: { http: { version: '1.1.0' }, json: { version: '1.1.0' }, yaml: { version: '1.1.0' } },
      leftOut: leftOut,
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({
      causes: leftOut,
      isCauseKnown: false,
      callsToTry: [['http', 'json', 'yaml']],
    });
    expect(findHeldBack(heldBack, 'json')).toMatchObject({ isCauseKnown: true, callsToTry: [['json'], null] });
  });
});

describe('listHeldBackPackages with accepted combinations', () =>
{
  const codec = buildWeaker('codec', '1.1.0');
  const json = buildWeaker('json', '1.1.0');

  it('names the package the platform accepted the version with, and no other one left out', () =>
  {
    const heldBack = listHeldBack({
      plan: {
        codec: { version: '1.0.0' },
        http: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0' },
      },
      unrestricted: {
        codec: { version: '1.1.0' },
        http: { version: '1.1.0', asks: { json: '^1.0.0' }, acceptedWith: [{ json: '1.1.0' }] },
        json: { version: '1.1.0' },
      },
      leftOut: [codec, json],
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({
      causes: [json],
      isCauseKnown: true,
      callsToTry: [['http', 'json'], null],
    });
    expect(findHeldBack(heldBack, 'http')?.causes).toHaveLength(1);
    expect(findHeldBack(heldBack, 'json')?.callsToTry).toEqual([['json'], ['json', 'http'], null]);
  });

  it('names a package of the plan that the platform accepted only with the older version', () =>
  {
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { json: '>=1.0.0' }, acceptedWith: [{ json: '1.0.0' }] },
        json: { version: '1.0.0' },
      },
      unrestricted: {
        http: { version: '1.1.0', asks: { json: '>=1.0.0' }, acceptedWith: [{ json: '1.1.0' }] },
        json: { version: '1.1.0' },
      },
      leftOut: [json],
    });

    expect(findHeldBack(heldBack, 'json')?.callsToTry).toEqual([['json', 'http']]);
    expect(findHeldBack(heldBack, 'http')?.callsToTry).toEqual([['http', 'json']]);
  });

  it('names what has to move beside the version for a package above both to stay accepted', () =>
  {
    const asks = { json: '^1.0.0', codec: '^1.0.0' };
    const acceptedWith = [{ json: '1.0.0', codec: '1.0.0' }, { json: '1.1.0', codec: '1.1.0' }];
    const heldBack = listHeldBack({
      plan: {
        codec: { version: '1.0.0' },
        http: { version: '1.0.0', asks: asks, acceptedWith: acceptedWith },
        json: { version: '1.0.0' },
      },
      unrestricted: {
        codec: { version: '1.1.0' },
        http: { version: '1.0.0', asks: asks, acceptedWith: acceptedWith },
        json: { version: '1.1.0' },
      },
      leftOut: [codec],
    });

    expect(heldBack).toMatchObject([
      { name: 'codec', causes: [codec], callsToTry: [['codec', 'json'], ['codec', 'json', 'http']] },
      {
        name: 'json',
        causes: [codec],
        isCauseKnown: true,
        callsToTry: [['json', 'codec'], ['json', 'codec', 'http']],
      },
    ]);
  });

  it('follows no combination of a package the manifest waives', () =>
  {
    const heldBack = listHeldBack({
      plan: { http: { version: '1.0.0' }, json: { version: '1.0.0' } },
      unrestricted: {
        http: { version: '1.1.0', asks: { json: '^1.0.0' }, acceptedWith: [{ json: '1.1.0' }] },
        json: { version: '1.1.0' },
      },
      leftOut: [json],
      waivedNames: ['http'],
    });

    expect(findHeldBack(heldBack, 'http')).toMatchObject({ causes: [json], isCauseKnown: false });
  });
});

describe('listHeldBackPackages with advisories', () =>
{
  const advisory = buildSpecVersionAdvisory();

  it('names one of a package the version held back drops', () =>
  {
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0', advisories: [advisory] },
      },
      unrestricted: { http: { version: '2.0.0' } },
      leftOut: [buildWeaker('http', '2.0.0')],
    });

    expect(heldBack).toMatchObject([
      { name: 'http', fixedAdvisories: [{ name: 'json', version: '1.0.0', advisory: advisory }] },
    ]);
  });

  it('names one of a package that only follows the version held back to an older one', () =>
  {
    const heldBack = listHeldBack({
      plan: {
        codec: { version: '1.2.0', advisories: [advisory] },
        json: { version: '1.2.0', asks: { codec: '^1.2.0' } },
      },
      unrestricted: { codec: { version: '1.1.0' }, json: { version: '1.1.0', asks: { codec: '~1.1.0' } } },
      leftOut: [{ ...buildWeaker('json', '1.1.0'), previousVersion: toSpecVersion('1.2.0') }],
    });

    expect(heldBack).toMatchObject([
      { name: 'json', fixedAdvisories: [{ name: 'codec', version: '1.2.0', advisory: advisory }] },
    ]);
  });

  it('names one at the entry of its own package alone, and none that reaches the version held back too', () =>
  {
    const remaining = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' });
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0', asks: { json: '^1.0.0' } },
        json: { version: '1.0.0', advisories: [advisory, remaining] },
      },
      unrestricted: {
        http: { version: '1.1.0', asks: { json: '^1.1.0' } },
        json: { version: '1.1.0', advisories: [remaining] },
      },
      leftOut: [buildWeaker('json', '1.1.0')],
    });

    expect(findHeldBack(heldBack, 'json')?.fixedAdvisories).toEqual([
      { name: 'json', version: '1.0.0', advisory: advisory },
    ]);
    expect(findHeldBack(heldBack, 'http')?.fixedAdvisories).toEqual([]);
  });

  it('names one at every entry where nothing ties its package to one of them', () =>
  {
    const heldBack = listHeldBack({
      plan: {
        http: { version: '1.0.0' },
        json: { version: '1.0.0' },
        yaml: { version: '1.0.0', advisories: [advisory] },
      },
      unrestricted: { http: { version: '1.1.0' }, json: { version: '1.1.0' } },
      leftOut: [buildWeaker('http', '1.1.0'), buildWeaker('json', '1.1.0')],
    });

    const fixedAdvisories = [{ name: 'yaml', version: '1.0.0', advisory: advisory }];

    expect(heldBack).toMatchObject([
      { name: 'http', fixedAdvisories: fixedAdvisories },
      { name: 'json', fixedAdvisories: fixedAdvisories },
    ]);
  });
});
