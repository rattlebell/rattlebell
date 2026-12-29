import { z } from 'zod';

import type { BellResult, Result } from './errors.ts';
import type { Version } from './versions.ts';

import { compilerTargets } from './compiler-targets.ts';
import { compareVersions, versionPattern, versionSchema } from './versions.ts';

type CompilerDistribution = {
  // On GitHub.
  repository: { owner: string; name: string; };
  displayName: string;
  // read-only: stored rows name it, and no project can pin it.
  use: 'supported' | 'read-only';
  // Whether its compilers carry a version; without one, the commit alone names a compiler.
  hasVersions: boolean;
};

// Who releases a compiler of Rattle. The names, the identity of a compiler, and the pin derive from this table, so
// another distribution is one more entry, and the return of one is a change of its use.
export const compilerDistributions = {
  'rattle-foundation': {
    repository: { owner: 'rattle-foundation', name: 'rattle' },
    displayName: 'Rattle Foundation',
    use: 'supported',
    hasVersions: true,
  },
  'anthropic': {
    repository: { owner: 'anthropics', name: 'rattle' },
    displayName: 'Anthropic',
    use: 'read-only',
    hasVersions: false,
  },
} as const satisfies Record<string, CompilerDistribution>;

type CompilerDistributions = typeof compilerDistributions;

export type CompilerDistributionName = keyof CompilerDistributions;

// Object.keys widens the keys of the table to string; the table itself declares them.
export const compilerDistributionNames = Object.keys(compilerDistributions) as CompilerDistributionName[];

const compilerDistributionNameSchema = z.enum(compilerDistributionNames);

type DefaultDistributionName = {
  [TName in CompilerDistributionName]: CompilerDistributions[TName] extends { use: 'supported'; hasVersions: true; }
    ? TName
    : never;
}[CompilerDistributionName];

// The distribution whose compilers a reader without a pin goes by.
export const DEFAULT_COMPILER_DISTRIBUTION: DefaultDistributionName = 'rattle-foundation';

const COMMIT_PATTERN = '[0-9a-f]{40}';

// The full object id git prints of a commit in the repository of the distribution.
export const compilerCommitSchema = z.string().regex(new RegExp(`^${COMMIT_PATTERN}$`, 'u')).brand<'CompilerCommit'>();

export type CompilerCommit = z.infer<typeof compilerCommitSchema>;

// The machine a compiler runs on and builds for. The one of x86-64 Linux needs AVX2. The one of a Mac builds whole
// programs and proves nothing.
export const compilerTargetSchema = z.enum(compilerTargets);

export type CompilerTarget = z.infer<typeof compilerTargetSchema>;

// Every proof runs with a compiler of this target, so it is the one a pin stands for and a package is accepted with.
export const PROVING_COMPILER_TARGET = 'x86_64-linux' satisfies CompilerTarget;

// For a person, as in "a program for macOS on Apple silicon".
export const compilerTargetTexts = {
  'x86_64-linux': 'x86-64 Linux',
  'aarch64-darwin': 'macOS on Apple silicon',
} as const satisfies Record<CompilerTarget, string>;

// One build of a compiler. Its version is null exactly where the distribution has none. One commit can stand in two
// distributions, so no part of it names a compiler alone.
export type CompilerIdentity = {
  [TName in CompilerDistributionName]: {
    distribution: TName;
    version: CompilerDistributions[TName]['hasVersions'] extends true ? Version : null;
    commit: CompilerCommit;
    target: CompilerTarget;
  };
}[CompilerDistributionName];

const compilerIdentityPartsSchema = z.object({
  distribution: compilerDistributionNameSchema,
  version: versionSchema.nullable(),
  commit: compilerCommitSchema,
  target: compilerTargetSchema,
});

const hasVersionOfDistribution = (
  parts: z.infer<typeof compilerIdentityPartsSchema>,
): parts is CompilerIdentity =>
{
  return (parts.version !== null) === compilerDistributions[parts.distribution].hasVersions;
};

export const compilerIdentitySchema = compilerIdentityPartsSchema.transform((parts, context): CompilerIdentity =>
{
  if (!hasVersionOfDistribution(parts))
  {
    context.addIssue({
      code: 'custom',
      path: ['version'],
      message: parts.version === null
        ? `missing, but each compiler of ${parts.distribution} has one`
        : `present, but no compiler of ${parts.distribution} has one`,
    });

    return z.NEVER;
  }

  return parts;
});

// The part of a marker, as known-values.ts takes one, that names a compiler this reader can know. The version and the
// commit stay out of it, so a malformed one still fails.
export const knownCompilerMarkerSchema = compilerIdentityPartsSchema.pick({ distribution: true, target: true });

