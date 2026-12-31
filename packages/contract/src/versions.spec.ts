import { describe, expect, it } from 'vitest';

import { rangeTexts, versionTexts } from './manifest.fixtures.ts';
import {
  buildCaretRange,
  buildExactRange,
  buildLatestRange,
  buildOperatorRange,
  compareVersions,
  findNewestSatisfyingVersion,
  findNewestVersion,
  integritySchema,
  integrityToHexDigest,
  isPrerelease,
  isVersionSatisfying,
  raiseVersion,
  rangeSchema,
  sha256HexDigestExpression,
  sortVersionsNewestFirst,
  VERSION_PART_MAX,
  versionSchema,
} from './versions.ts';

describe('versionSchema', () =>
{
  it.each(versionTexts.accepted)('accepts %s', (text) =>
  {
    expect(versionSchema.safeParse(text).success).toBe(true);
  });

  it.each(versionTexts.refused)('refuses %j', (text) =>
  {
    expect(versionSchema.safeParse(text).success).toBe(false);
  });
});

describe('rangeSchema', () =>
{
  it.each(rangeTexts.accepted)('accepts %s', (text) =>
  {
    expect(rangeSchema.safeParse(text).success).toBe(true);
  });

  it.each(rangeTexts.refused)('refuses %j', (text) =>
  {
    expect(rangeSchema.safeParse(text).success).toBe(false);
  });
});

describe('buildLatestRange', () =>
{
  it.each([
    { range: '~0.2.0', locked: null, allowed: ['0.2.0', '0.3.0', '2.0.0'], refused: ['0.1.0', '0.3.0-rc.1'] },
    { range: '1.0.0 || 3.0.0', locked: '3.0.0', allowed: ['1.0.0', '3.0.0', '4.0.0'], refused: ['0.9.0', '2.0.0'] },
    { range: '^2.0.0', locked: '1.0.0', allowed: ['2.0.0', '3.0.0'], refused: ['1.5.0', '3.0.0-rc.1'] },
    { range: '2.0.0-rc.1', locked: null, allowed: ['2.0.0-rc.1', '2.0.0', '2.0.1'], refused: ['1.0.0', '2.0.0-rc.2'] },
    { range: '<0.0.0', locked: null, allowed: [], refused: ['0.0.0', '0.1.0'] },
  ])(
    'keeps the choices of $range and allows later stable releases with $locked locked',
    ({ range, locked, allowed, refused }) =>
    {
      const widened = buildLatestRange(rangeSchema.parse(range), locked === null ? null : versionSchema.parse(locked));

      for (const version of allowed)
      {
        expect(isVersionSatisfying(versionSchema.parse(version), widened)).toBe(true);
      }

      for (const version of refused)
      {
        expect(isVersionSatisfying(versionSchema.parse(version), widened)).toBe(false);
      }
    },
  );

  it('keeps the range where no greater version fits', () =>
  {
    const range = rangeSchema.parse(`>${VERSION_PART_MAX}.${VERSION_PART_MAX}.${VERSION_PART_MAX}`);

    expect(buildLatestRange(range, null)).toBe(range);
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

describe('sortVersionsNewestFirst', () =>
{
  it('lists the newest by semver precedence first and leaves its input as it is', () =>
  {
    const entries = ['1.9.0', '1.0.0-rc.1', '1.10.0', '1.0.0'].map((text) => ({ version: versionSchema.parse(text) }));
    const entriesBefore = [...entries];

    expect(sortVersionsNewestFirst(entries).map((entry) => entry.version))
      .toEqual(['1.10.0', '1.9.0', '1.0.0', '1.0.0-rc.1']);
    expect(entries).toEqual(entriesBefore);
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

describe('isPrerelease', () =>
{
  it.each([
    { version: '1.4.0', expected: false },
    { version: '0.0.1', expected: false },
    { version: '1.4.0-rc.1', expected: true },
  ])('answers $expected for $version', ({ version, expected }) =>
  {
    expect(isPrerelease(versionSchema.parse(version))).toBe(expected);
  });
});

describe('buildExactRange', () =>
{
  it.each(['1.2.3', '1.2.3-rc.1'])('admits %s alone, neither the patch after it nor a prerelease beside it', (text) =>
  {
    const version = versionSchema.parse(text);
    const otherVersions = ['1.2.2', '1.2.3-rc.2', '1.2.4', '2.0.0'].map((other) => versionSchema.parse(other));

    expect(isVersionSatisfying(version, buildExactRange(version))).toBe(true);
    expect(findNewestSatisfyingVersion(otherVersions, buildExactRange(version))).toBeNull();
  });
});

describe('buildCaretRange', () =>
{
  it.each([
    { text: '1.2.3', admitted: ['1.2.3', '1.9.0'], left: ['1.2.2', '2.0.0'] },
    { text: '0.2.3', admitted: ['0.2.3', '0.2.9'], left: ['0.2.2', '0.3.0'] },
    { text: '1.2.3-rc.1', admitted: ['1.2.3-rc.1', '1.2.3', '1.9.0'], left: ['1.2.2', '1.3.0-rc.1', '2.0.0'] },
    {
      text: '1.9007199254740991.9007199254740991',
      admitted: ['1.9007199254740991.9007199254740991'],
      left: ['1.9007199254740991.9007199254740990', '2.0.0'],
    },
    {
      text: '9007199254740990.0.0',
      admitted: ['9007199254740990.0.0', '9007199254740990.9.0'],
      left: ['9007199254740989.0.0', '9007199254740991.0.0'],
    },
  ])('admits from $text on what keeps its first part that is not zero', ({ text, admitted, left }) =>
  {
    const range = buildCaretRange(versionSchema.parse(text));
    const satisfying = [...left, ...admitted].filter((other) => isVersionSatisfying(versionSchema.parse(other), range));

    expect(range).toBe(`^${text}`);
    expect(satisfying).toEqual(admitted);
  });

  it.each(['9007199254740991.0.0', '0.9007199254740991.0', '0.0.9007199254740991', '9007199254740991.0.0-rc.1'])(
    'spells %s as its exact range, which admits it, since semver reads no caret range of it',
    (text) =>
    {
      const version = versionSchema.parse(text);
      const range = buildCaretRange(version);

      expect(range).toBe(text);
      expect(isVersionSatisfying(version, range)).toBe(true);
    },
  );
});

describe('buildOperatorRange', () =>
{
  it.each(
    [
      { operator: '~', text: '1.2.3', range: '~1.2.3' },
      { operator: '>=', text: '1.2.3', range: '>=1.2.3' },
      { operator: '~', text: '0.9007199254740991.0', range: '0.9007199254740991.0' },
    ] as const,
  )('spells $operator with $text as $range', ({ operator, text, range }) =>
  {
    const version = versionSchema.parse(text);

    expect(buildOperatorRange(operator, version)).toBe(range);
    expect(isVersionSatisfying(version, buildOperatorRange(operator, version))).toBe(true);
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

describe('sha256HexDigestExpression', () =>
{
  const integrity = integritySchema.parse('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
  const hexDigest = integrityToHexDigest(integrity);

  it('matches what integrityToHexDigest gives', () =>
  {
    expect(sha256HexDigestExpression.test(hexDigest)).toBe(true);
  });

  it.each([
    hexDigest.toUpperCase(),
    hexDigest.slice(1),
    `${hexDigest}0`,
    `${hexDigest}\n`,
    `sha256:${hexDigest}`,
    '',
  ])('refuses %j', (text) =>
  {
    expect(sha256HexDigestExpression.test(text)).toBe(false);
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
