import { describe, expect, it } from 'vitest';

import { getEffectiveRange, manifestSchema, overridesSchema, publishedManifestSchema } from './manifest.ts';
import { packageNameSchema } from './names.ts';
import { rangeSchema } from './versions.ts';

const RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

const MANIFEST = {
  name: 'acme__demo',
  version: '1.0.0',
  description: 'A demo package.',
  license: 'MIT',
};

describe('manifestSchema', () =>
{
  it('reads a project without the key rattle as one that pins no toolchain', () =>
  {
    expect(manifestSchema.parse(MANIFEST).rattle).toBeNull();
  });

  it.each([RATTLE_REVISION, null])('accepts the key rattle as %j', (rattle) =>
  {
    expect(manifestSchema.parse({ ...MANIFEST, rattle: rattle }).rattle).toBe(rattle);
  });

  const refusedRevisions = [RATTLE_REVISION.toUpperCase(), RATTLE_REVISION.slice(0, 7), 'main', ''];

  it.each(refusedRevisions)('refuses the key rattle as %j', (rattle) =>
  {
    expect(manifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
  });

  it('reads a manifest without overrides as one with none', () =>
  {
    expect(manifestSchema.parse(MANIFEST).overrides).toEqual({});
  });

  it('reads overrides as ranges by package name and refuses a path', () =>
  {
    expect(manifestSchema.parse({ ...MANIFEST, overrides: { text_utf8: '^2.0.0' } }).overrides).toEqual({
      text_utf8: '^2.0.0',
    });
    expect(manifestSchema.safeParse({ ...MANIFEST, overrides: { text_utf8: { path: '../text' } } }).success).toBe(
      false,
    );
  });
});

describe('getEffectiveRange', () =>
{
  const overrides = overridesSchema.parse({ text_utf8: '^2.0.0' });
  const declaredRange = rangeSchema.parse('^1.0.0');

  it('takes the override of a name in place of the declared range', () =>
  {
    const name = packageNameSchema.parse('text_utf8');

    expect(getEffectiveRange({ overrides: overrides, name: name, declaredRange: declaredRange })).toEqual({
      range: '^2.0.0',
      overriddenRange: '^1.0.0',
    });
  });

  it.each([
    ['a name without an override', 'file_path', overrides],
    ['a name whose override equals the declared range', 'text_utf8', overridesSchema.parse({ text_utf8: '^1.0.0' })],
    [
      'the name constructor, which Object.prototype holds, without an override',
      'constructor',
      overridesSchema.parse({}),
    ],
  ])('keeps the declared range of %s', (_, nameText, nameOverrides) =>
  {
    const name = packageNameSchema.parse(nameText);

    expect(getEffectiveRange({ overrides: nameOverrides, name: name, declaredRange: declaredRange })).toEqual({
      range: '^1.0.0',
      overriddenRange: null,
    });
  });
});

describe('publishedManifestSchema', () =>
{
  it.each([RATTLE_REVISION, null])('refuses the key rattle as %j, which only the project form knows', (rattle) =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, rattle: rattle }).success).toBe(false);
  });

  it('refuses overrides, which only the manifest of the project carries', () =>
  {
    expect(publishedManifestSchema.safeParse({ ...MANIFEST, overrides: {} }).success).toBe(false);
  });
});
