import { z } from 'zod';

import type { Advisory } from './advisories.ts';
import type { DependencyCombination, PackageCheck, VersionCheckState } from './checks.ts';
import type { CompilerIdentity } from './compilers.ts';
import type { Version } from './versions.ts';

import { advisoryIdSchema, advisorySeveritySchema, findAffectedRange } from './advisories.ts';
import { knownPackageCheckMarkerSchema, packageCheckSchema } from './checks.ts';
import { DEFAULT_COMPILER_DISTRIBUTION, isSameCompiler, sortCompilersNewestFirst } from './compilers.ts';
import { lineRefusedCharacters } from './foreign-text.ts';
import { buildKnownListSchema } from './known-values.ts';
import { listPackageNames, packageNameSchema, scopeSchema } from './names.ts';
import { versionIdentitySchema } from './version-identity.ts';
import { findNewestVersion, integritySchema, rangeSchema, versionSchema } from './versions.ts';

// The message of a notice is one line.
export const versionNoticeRefusedCharacters = lineRefusedCharacters;

// The same for a text of several lines, such as the details of an advisory, which keeps its line feeds and tabs: whoever
// shows it sets each line apart from its own.
export const multilineNoticeRefusedCharacters = new RegExp(
  `(?![\\n\\t])${versionNoticeRefusedCharacters.source}`,
  versionNoticeRefusedCharacters.flags,
);

// What an owner says of a published version. Each kind of notice has a field of its own on the version, and a bell from
// before that kind drops the field. A bound here would refuse the whole document, so the route that sets the notice holds
// the message to its rule, and a reader takes the refused characters out of what it shows.
export const versionNoticeSchema = z.object({ message: z.string() });

export const versionYankSchema = versionNoticeSchema.extend({ yankedAt: z.iso.datetime() });

export type VersionYank = z.infer<typeof versionYankSchema>;

export const versionDeprecationSchema = versionNoticeSchema.extend({
  // The package to use instead, null when the owner names none.
  successor: packageNameSchema.nullable(),
  deprecatedAt: z.iso.datetime(),
});

export type VersionDeprecation = z.infer<typeof versionDeprecationSchema>;

// The message is the summary of the advisory, which holds the rest under its id.
export const versionAdvisorySchema = versionNoticeSchema.extend({
  id: advisoryIdSchema,
  severity: advisorySeveritySchema,
  // The first version without the weakness after this one, null while there is none.
  fixed: versionSchema.nullable(),
  publishedAt: z.iso.datetime(),
});

export type VersionAdvisory = z.infer<typeof versionAdvisorySchema>;

// One yanked version of a package, in every output that names one: the answer of a yank, and each locked yanked
// version an install reports.
export const yankedVersionSchema = versionIdentitySchema.extend({ yank: versionYankSchema });

export type YankedVersion = z.infer<typeof yankedVersionSchema>;

// A new way to publish adds a field of the document, never a value of this list: an older bell refuses a value
// it does not know.
export const publisherTokenKinds = ['cli', 'ci'] as const;

export type PublisherTokenKind = (typeof publisherTokenKinds)[number];

