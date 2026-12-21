import { describe, expect, it } from 'vitest';

import type {
  BundledPackage,
  PinnedNotice,
  ThirdPartyNotices,
  ThirdPartyNoticesFailure,
} from './third-party-notices.ts';

import {
  buildThirdPartyNotices,
  findPackageNameInPath,
  formatThirdPartyNoticesFailure,
} from './third-party-notices.ts';

const buildSpecPackage = (params: Partial<BundledPackage> & { name: string; }): BundledPackage =>
{
  return {
    name: params.name,
    version: params.version ?? '1.0.0',
    license: params.license === undefined ? 'MIT' : params.license,
    dependencyNames: params.dependencyNames ?? [],
    licenseFileTexts: params.licenseFileTexts ?? [`The licence of ${params.name}.\n`],
  };
};

const noPinnedNotices: Record<string, PinnedNotice> = {};

const buildSpecNotices = (params: {
  packages: BundledPackage[];
  pinnedNotices?: Record<string, PinnedNotice>;
  codelessDependencies?: Record<string, string>;
}): ThirdPartyNotices =>
{
  return buildThirdPartyNotices({
    bundleName: 'app.mjs',
    packages: params.packages,
    pinnedNotices: params.pinnedNotices ?? noPinnedNotices,
    codelessDependencies: params.codelessDependencies ?? {},
  });
};

describe('findPackageNameInPath', () =>
{
  it.each<{ path: string; name: string | null; }>([
    { path: '../../node_modules/.pnpm/zod@4.5.4/node_modules/zod/v4/index.js', name: 'zod' },
    { path: '../../node_modules/@isaacs/fs-minipass/src/index.ts', name: '@isaacs/fs-minipass' },
    { path: '/a/node_modules/tar/node_modules/minipass/dist/index.js', name: 'minipass' },
    { path: '../../packages/contract/src/versions.ts', name: null },
    { path: 'src/main.ts', name: null },
  ])('finds $name in $path', (testCase) =>
  {
    expect(findPackageNameInPath(testCase.path)).toBe(testCase.name);
  });
});

describe('buildThirdPartyNotices', () =>
{
  it('names the bundle, then lists each package sorted by name with its licence and the text of its licence file', () =>
  {
    const notices = buildSpecNotices({
      packages: [buildSpecPackage({ name: 'zod' }), buildSpecPackage({ name: 'tar', license: 'BlueOak-1.0.0' })],
    });

    expect(notices.isBuilt).toBe(true);
    expect(notices.isBuilt && notices.text).toMatch(/^The bundle app\.mjs holds code of the packages below\./);
    expect(notices.isBuilt && notices.text).toMatch(
      /tar@1\.0\.0\nLicense: BlueOak-1\.0\.0\n\nThe licence of tar\.\n\n-+\n\nzod@1\.0\.0\nLicense: MIT\n\nThe licence of zod\.\n$/,
    );
  });

  it('takes the pinned notice of a package without a licence file', () =>
  {
    const notices = buildSpecNotices({
      packages: [buildSpecPackage({ name: 'spdx-license-ids', license: 'CC0-1.0', licenseFileTexts: [] })],
      pinnedNotices: { 'spdx-license-ids': { license: 'CC0-1.0', text: 'Public domain.' } },
    });

    expect(notices.isBuilt && notices.text).toMatch(
      /spdx-license-ids@1\.0\.0\nLicense: CC0-1\.0\n\nPublic domain\.\n$/,
    );
  });

  it.each<
    {
      name: string;
      packages: BundledPackage[];
      pinnedNotices: Record<string, PinnedNotice>;
      failure: ThirdPartyNoticesFailure;
    }
  >([
    {
      name: 'a package without licence file and pinned notice',
      packages: [buildSpecPackage({ name: 'spdx-exceptions', licenseFileTexts: [] })],
      pinnedNotices: noPinnedNotices,
      failure: { reason: 'notice-missing', packageId: 'spdx-exceptions@1.0.0' },
    },
    {
      name: 'a pinned notice written for another licence',
      packages: [buildSpecPackage({ name: 'spdx-exceptions', license: 'CC-BY-4.0', licenseFileTexts: [] })],
      pinnedNotices: { 'spdx-exceptions': { license: 'CC-BY-3.0', text: 'Attribution.' } },
      failure: {
        reason: 'pinned-license-mismatch',
        packageId: 'spdx-exceptions@1.0.0',
        license: 'CC-BY-4.0',
        pinnedLicense: 'CC-BY-3.0',
      },
    },
    {
      name: 'a package without a licence as a string',
      packages: [buildSpecPackage({ name: 'zod', license: null })],
      pinnedNotices: noPinnedNotices,
      failure: { reason: 'license-unreadable', packageId: 'zod@1.0.0' },
    },
    {
      name: 'a declared dependency the bundle does not show',
      packages: [buildSpecPackage({ name: 'tar', dependencyNames: ['minipass'] })],
      pinnedNotices: noPinnedNotices,
      failure: { reason: 'dependency-not-bundled', packageId: 'tar@1.0.0', dependencyName: 'minipass' },
    },
  ])('refuses $name', (testCase) =>
  {
    expect(buildSpecNotices({ packages: testCase.packages, pinnedNotices: testCase.pinnedNotices }))
      .toEqual({ isBuilt: false, failures: [testCase.failure] });
  });

  it('accepts a declared dependency the bundle holds', () =>
  {
    const notices = buildSpecNotices({
      packages: [
        buildSpecPackage({ name: 'tar', dependencyNames: ['minipass'] }),
        buildSpecPackage({ name: 'minipass' }),
      ],
    });

    expect(notices.isBuilt).toBe(true);
  });

  it('accepts a declared dependency it names as codeless, and still refuses every other one', () =>
  {
    const notices = buildSpecNotices({
      packages: [buildSpecPackage({ name: 'client', dependencyNames: ['types', 'minipass'] })],
      codelessDependencies: { types: 'It holds types alone.' },
    });

    expect(notices).toEqual({
      isBuilt: false,
      failures: [{ reason: 'dependency-not-bundled', packageId: 'client@1.0.0', dependencyName: 'minipass' }],
    });
  });
});

describe('formatThirdPartyNoticesFailure', () =>
{
  it('names the package and the missing notice', () =>
  {
    expect(formatThirdPartyNoticesFailure({ reason: 'notice-missing', packageId: 'spdx-exceptions@2.5.0' })).toBe(
      'spdx-exceptions@2.5.0 ships no licence file, and packages/release/src/pinned-notices.ts pins no notice for it.',
    );
  });
});
