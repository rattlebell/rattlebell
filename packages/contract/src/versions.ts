import { compare, inc, maxSatisfying, minVersion, valid, validRange } from 'semver';
import { z } from 'zod';

const VERSION_NUMBER_PATTERN = '(?:0|[1-9][0-9]*)';
const PRERELEASE_PART_PATTERN = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';

// The grammar of versionSchema for an editor, without anchors, so the pattern of a pin can embed it. semver also bounds
// the length and each number, which this pattern leaves out, so the refinement of versionSchema decides.
export const versionPattern =
  `${VERSION_NUMBER_PATTERN}\\.${VERSION_NUMBER_PATTERN}\\.${VERSION_NUMBER_PATTERN}(?:-${PRERELEASE_PART_PATTERN}(?:\\.${PRERELEASE_PART_PATTERN})*)?`;

// Exactly as semver prints it, so one version has one spelling: no leading v and no build metadata, which semver ignores when it compares.
// It aborts, so no refinement of a schema around it hands semver a text that is no version, which semver throws on.
export const versionSchema = z.string()
  .refine((text) => valid(text) === text, { error: 'not a semantic version', abort: true })
  .meta({ pattern: `^${versionPattern}$` })
  .brand<'Version'>();

export type Version = z.infer<typeof versionSchema>;

export const rangeSchema = z.string().min(1)
  .refine((text) => validRange(text) !== null, 'not a range of semantic versions')
  .brand<'Range'>();

export type Range = z.infer<typeof rangeSchema>;

// For a package nobody named a range of. As in every range, a prerelease satisfies it only by its own name.
export const anyVersionRange: Range = rangeSchema.parse('*');

// A version spelled as a range is satisfied by that one version alone.
export const buildExactRange = (version: Version): Range =>
{
  return rangeSchema.parse(version);
};

export const RANGE_OPERATORS = ['^', '~', '>='] as const;

type RangeOperator = (typeof RANGE_OPERATORS)[number];

// semver reads no range of an operator whose upper bound would pass the largest number a part holds, so the version
// alone stands in for it.
export const buildOperatorRange = (operator: RangeOperator, version: Version): Range =>
{
  const operatorRange = rangeSchema.safeParse(`${operator}${version}`);

  return operatorRange.success ? operatorRange.data : buildExactRange(version);
};

// The range a manifest declares for a version bell picked. Below 1.0.0 it admits no other minor version.
export const buildCaretRange = (version: Version): Range =>
{
  return buildOperatorRange('^', version);
};

// The one rule of which version a range picks: the resolver of the CLI and the witness of a publish both ask here,
// so a version the registry counts as satisfying is one the CLI resolves. The witness passes only the versions
// isVersionResolvable of package-document.ts admits.
export const findNewestSatisfyingVersion = (versions: Version[], range: Range): Version | null =>
{
  return maxSatisfying(versions, range);
};

// Derived from the one rule above, so a single version satisfies a range exactly when the range would pick it.
export const isVersionSatisfying = (version: Version, range: Range): boolean =>
{
  return findNewestSatisfyingVersion([version], range) !== null;
};

export const isPrerelease = (version: Version): boolean =>
{
  return !isVersionSatisfying(version, anyVersionRange);
};

// Below 0 when left precedes right in semver precedence, so a sort with it lists the oldest version first.
export const compareVersions = (left: Version, right: Version): number =>
{
  return compare(left, right);
};

// For update --latest only. Keep the existing choices and admit later stable releases, without opening the range
// to an earlier major or to prereleases the project never asked for.
export const buildLatestRange = (range: Range, locked: Version | null): Range =>
{
  const first = minVersion(range);

  if (first === null)
  {
    return range;
  }

  const floor = locked !== null && first.compare(locked) < 0 ? locked : first.version;
  const stable = floor.replace(/-.*$/u, '');
  const widened = rangeSchema.safeParse(`${range} || >=${stable}`);

  return widened.success ? widened.data : range;
};

// The range to write after the search. semver normalizes an exact range, including =v1.0.0 or a build suffix,
// to the single version it admits.
export const buildUpdatedRange = (declared: Range, version: Version): Range =>
{
  if (isVersionSatisfying(version, declared))
  {
    return declared;
  }

  if (versionSchema.safeParse(validRange(declared)).success)
  {
    return buildExactRange(version);
  }

  return /^~\s*[^\s|]+$/u.test(declared.trim()) ? buildOperatorRange('~', version) : buildCaretRange(version);
};

export const sortVersionsNewestFirst = <TVersion extends { version: Version; }>(versions: TVersion[]): TVersion[] =>
{
  return versions.toSorted((left, right) => compareVersions(right.version, left.version));
};

export const findNewestVersion = <TVersion extends { version: Version; }>(versions: TVersion[]): TVersion | null =>
{
  return sortVersionsNewestFirst(versions)[0] ?? null;
};

export const VERSION_RAISE_LEVELS = ['major', 'minor', 'patch'] as const;

export type VersionRaiseLevel = (typeof VERSION_RAISE_LEVELS)[number];

// The largest number a part of a version holds; semver refuses a larger one.
export const VERSION_PART_MAX = Number.MAX_SAFE_INTEGER;

// A prerelease raises to the first release of its level that follows it, so 1.3.0-rc.1 raised by minor is 1.3.0.
// null when the raised part would pass VERSION_PART_MAX.
export const raiseVersion = (version: Version, level: VersionRaiseLevel): Version | null =>
{
  // inc prints a part past the bound, which no version parses, so the schema decides.
  const raised = versionSchema.safeParse(inc(version, level));

  return raised.success ? raised.data : null;
};

// The SHA-256 of a file in base64, the value S3 verifies at the upload of a tarball.
export const integritySchema = z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/u).brand<'Integrity'>();

export type Integrity = z.infer<typeof integritySchema>;

// The bytes of a file by their hash and their count, 0 for an empty one.
export const sizedIntegritySchema = z.object({
  integrity: integritySchema,
  sizeBytes: z.number().int().nonnegative(),
});

export type SizedIntegrity = z.infer<typeof sizedIntegritySchema>;

export const integrityToBase64Digest = (integrity: Integrity): string =>
{
  return integrity.slice('sha256-'.length);
};

// The whole text integrityToHexDigest gives, as sha256sum prints a digest too.
export const sha256HexDigestExpression = /^[0-9a-f]{64}$/u;

// atob keeps the contract free of Node, since the browser shares it.
export const integrityToHexDigest = (integrity: Integrity): string =>
{
  const digestBytes = Array.from(atob(integrityToBase64Digest(integrity)), (character) =>
  {
    return character.charCodeAt(0);
  });

  return digestBytes.map((byte) =>
  {
    return byte.toString(16).padStart(2, '0');
  }).join('');
};
