import { z } from 'zod';

import { buildKnownListSchema } from './known-values.ts';
import { listPackageNames, packageNameSchema, scopeSchema } from './names.ts';
import {
  checkedToolchainSchema,
  findNewestPlatformCheckAnswer,
  getVersionPlatformCheckState,
  indexPlatformCheckSchema,
} from './platform-checks.ts';
import { isSameToolchain } from './toolchains.ts';
import { findNewestVersion, integritySchema, rangeSchema, versionSchema } from './versions.ts';

import type { DependencyCombination, IndexPlatformCheck, PlatformCheckState } from './platform-checks.ts';
import type { ToolchainIdentity } from './toolchains.ts';
import type { Version } from './versions.ts';

export const versionYankSchema = z.object({
  message: z.string(),
  yankedAt: z.iso.datetime(),
});

export type VersionYank = z.infer<typeof versionYankSchema>;

// One yanked version of a package, in every output that names one: the answer of a yank, and each locked yanked
// version an install reports.
export const yankedVersionSchema = z.object({
  name: packageNameSchema,
  version: versionSchema,
  yank: versionYankSchema,
});

export type YankedVersion = z.infer<typeof yankedVersionSchema>;

// A new way to publish adds a field of the document, never a value of this list: an older bell refuses a value
// it does not know.
export const publisherTokenKinds = ['cli', 'ci'] as const;

export type PublisherTokenKind = (typeof publisherTokenKinds)[number];

export const indexVersionSchema = z.object({
  version: versionSchema,
  // An unpublished version keeps its entry, so its number is never used again; a client installs none.
  state: z.enum(['published', 'unpublished']),
  integrity: integritySchema,
  sizeBytes: z.number().int().positive(),
  publishedAt: z.iso.datetime(),
  dependencies: z.record(packageNameSchema, rangeSchema),
  description: z.string(),
  license: z.string(),
  targets: z.array(z.string()),
  // As the publisher declared it; the registry verifies none of it. null when the manifest declares nothing.
  proof: z.object({
    proved: z.boolean(),
    unprovedModules: z.array(z.string()),
    axioms: z.array(z.string()),
  }).nullable(),
  // What the platform checked, unlike proof: one entry per toolchain, the newest toolchain first, as
  // findCountingPlatformCheck reads it, without the entries of a target this reader does not know. Empty from a registry
  // that lists no checks yet.
  platformChecks: buildKnownListSchema({ entry: indexPlatformCheckSchema, marker: checkedToolchainSchema })
    .default([]),
  // The URL the publisher wrote, of any scheme; a reader decides whether to link it. null when the manifest names none.
  repository: z.string().nullable(),
  keywords: z.array(z.string()),
  // null for a version that is not yanked. A yanked version stays published and downloadable and keeps its number;
  // a new resolution does not take it.
  yank: versionYankSchema.nullable(),
  // null for a version a trusted publisher published, or published before the registry recorded publishers.
  publisher: z.object({ githubLogin: z.string(), tokenKind: z.enum(publisherTokenKinds) }).nullable(),
  // The workflow of GitHub Actions that published the version through trusted publishing: repository is owner/name
  // as GitHub spells it, workflow the file name of the workflow, environment the GitHub environment of the job. null
  // for a version published with a token of an account, or published before the registry recorded publishers.
  trustedPublisher: z.object({
    repository: z.string(),
    workflow: z.string(),
    environment: z.string().nullable(),
  }).nullable(),
});

export type IndexVersion = z.infer<typeof indexVersionSchema>;

// What the registry says about one package: computed from its rows at each read. It changes only by adding fields,
// so its schemas drop what they do not know.
export const indexDocumentSchema = z.object({
  name: packageNameSchema,
  // The scope that owns the package; for a flat name, the personal scope of the account that published it first.
  owner: scopeSchema,
  versions: z.array(indexVersionSchema),
  // True once the platform checks each published version of the package, so an empty platformChecks reads as
  // pending. A registry that checks nothing leaves it out, and a client then holds back every version of the package
  // as not-checked.
  isCheckedByPlatform: z.boolean().default(false),
});

export type IndexDocument = z.infer<typeof indexDocumentSchema>;

// accepted-elsewhere: the check that counts accepted the version under another toolchain than the one of the reader.
// not-checked: the registry does not check the package. Both are no values of the wire: a check never has them, so
// platformCheckStates stays closed.
export type VersionPlatformState = PlatformCheckState | 'accepted-elsewhere' | 'not-checked';

// The states that hold a version back unless the root waives its package.
export type UnacceptedVersionPlatformState = Exclude<VersionPlatformState, 'accepted'>;

// The one rule of which answer of a version counts: the one of the toolchain of the project, else the newest of the
// others. A reader without a toolchain, such as the website, passes null and takes the newest. null when no check has
// an answer.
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
export type VersionPlatformJudgment =
  | VersionPlatformJudgmentAccepted
  | VersionPlatformJudgmentAcceptedElsewhere
  | VersionPlatformJudgmentRefused
  | VersionPlatformJudgmentUnanswered;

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

// What the rule of resolvable versions reads of a version, so a row of the registry and an entry of this document
// both answer it.
export type ResolvableVersionCandidate = {
  version: Version;
  state: IndexVersion['state'];
  yank: { message: string; } | null;
};

// The one rule of which versions a new resolution may take: the package list, the package page, bell info, and the
// witness of a publish ask here.
export const isVersionResolvable = (version: ResolvableVersionCandidate): boolean =>
{
  return version.state === 'published' && version.yank === null;
};

// The version a reader sees as the current one of a package, null when no version is published and not yanked. It is
// the rule of latestVersion in the package list of the API, so the list, the package page, and bell info name the
// same version.
export const findNewestResolvableVersion = <TVersion extends ResolvableVersionCandidate>(
  versions: TVersion[],
): TVersion | null =>
{
  return findNewestVersion(versions.filter(isVersionResolvable));
};
