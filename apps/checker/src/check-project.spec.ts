import { manifestSchema } from '@rattlebell/contract/manifest';
import { platformCheckSchema } from '@rattlebell/contract/platform-checks';
import { isVersionSatisfying, rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildCheckProjectFiles, CHECK_PROJECT_ROOT_NAME } from './check-project.ts';

const check = platformCheckSchema.parse({
  name: 'acme__parser',
  version: '1.4.0-beta.2',
  rattle: 'a'.repeat(40),
  dependencies: { core_text: '2.0.1', acme__lexer: '0.3.0' },
  queuedAt: '2026-12-20T10:00:00.000Z',
  state: 'pending',
});

const findProjectFileText = (relativePath: string): string =>
{
  const file = buildCheckProjectFiles(check).find((candidate) => candidate.relativePath === relativePath);

  if (file === undefined)
  {
    throw new Error(`The project holds no file ${relativePath}.`);
  }

  return file.text;
};

describe('buildCheckProjectFiles', () =>
{
  it('builds rattlebell.json and an empty src/lib.rt', () =>
  {
    expect(buildCheckProjectFiles(check).map((file) => file.relativePath)).toEqual(['rattlebell.json', 'src/lib.rt']);
    expect(findProjectFileText('src/lib.rt')).toBe('');
  });

  it('writes a private manifest of the toolchain of the check with every package as an unsafe dependency', () =>
  {
    const manifest = manifestSchema.parse(JSON.parse(findProjectFileText('rattlebell.json')));

    expect(manifest.name).toBe(CHECK_PROJECT_ROOT_NAME);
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
