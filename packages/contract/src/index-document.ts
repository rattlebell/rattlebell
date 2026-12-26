import { z } from 'zod';

import { buildKnownListSchema } from './known-values.ts';
import { listPackageNames } from './names.ts';
import { publishedPackageSchema, publishedVersionSchema } from './package-document.ts';
import {
  checkedToolchainSchema,
  findNewestPlatformCheckAnswer,
  getVersionPlatformCheckState,
  indexPlatformCheckSchema,
} from './platform-checks.ts';
import { isSameToolchain } from './toolchains.ts';

import type { DependencyCombination, IndexPlatformCheck, PlatformCheckState } from './platform-checks.ts';
import type { ToolchainIdentity } from './toolchains.ts';

// The document of a package as bell up to 0.8.0 reads it, with its checks by the commit of the Anthropic compiler.
// package-document.ts replaces this module: it goes whole once no caller imports it.

export {
  findNewestResolvableVersion,
  isVersionResolvable,
  publisherTokenKinds,
  versionYankSchema,
  yankedVersionSchema,
} from './package-document.ts';
export type { PublisherTokenKind, ResolvableVersionCandidate, VersionYank, YankedVersion } from './package-document.ts';

/** @deprecated Replaced by packageVersionSchema of package-document.ts. */
export const indexVersionSchema = publishedVersionSchema.extend({
  // What the platform checked, unlike proof: one entry per toolchain, the newest toolchain first, as
  // findCountingPlatformCheck reads it, without the entries of a target this reader does not know. Empty from a registry
  // that lists no checks yet.
  platformChecks: buildKnownListSchema({ entry: indexPlatformCheckSchema, marker: checkedToolchainSchema })
    .default([]),
});

/** @deprecated Replaced by PackageVersion of package-document.ts. */
export type IndexVersion = z.infer<typeof indexVersionSchema>;

// What the registry says about one package: computed from its rows at each read. It changes only by adding fields,
// so its schemas drop what they do not know.
/** @deprecated Replaced by packageDocumentSchema of package-document.ts. */
export const indexDocumentSchema = publishedPackageSchema.extend({
  versions: z.array(indexVersionSchema),
  // True once the platform checks each published version of the package, so an empty platformChecks reads as
  // pending. A registry that checks nothing leaves it out, and a client then holds back every version of the package
  // as not-checked.
  /** @deprecated It ends without a successor: the checks a version lists say whether it is checked. */
  isCheckedByPlatform: z.boolean().default(false),
});

/** @deprecated Replaced by PackageDocument of package-document.ts. */
export type IndexDocument = z.infer<typeof indexDocumentSchema>;

// accepted-elsewhere: the check that counts accepted the version under another toolchain than the one of the reader.
// not-checked: the registry does not check the package. Both are no values of the wire: a check never has them, so
// platformCheckStates stays closed.
/** @deprecated Replaced by the state of VersionCheckJudgment in package-document.ts. */
export type VersionPlatformState = PlatformCheckState | 'accepted-elsewhere' | 'not-checked';

// The states that hold a version back unless the root waives its package.
/** @deprecated Replaced by the state of VersionCheckJudgment in package-document.ts, without accepted. */
export type UnacceptedVersionPlatformState = Exclude<VersionPlatformState, 'accepted'>;

// The one rule of which answer of a version counts: the one of the toolchain of the project, else the newest of the
// others. A reader without a toolchain, such as the website, passes null and takes the newest. null when no check has
// an answer.
/** @deprecated Replaced by findCountingCheck of package-document.ts. */
export const findCountingPlatformCheck = (
  version: Pick<IndexVersion, 'platformChecks'>,
  toolchain: ToolchainIdentity | null,
): IndexPlatformCheck | null =>
{
  const ownChecks = version.platformChecks.filter((check) => toolchain !== null && isSameToolchain(check, toolchain));

  return findNewestPlatformCheckAnswer(ownChecks) ?? findNewestPlatformCheckAnswer(version.platformChecks);
};

type VersionPlatformJudgmentAccepted = {
  state: 'accepted';
  check: IndexPlatformCheck;
};

type VersionPlatformJudgmentAcceptedElsewhere = {
  state: 'accepted-elsewhere';
  check: IndexPlatformCheck;
  // The toolchain of the reader, which is not the one of the check.
  judgedToolchain: ToolchainIdentity;
};

type VersionPlatformJudgmentRefused = {
  state: 'refused';
  check: IndexPlatformCheck;
};

type VersionPlatformJudgmentUnanswered = {
  state: Exclude<VersionPlatformState, 'accepted' | 'accepted-elsewhere' | 'refused'>;
};

// The state of a version with the check that decides it, where one does.
/** @deprecated Replaced by VersionCheckJudgment of package-document.ts. */
export type VersionPlatformJudgment =
  | VersionPlatformJudgmentAccepted
  | VersionPlatformJudgmentAcceptedElsewhere
  | VersionPlatformJudgmentRefused
  | VersionPlatformJudgmentUnanswered;

/** @deprecated Replaced by getVersionCheckJudgment of package-document.ts. */
export const getVersionPlatformJudgment = (
  document: Pick<IndexDocument, 'isCheckedByPlatform'>,
  version: Pick<IndexVersion, 'platformChecks'>,
  toolchain: ToolchainIdentity | null,
): VersionPlatformJudgment =>
{
  if (!document.isCheckedByPlatform)
  {
    return { state: 'not-checked' };
  }

  const check = findCountingPlatformCheck(version, toolchain);

  switch (check?.state)
  {
    case 'accepted':
      return toolchain === null || isSameToolchain(check, toolchain)
        ? { state: 'accepted', check: check }
        : { state: 'accepted-elsewhere', check: check, judgedToolchain: toolchain };
    case 'refused':
      return { state: 'refused', check: check };
    // The check that counts is always an answer, so without one every check of the version is pending or undecided.
    case 'pending':
    case 'undecided':
    case undefined:
      return { state: getVersionPlatformCheckState(version.platformChecks) === 'undecided' ? 'undecided' : 'pending' };
  }
};

/** @deprecated Replaced by getVersionCheckJudgment of package-document.ts. */
export const getVersionPlatformState = (
  document: Pick<IndexDocument, 'isCheckedByPlatform'>,
  version: Pick<IndexVersion, 'platformChecks'>,
  toolchain: ToolchainIdentity | null,
): VersionPlatformState =>
{
  return getVersionPlatformJudgment(document, version, toolchain).state;
};

// Those of the check that counts alone, since a combination proved with one toolchain says nothing about another. Empty
// when nothing tells what the version was accepted with. It does not judge the state of the version: ask
// getVersionPlatformState first.
/** @deprecated Replaced by listCountingCombinations of package-document.ts. */
export const listAcceptedCombinations = (
  version: Pick<IndexVersion, 'dependencies' | 'platformChecks'>,
  toolchain: ToolchainIdentity | null,
): DependencyCombination[] =>
{
  if (listPackageNames(version.dependencies).length === 0)
  {
    return [{}];
  }

  const countingCheck = findCountingPlatformCheck(version, toolchain);

  return countingCheck?.state === 'accepted' ? countingCheck.acceptedCombinations ?? [] : [];
};
