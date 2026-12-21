import { compare, inc, maxSatisfying, valid, validRange } from 'semver';
import { z } from 'zod';

// Exactly as semver prints it, so one version has one spelling: no leading v and no build metadata, which semver ignores when it compares.
export const versionSchema = z.string()
  .refine((text) => valid(text) === text, 'not a semantic version')
  .brand<'Version'>();

export type Version = z.infer<typeof versionSchema>;

export const rangeSchema = z.string().min(1)
  .refine((text) => validRange(text) !== null, 'not a range of semantic versions')
  .brand<'Range'>();

export type Range = z.infer<typeof rangeSchema>;

// The one rule of which version a range picks: the resolver of the CLI and the witness of a publish both ask here,
// so a version the registry counts as satisfying is one the CLI resolves. The witness passes only the versions
// isVersionResolvable of index-document.ts admits.
export const findNewestSatisfyingVersion = (versions: Version[], range: Range): Version | null =>
{
  return maxSatisfying(versions, range);
};

// Derived from the one rule above, so a single version satisfies a range exactly when the range would pick it.
export const isVersionSatisfying = (version: Version, range: Range): boolean =>
{
  return findNewestSatisfyingVersion([version], range) !== null;
};

// Below 0 when left precedes right in semver precedence, so a sort with it lists the oldest version first.
export const compareVersions = (left: Version, right: Version): number =>
{
  return compare(left, right);
};

export const findNewestVersion = <TVersion extends { version: Version; }>(versions: TVersion[]): TVersion | null =>
{
  return versions.toSorted((left, right) => compareVersions(right.version, left.version))[0] ?? null;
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

const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/u;

// The SHA-256 of a tarball in base64, the value S3 verifies at the upload.
export const integritySchema = z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/u).brand<'Integrity'>();

export type Integrity = z.infer<typeof integritySchema>;

export const integrityToBase64Digest = (integrity: Integrity): string =>
{
  return integrity.slice('sha256-'.length);
};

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

// The inverse of integrityToHexDigest; null for a text that is not 64 lower-case hex digits.
export const hexDigestToIntegrity = (hexDigest: string): Integrity | null =>
{
  if (!HEX_DIGEST_PATTERN.test(hexDigest))
  {
    return null;
  }

  const digestCharacters = Array.from({ length: hexDigest.length / 2 }, (_, i) =>
  {
    return String.fromCharCode(Number.parseInt(hexDigest.slice(i * 2, i * 2 + 2), 16));
  });

  return integritySchema.parse(`sha256-${btoa(digestCharacters.join(''))}`);
};