export const isSameCompiler = (left: CompilerIdentity, right: CompilerIdentity): boolean =>
{
  return left.distribution === right.distribution
    && left.version === right.version
    && left.commit === right.commit
    && left.target === right.target;
};

// No distribution, version, commit, or target holds it: a version of versionSchema has no build metadata, and its
// prerelease takes letters, digits, hyphens, and dots alone.
const PART_SEPARATOR = '@';

const formatKeyText = (compiler: CompilerIdentity): string =>
{
  return [compiler.distribution, compiler.version, compiler.commit, compiler.target]
    .filter((part) => part !== null)
    .join(PART_SEPARATOR);
};

const parseKeyText = (text: string): CompilerIdentity | null =>
{
  const parts = text.split(PART_SEPARATOR);
  const compiler = compilerIdentitySchema.safeParse({
    distribution: parts[0],
    version: parts.length === 4 ? parts[1] : null,
    commit: parts.at(-2),
    target: parts.at(-1),
  });

  // Only a text the compiler gives back is its key, so none with a part too many passes.
  return compiler.success && formatKeyText(compiler.data) === text ? compiler.data : null;
};

// The one name of a compiler in a row, an object key, a path segment, and a git tag, such as
// `rattle-foundation@0.1.0-preview.3@<commit>@x86_64-linux`, or `anthropic@<commit>@x86_64-linux` without a version.
export const compilerKeySchema = z.string()
  .refine((text) => parseKeyText(text) !== null, 'not the key of a compiler')
  .brand<'CompilerKey'>();

export type CompilerKey = z.infer<typeof compilerKeySchema>;

export const formatCompilerKey = (compiler: CompilerIdentity): CompilerKey =>
{
  return compilerKeySchema.parse(formatKeyText(compiler));
};

export const compilerKeyToIdentity = (key: CompilerKey): CompilerIdentity =>
{
  const compiler = parseKeyText(key);

  if (compiler === null)
  {
    throw new Error(`The compiler key ${key} never passed compilerKeySchema.`);
  }

  return compiler;
};

type SupportedDistributionName = {
  [TName in CompilerDistributionName]: CompilerDistributions[TName]['use'] extends 'supported' ? TName : never;
}[CompilerDistributionName];

// What a project pins: a release of a distribution it can install.
export type CompilerRelease = {
  [TName in SupportedDistributionName]: {
    distribution: TName;
    // The version, or the commit where the distribution has no versions.
    name: CompilerDistributions[TName]['hasVersions'] extends true ? Version : CompilerCommit;
  };
}[SupportedDistributionName];

type UnjudgedRelease = {
  distribution: CompilerDistributionName;
  name: string;
};

// Its name has the form its distribution asks for.
type NamedRelease = {
  distribution: CompilerDistributionName;
  name: Version | CompilerCommit;
};

type PinFault = 'commit-alone' | 'form' | 'distribution-unknown' | 'version' | 'commit' | 'distribution-read-only';

const pinFaultMessages: Record<PinFault, string> = {
  'commit-alone': 'is a commit alone, the form bell read before version 0.9.0',
  'form': 'is not a distribution and a version joined by @',
  'distribution-unknown': `names no distribution of Rattle; the known ones are ${compilerDistributionNames.join(', ')}`,
  'version': 'names no semantic version of its distribution',
  'commit': 'names no full commit of its distribution, which has no versions',
  'distribution-read-only': 'names a distribution rattlebell no longer supports',
};

// Written here alone, so every place that refuses a pin names the same way out.
export const COMPILER_PIN_FIX =
  'Name a release, such as rattle-foundation@0.1.0-preview.3; `bell toolchain ls` lists them. For the pin of a project, write it as `rattle` in rattlebell.json, then run `bell install --no-frozen-lockfile`.';

const splitPinText = (text: string): Result<UnjudgedRelease, PinFault> =>
{
  if (compilerCommitSchema.safeParse(text).success)
  {
    return { success: false, error: 'commit-alone' };
  }

  const [distributionText, name, ...rest] = text.split(PART_SEPARATOR);

  if (name === undefined || rest.length > 0)
  {
    return { success: false, error: 'form' };
  }

  const distribution = compilerDistributionNameSchema.safeParse(distributionText);

  if (!distribution.success)
  {
    return { success: false, error: 'distribution-unknown' };
  }

  return { success: true, value: { distribution: distribution.data, name: name } };
};