// Everything the registry says of a version but its checks, whose form differs between the two documents of a package.
export const publishedVersionSchema = z.object({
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
  // The URL the publisher wrote, of any scheme; a reader decides whether to link it. null when the manifest names none.
  repository: z.string().nullable(),
  keywords: z.array(z.string()),
  // null for a version that is not yanked. A yanked version stays published and downloadable and keeps its number;
  // a new resolution does not take it.
  yank: versionYankSchema.nullable(),
  // null for a version that is not deprecated, and where the registry sends none yet. A deprecated version resolves and
  // installs like any other.
  deprecation: versionDeprecationSchema.nullable().default(null),
  // What listVersionAdvisories gives for the version, so empty where the registry knows none. Left out where it sends no
  // advisories, which says nothing about the version. Never null: bell 0.14.0 refuses it, also in the store it shares
  // with a newer bell.
  advisories: z.array(versionAdvisorySchema).optional(),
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

export const packageVersionSchema = publishedVersionSchema.extend({
  // What the platform checked, unlike proof: at most one entry per compiler, in the order of toolchainListSchema,
  // without the entries of a distribution, a target, or a state this reader does not know. A check that is queued is
  // listed as pending, so a compiler without an entry has no check to come.
  checks: buildKnownListSchema({ entry: packageCheckSchema, marker: knownPackageCheckMarkerSchema }),
});

export type PackageVersion = z.infer<typeof packageVersionSchema>;

export const publishedPackageSchema = z.object({
  name: packageNameSchema,
  // The scope that owns the package; for a flat name, the personal scope of the account that published it first, or the
  // scope of the owner of the repository when a trusted publisher did.
  owner: scopeSchema,
});

// What the registry says about one package: computed from its rows at each read. It changes only by adding fields,
// so its schemas drop what they do not know.
export const packageDocumentSchema = publishedPackageSchema.extend({ versions: z.array(packageVersionSchema) });

export type PackageDocument = z.infer<typeof packageDocumentSchema>;

type AcceptedCheck = PackageCheck & { state: 'accepted'; };
type RefusedCheck = PackageCheck & { state: 'refused'; };
type UncheckableCheck = PackageCheck & { state: 'uncheckable'; };

type AnsweredCheck = AcceptedCheck | RefusedCheck | UncheckableCheck;

// Undecided is no answer: it says nothing about the version, so the answer of another compiler stands before it.
const isAnsweredCheck = (check: PackageCheck): check is AnsweredCheck =>
{
  switch (check.state)
  {
    case 'accepted':
    case 'refused':
    case 'uncheckable':
      return true;
    case 'pending':
    case 'undecided':
      return false;
  }
};

// Only the checks with a compiler of the distribution of the project count, or of the default one for a reader without
// a pin, who passes null: the answer of another distribution says nothing.
const listCountingChecks = (
  version: Pick<PackageVersion, 'checks'>,
  compiler: CompilerIdentity | null,
): PackageCheck[] =>
{
  const distribution = compiler?.distribution ?? DEFAULT_COMPILER_DISTRIBUTION;

  return version.checks.filter((check) => check.compiler.distribution === distribution);
};

// The check with the compiler of the project comes first, then the one with the newest compiler; null when none has an
// answer.
export const findCountingCheck = (
  version: Pick<PackageVersion, 'checks'>,
  compiler: CompilerIdentity | null,
): AnsweredCheck | null =>
{
  const answeredChecks = listCountingChecks(version, compiler).filter(isAnsweredCheck);
  const ownCheck = answeredChecks.find((check) => compiler !== null && isSameCompiler(check.compiler, compiler));

  return ownCheck ?? sortCompilersNewestFirst(answeredChecks)[0] ?? null;
};

// Why no check decides the version.
const getUnansweredState = (
  version: Pick<PackageVersion, 'checks'>,
  compiler: CompilerIdentity | null,
): 'pending' | 'undecided' | 'not-checked' =>
{
  const checks = listCountingChecks(version, compiler);

  if (checks.length === 0)
  {
    return 'not-checked';
  }

  return checks.some((check) => check.state === 'pending') ? 'pending' : 'undecided';
};

// The state of a version for a reader without a pin, which the lists of packages show. A project with a pin asks
// getVersionCheckJudgment.
export const getVersionCheckState = (version: Pick<PackageVersion, 'checks'>): VersionCheckState =>
{
  return findCountingCheck(version, null)?.state ?? getUnansweredState(version, null);
};

type VersionCheckJudgmentAccepted = {
  state: 'accepted';
  check: AcceptedCheck;
};

type VersionCheckJudgmentRefused = {
  state: 'refused';
  check: RefusedCheck;
};

type VersionCheckJudgmentUncheckable = {
  state: 'uncheckable';
  check: UncheckableCheck;
};

// Accepted with another compiler of the distribution than the one of the project.
type VersionCheckJudgmentAcceptedElsewhere = {
  state: 'accepted-elsewhere';
  check: AcceptedCheck;
  judgedCompiler: CompilerIdentity;
};

type VersionCheckJudgmentUnanswered = {
  state: 'pending' | 'undecided' | 'not-checked';
};

// The state of a version with the check that decides it, where one does. Every state but accepted holds the version
// back unless the root waives its package.
export type VersionCheckJudgment =
  | VersionCheckJudgmentAccepted
  | VersionCheckJudgmentRefused
  | VersionCheckJudgmentUncheckable
  | VersionCheckJudgmentAcceptedElsewhere
  | VersionCheckJudgmentUnanswered;

export const getVersionCheckJudgment = (
  version: Pick<PackageVersion, 'checks'>,
  compiler: CompilerIdentity | null,
): VersionCheckJudgment =>
{
  const check = findCountingCheck(version, compiler);

  if (check === null)
  {
    return { state: getUnansweredState(version, compiler) };
  }

  switch (check.state)
  {
    case 'accepted':
      if (compiler !== null && !isSameCompiler(check.compiler, compiler))
      {
        return { state: 'accepted-elsewhere', check: check, judgedCompiler: compiler };
      }

      return { state: 'accepted', check: check };
    case 'refused':
      return { state: 'refused', check: check };
    case 'uncheckable':
      return { state: 'uncheckable', check: check };
  }
};

// Those of the check that counts alone, since a combination proved with one compiler says nothing about another. Empty
// when nothing tells what the version was accepted with. It does not judge the state of the version: ask
// getVersionCheckJudgment first.
export const listCountingCombinations = (
  version: Pick<PackageVersion, 'dependencies' | 'checks'>,
  compiler: CompilerIdentity | null,
): DependencyCombination[] =>
{
  if (listPackageNames(version.dependencies).length === 0)
  {
    return [{}];
  }

  const check = findCountingCheck(version, compiler);

  return check?.state === 'accepted' ? check.acceptedCombinations : [];
};

// What the rule of resolvable versions reads of a version, so a row of the registry and an entry of this document
// both answer it.
export type ResolvableVersionCandidate = {
  version: Version;
  state: PackageVersion['state'];
  yank: { message: string; } | null;
};

// The one rule of which versions a new resolution may take: the package list, the package page, bell info, and the
// witness of a publish ask here.
export const isVersionResolvable = (version: ResolvableVersionCandidate): boolean =>
{
  return version.state === 'published' && version.yank === null;
};

// null for an unpublished version too: it keeps its deprecation in the document, but nobody installs it any more, so
// there is nothing left to advise against.
export const findPublishedDeprecation = (
  version: Pick<PackageVersion, 'state' | 'deprecation'>,
): VersionDeprecation | null =>
{
  return version.state === 'published' ? version.deprecation : null;
};

// The advisories of the package that stand and reach the version, in their order. The state of the version does not
// count, since a lockfile may still hold an unpublished one.
export const listVersionAdvisories = (version: Version, advisories: Advisory[]): VersionAdvisory[] =>
{
  return advisories.flatMap((advisory) =>
  {
    const range = advisory.withdrawnAt === null ? findAffectedRange(advisory.affected, version) : null;

    if (range === null)
    {
      return [];
    }

    return [{
      message: advisory.summary,
      id: advisory.id,
      severity: advisory.severity,
      fixed: range.fixed,
      publishedAt: advisory.publishedAt,
    }];
  });
};

// False also where the registry sent no word on advisories, which says nothing about the version.
export const isVersionAffected = (version: Pick<PackageVersion, 'advisories'>): boolean =>
{
  return (version.advisories ?? []).length > 0;
};

// The advisories a move from one version to another leaves behind, in their order. null is a version the project does
// not hold or the document does not list, which no advisory reaches.
export const listAdvisoriesLeftBehind = (
  left: Pick<PackageVersion, 'advisories'> | null,
  took: Pick<PackageVersion, 'advisories'> | null,
): VersionAdvisory[] =>
{
  const remainingIds = new Set((took?.advisories ?? []).map((advisory) => advisory.id));

  return (left?.advisories ?? []).filter((advisory) => !remainingIds.has(advisory.id));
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
