import { describe, expect, it } from 'vitest';

import {
  compareVersions,
  findNewestVersion,
  hexDigestToIntegrity,
  integritySchema,
  integrityToHexDigest,
  isVersionSatisfying,
  raiseVersion,
  rangeSchema,
  VERSION_PART_MAX,
  versionSchema,
} from './versions.ts';

describe('versionSchema', () =>
{
  it.each(['1.2.3', '0.0.1', '1.0.0-rc.1'])('accepts %s', (text) =>
  {
    expect(versionSchema.safeParse(text).success).toBe(true);
  });

  it.each(['v1.2.3', '1.2', '=1.2.3', ' 1.2.3', '1.2.3 ', '^1.2.3', '1.0.0+build.5', ''])('refuses %j', (text) =>
  {
    expect(versionSchema.safeParse(text).success).toBe(false);
  });
});

describe('rangeSchema', () =>
{
  it.each(['^1.2.3', '~1.2', '>=1.0.0 <2.0.0', '1.x', '*', '1.2.3'])('accepts %s', (text) =>
  {
    expect(rangeSchema.safeParse(text).success).toBe(true);
  });

  it.each(['', 'latest', '../foo', 'git+https://example.com/x.git'])('refuses %j', (text) =>
  {
    expect(rangeSchema.safeParse(text).success).toBe(false);
  });
});

describe('compareVersions', () =>
{
  it('orders versions by semver precedence, not by their text', () =>
  {
    const versions = ['1.10.0', '1.0.0-rc.1', '1.9.0', '0.2.0', '1.0.0'].map((text) => versionSchema.parse(text));

    expect(versions.toSorted(compareVersions)).toEqual(['0.2.0', '1.0.0-rc.1', '1.0.0', '1.9.0', '1.10.0']);
  });
});

describe('findNewestVersion', () =>
{
  it('takes the newest by semver precedence, not the last in order', () =>
  {
    const entries = ['1.10.0', '1.9.0', '1.0.0-rc.1'].map((text) => ({
      version: versionSchema.parse(text),
      tag: text,
    }));

    expect(findNewestVersion(entries)).toEqual({ version: '1.10.0', tag: '1.10.0' });
  });

  it('answers null for no version', () =>
  {
    expect(findNewestVersion([])).toBeNull();
  });
});

describe('raiseVersion', () =>
{
  const releaseRaises = [
    ['1.2.3', 'patch', '1.2.4'],
    ['1.2.3', 'minor', '1.3.0'],
    ['1.2.3', 'major', '2.0.0'],
    ['0.9.9', 'minor', '0.10.0'],
  ] as const;

  const prereleaseRaises = [
    ['1.2.3-rc.1', 'patch', '1.2.3'],
    ['1.3.0-rc.1', 'minor', '1.3.0'],
    ['1.2.3-rc.1', 'minor', '1.3.0'],
    ['2.0.0-rc.1', 'major', '2.0.0'],
  ] as const;

  it.each(releaseRaises)('raises %s by %s to %s and resets the parts below the level', (text, level, raised) =>
  {
    expect(raiseVersion(versionSchema.parse(text), level)).toBe(raised);
  });

  it.each(prereleaseRaises)('raises the prerelease %s by %s to the release %s', (text, level, raised) =>
  {
    expect(raiseVersion(versionSchema.parse(text), level)).toBe(raised);
  });

  it('answers null for a part at VERSION_PART_MAX and raises the parts above it', () =>
  {
    const version = versionSchema.parse(`1.2.${VERSION_PART_MAX}`);

    expect(raiseVersion(version, 'patch')).toBeNull();
    expect(raiseVersion(version, 'minor')).toBe('1.3.0');
    expect(raiseVersion(versionSchema.parse(`${VERSION_PART_MAX}.0.0`), 'major')).toBeNull();
  });
});

describe('isVersionSatisfying', () =>
{
  it.each<[string, string, boolean]>([
    ['2.1.0', '^2.1.0', true],
    ['2.9.3', '^2.1.0', true],
    ['3.0.0', '^2.1.0', false],
    ['2.0.9', '^2.1.0', false],
    ['2.2.0-beta.1', '^2.1.0', false],
  ])('answers whether %s satisfies %s', (version, range, satisfying) =>
  {
    expect(isVersionSatisfying(versionSchema.parse(version), rangeSchema.parse(range))).toBe(satisfying);
  });
});

describe('integritySchema', () =>
{
  it('accepts the SHA-256 of the empty input and refuses another digest', () =>
  {
    expect(integritySchema.safeParse('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=').success).toBe(true);
    expect(integritySchema.safeParse('sha512-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=').success).toBe(false);
    expect(integritySchema.safeParse('sha256-47DEQpj8HBSa').success).toBe(false);
  });
});

describe('integrityToHexDigest', () =>
{
  it('answers the SHA-256 of the empty input in 64 lower-case hex digits', () =>
  {
    const integrity = integritySchema.parse('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');

    expect(integrityToHexDigest(integrity)).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('hexDigestToIntegrity', () =>
{
  it('takes back the integrity of the SHA-256 of the empty input', () =>
  {
    const integrity = hexDigestToIntegrity('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');

    expect(integrity).toBe('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
  });

  it.each([
    'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855',
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b85',
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b8555',
    'g3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    '',
  ])('answers null for %j, which is no hex digest', (hexDigest) =>
  {
    expect(hexDigestToIntegrity(hexDigest)).toBeNull();
  });
});