const parseReleaseName = (release: UnjudgedRelease): Result<NamedRelease, PinFault> =>
{
  const hasVersions = compilerDistributions[release.distribution].hasVersions;
  const name = (hasVersions ? versionSchema : compilerCommitSchema).safeParse(release.name);

  if (!name.success)
  {
    return { success: false, error: hasVersions ? 'version' : 'commit' };
  }

  return { success: true, value: { distribution: release.distribution, name: name.data } };
};

const isSupportedRelease = (release: NamedRelease): release is CompilerRelease =>
{
  return compilerDistributions[release.distribution].use === 'supported';
};

const parsePinText = (text: string): Result<CompilerRelease, PinFault> =>
{
  const unjudgedRelease = splitPinText(text);

  if (!unjudgedRelease.success)
  {
    return unjudgedRelease;
  }

  const release = parseReleaseName(unjudgedRelease.value);

  if (!release.success)
  {
    return release;
  }

  if (!isSupportedRelease(release.value))
  {
    return { success: false, error: 'distribution-read-only' };
  }

  return { success: true, value: release.value };
};

// The form of a pin for an editor; the refinement of compilerPinSchema decides, since it names the fault.
const compilerPinPattern = compilerDistributionNames
  .filter((name) => compilerDistributions[name].use === 'supported')
  .map((name) =>
  {
    return `${name}${PART_SEPARATOR}${compilerDistributions[name].hasVersions ? versionPattern : COMMIT_PATTERN}`;
  })
  .join('|');

// The `rattle` of rattlebell.json, such as `rattle-foundation@0.1.0-preview.3`. Its commit and its hashes stand in the
// lockfile.
export const compilerPinSchema = z.string().superRefine((text, context) =>
{
  const release = parsePinText(text);

  if (!release.success)
  {
    context.addIssue({ code: 'custom', message: pinFaultMessages[release.error] });
  }
}).meta({ pattern: `^(?:${compilerPinPattern})$` }).brand<'CompilerPin'>();

export type CompilerPin = z.infer<typeof compilerPinSchema>;

export const parseCompilerPin = (text: string): BellResult<CompilerPin> =>
{
  const pin = compilerPinSchema.safeParse(text);

  if (!pin.success)
  {
    const faults = pin.error.issues.map((issue) => issue.message).join('; ');

    return {
      success: false,
      error: { code: 'invalid-request', message: `The compiler pin "${text}" ${faults}.`, fix: COMPILER_PIN_FIX },
    };
  }

  return { success: true, value: pin.data };
};

export const compilerPinToRelease = (pin: CompilerPin): CompilerRelease =>
{
  const release = parsePinText(pin);

  if (!release.success)
  {
    throw new Error(`The compiler pin ${pin} never passed compilerPinSchema.`);
  }

  return release.value;
};

export const formatCompilerPin = (release: CompilerRelease): CompilerPin =>
{
  return compilerPinSchema.parse(`${release.distribution}${PART_SEPARATOR}${release.name}`);
};

// Whether the pin of the release picks the compiler; its target is left to the reader.
export const isCompilerOfRelease = (compiler: CompilerIdentity, release: CompilerRelease): boolean =>
{
  return (compiler.version ?? compiler.commit) === release.name && compiler.distribution === release.distribution;
};

const SHORT_COMMIT_LENGTH = 7;

// Of any repository, for a person.
export const formatShortCommit = (commit: string): string =>
{
  return commit.slice(0, SHORT_COMMIT_LENGTH);
};

// For a person: `Rattle Foundation 0.1.0-preview.3`, or `Anthropic 0123456` without a version. It names no target and
// is no key.
export const formatCompilerText = (compiler: CompilerIdentity): string =>
{
  const distributionText = compilerDistributions[compiler.distribution].displayName;

  return `${distributionText} ${compiler.version ?? formatShortCommit(compiler.commit)}`;
};

const compareCompilersNewestFirst = (left: CompilerIdentity, right: CompilerIdentity): number =>
{
  if (left.distribution !== right.distribution)
  {
    return compilerDistributionNames.indexOf(left.distribution) - compilerDistributionNames.indexOf(right.distribution);
  }

  return left.version === null || right.version === null ? 0 : compareVersions(right.version, left.version);
};

// By distribution in the order of the table, then by version, never by a time: an import can come late. The sort is
// stable, so compilers without a version, and two commits of one version, keep the order the registry lists them in.
export const sortCompilersNewestFirst = <TEntry extends { compiler: CompilerIdentity; }>(
  entries: TEntry[],
): TEntry[] =>
{
  return entries.toSorted((left, right) => compareCompilersNewestFirst(left.compiler, right.compiler));
};
