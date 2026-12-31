import { publishedManifestSchema } from '@rattlebell/contract/manifest';
import { describe, expect, it, vi } from 'vitest';

import { PACKAGE_MANIFEST } from './archive.fixtures.ts';
import { parsePackedManifestText, parsePublishedManifestText } from './rules.ts';

// The pack of a bell that acts on every feature whose form is laid down.
vi.mock('@rattlebell/contract/feature-support', () =>
{
  return {
    featureSupport: { devDependencies: true, gitDependencies: true, trustBudget: true, capabilityLock: true },
  };
});

const GIT_DEPENDENCY = { git: 'https://github.com/acme/strings', tag: 'v2.1.0' };

describe('parsePackedManifestText of a bell that acts on every planned form', () =>
{
  it.each([
    { key: 'devDependencies', value: { acme__samples: { path: '../samples' }, text_utf8: '^2.1.0' } },
    { key: 'trustBudget', value: { 'any-io': [] } },
  ])('leaves $key out of the packed manifest', ({ key, value }) =>
  {
    const manifest = { ...PACKAGE_MANIFEST, dependencies: { json: '^1.0.0' }, [key]: value };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed.success ? packed.value.text : null).toBe(
      `${JSON.stringify({ ...PACKAGE_MANIFEST, dependencies: { json: '^1.0.0' } }, null, 2)}\n`,
    );
  });

  it('packs a git dependency that names a range as that range, in a manifest every released bell reads', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: { json: '^1.0.0' },
      unsafeDependencies: { acme__strings: { ...GIT_DEPENDENCY, folder: 'crates/strings', version: '^2.1.0' } },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));
    const published = { ...PACKAGE_MANIFEST, dependencies: { json: '^1.0.0', acme__strings: '^2.1.0' } };

    expect(packed.success ? packed.value.text : null).toBe(`${JSON.stringify(published, null, 2)}\n`);
    expect(publishedManifestSchema.safeParse(published).success).toBe(true);
  });

  it('refuses a git dependency without a range, and says where the range goes', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      unsafeDependencies: { json: '^1.0.0', acme__strings: GIT_DEPENDENCY },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed).toEqual({
      success: false,
      error: {
        code: 'invalid-manifest',
        message:
          'rattlebell.json declares a git dependency, but a published package names a range of the registry for each dependency: acme__strings.',
        fix:
          'In rattlebell.json, name the range of the published version beside each repository, such as { "git": "https://github.com/acme/strings", "tag": "v2.1.0", "version": "^1.0.0" }, which `bell publish` packs in place of the repository while the file stays as it is. Publish such a dependency first if the registry lacks it, then pack and publish the package again.',
      },
    });
  });

  it('names a path and a git repository without a range in one refusal', () =>
  {
    const manifest = {
      ...PACKAGE_MANIFEST,
      dependencies: { acme__other: { path: '../other' } },
      unsafeDependencies: { acme__strings: GIT_DEPENDENCY },
    };
    const packed = parsePackedManifestText(JSON.stringify(manifest));

    expect(packed).toEqual({
      success: false,
      error: {
        code: 'path-dependency-refused',
        message:
          'rattlebell.json declares a path and a git dependency, but a published package names a range of the registry for each dependency: acme__other, acme__strings.',
        fix:
          'In rattlebell.json, name the range of the published version beside each path and repository, such as { "path": "../other", "version": "^1.0.0" }, which `bell publish` packs in place of the path and repository while the file stays as it is. Publish such a dependency first if the registry lacks it, then pack and publish the package again.',
      },
    });
  });
});

describe('parsePublishedManifestText of a bell that acts on every planned form', () =>
{
  it.each([
    { key: 'devDependencies', value: { text_utf8: '^2.1.0' } },
    { key: 'trustBudget', value: { 'any-io': [] } },
    { key: 'unsafeDependencies', value: { acme__strings: { ...GIT_DEPENDENCY, version: '^2.1.0' } } },
  ])('refuses an upload that still holds $key', ({ key, value }) =>
  {
    const parsed = parsePublishedManifestText(JSON.stringify({ ...PACKAGE_MANIFEST, [key]: value }));

    expect(parsed.success ? null : parsed.error.code).toBe('invalid-manifest');
  });
});
