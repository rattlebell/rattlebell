import type { PlatformCheck } from '@rattlebell/contract/platform-checks';

import { manifestSchema } from '@rattlebell/contract/manifest';
import { platformCheckSchema } from '@rattlebell/contract/platform-checks';
import { isVersionSatisfying, rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildCheckProjectFiles, findCheckProjectRootName } from './check-project.ts';

const buildSpecCheck = (params: {
  name: string;
  dependencies: Record<string, string>;
}): PlatformCheck =>
{
  return platformCheckSchema.parse({
    name: params.name,
    version: '1.4.0-beta.2',
    rattle: 'a'.repeat(40),
    dependencies: params.dependencies,
    queuedAt: '2026-12-20T10:00:00.000Z',
    state: 'pending',
  });
};

const check = buildSpecCheck({ name: 'acme__parser', dependencies: { core_text: '2.0.1', acme__lexer: '0.3.0' } });

const findProjectFileText = (projectCheck: PlatformCheck, relativePath: string): string =>
{
  const file = buildCheckProjectFiles({ check: projectCheck, rootName: findCheckProjectRootName(projectCheck) })
    .find((candidate) => candidate.relativePath === relativePath);

  if (file === undefined)
  {
    throw new Error(`The project holds no file ${relativePath}.`);
  }

  return file.text;
};

describe('findCheckProjectRootName', () =>
{
  it.each<{ title: string; name: string; dependencies: Record<string, string>; rootName: string; }>([
    { title: 'no package holds it', name: 'acme__parser', dependencies: {}, rootName: 'platform_check_root' },
    {
      title: 'the checked name is platform_check_root',
      name: 'platform_check_root',
      dependencies: {},
      rootName: 'platform_check_root_1',
    },
    {
      title: 'dependencies hold platform_check_root and platform_check_root_1',
      name: 'acme__parser',
      dependencies: { platform_check_root: '1.0.0', platform_check_root_1: '1.0.0' },
      rootName: 'platform_check_root_2',
    },
  ])('picks $rootName when $title', (testCase) =>
  {
    const rootName = findCheckProjectRootName(
      buildSpecCheck({ name: testCase.name, dependencies: testCase.dependencies }),
    );

    expect(rootName).toBe(testCase.rootName);
  });
});

describe('buildCheckProjectFiles', () =>
{
  it('builds rattlebell.json and an empty src/lib.rt', () =>
  {
    const files = buildCheckProjectFiles({ check: check, rootName: findCheckProjectRootName(check) });

    expect(files.map((file) => file.relativePath)).toEqual(['rattlebell.json', 'src/lib.rt']);
    expect(findProjectFileText(check, 'src/lib.rt')).toBe('');
  });

  it('writes a private manifest of the toolchain of the check with every package as an unsafe dependency', () =>
  {
    const manifest = manifestSchema.parse(JSON.parse(findProjectFileText(check, 'rattlebell.json')));

    expect(manifest.name).toBe('platform_check_root');
    expect(manifest.private).toBe(true);
    expect(manifest.rattle).toBe(check.rattle);
    expect(manifest.minimumReleaseAgeHours).toBe(0);
    expect(manifest.dependencies).toEqual({});
    expect(manifest.overrides).toEqual({});
    expect(manifest.unsafeDependencies).toEqual({
      acme__parser: '1.4.0-beta.2',
      core_text: '2.0.1',
      acme__lexer: '0.3.0',
    });
  });

  it('names the project after no package of a check named platform_check_root', () =>
  {
    const rootNamedCheck = buildSpecCheck({ name: 'platform_check_root', dependencies: {} });
    const manifest = manifestSchema.parse(JSON.parse(findProjectFileText(rootNamedCheck, 'rattlebell.json')));

    expect(manifest.name).toBe('platform_check_root_1');
    expect(manifest.unsafeDependencies).toEqual({ platform_check_root: '1.4.0-beta.2' });
  });

  it.each([
    { version: '1.4.0-beta.2', neighbours: ['1.4.0-beta.3', '1.4.0', '1.3.9'] },
    { version: '2.0.1', neighbours: ['2.0.0', '2.0.2', '2.1.0'] },
  ])('spells $version as a range that only it satisfies', (testCase) =>
  {
    const range = rangeSchema.parse(testCase.version);

    expect(isVersionSatisfying(versionSchema.parse(testCase.version), range)).toBe(true);

    for (const neighbour of testCase.neighbours)
    {
      expect(isVersionSatisfying(versionSchema.parse(neighbour), range)).toBe(false);
    }
  });
});
