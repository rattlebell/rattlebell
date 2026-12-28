import type {
  listedProgramSchema,
  packageCheckSchema,
  VersionCheckState,
  withheldProgramCauseSchema,
} from '@rattlebell/contract/checks';
import type { CompilerIdentity, CompilerTarget } from '@rattlebell/contract/compilers';
import type {
  PackageDocument,
  PackageVersion,
  VersionDeprecation,
  VersionYank,
} from '@rattlebell/contract/package-document';
import type { Integrity } from '@rattlebell/contract/versions';
import type { z } from 'zod';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  packageDocumentSchema,
  packageVersionSchema,
  versionDeprecationSchema,
} from '@rattlebell/contract/package-document';

import type { VersionRefusalNotAccepted } from '../resolve/version-refusals.ts';

// The compiler of specLockedRelease in compiler-release.ts.
export const specCompiler: CompilerIdentity = buildSpecFoundationCompiler();

// An older release, for a version the platform accepted with another compiler than the one of the project.
export const specOtherCompiler: CompilerIdentity = buildSpecFoundationCompiler(
  '0.1.0-preview.2',
  'fedcba9876543210fedcba9876543210fedcba98',
);

// null for a cause bell does not know.
export type SpecWithheldProgramCause = z.input<typeof withheldProgramCauseSchema> | null;

type SpecWithheldProgram = {
  name: string;
  target: CompilerTarget;
  state: 'withheld';
  cause: SpecWithheldProgramCause;
};

type SpecServedProgram = Extract<z.input<typeof listedProgramSchema>, { state: 'served'; }>;

export type SpecProgramSet = {
  // The versions below the package that the programs belong to.
  dependencies: Record<string, string>;
  programs: (SpecServedProgram | SpecWithheldProgram)[];
};

type SpecProgramCheck = {
  compiler: CompilerIdentity;
  state: 'accepted';
  acceptedCombinations: Record<string, string>[];
  programSets: SpecProgramSet[];
};

export type SpecPackageCheck = z.input<typeof packageCheckSchema> | SpecProgramCheck;

// What the platform says of a version: a state for the one check that reads as it, or the checks themselves.
export type SpecPlatform = VersionCheckState | SpecPackageCheck[];

export type SpecPackageVersionParams = {
  name: string;
  version: string;
  integrity: string;
  publishedAt: string;
  state?: PackageVersion['state'];
  dependencies?: Record<string, string>;
  repository?: string | null;
  keywords?: string[];
  yank?: VersionYank | null;
  deprecation?: VersionDeprecation | null;
  publisher?: PackageVersion['publisher'];
  // Accepted when left out.
  platform?: SpecPlatform;
};

export type SpecPackageDocumentParams = {
  name: string;
  versions: PackageVersion[];
};

// The check of a version the platform accepted with each of the given combinations of the versions below it.
export const buildSpecAcceptedCheck = (
  acceptedCombinations: Record<string, string>[],
  compiler: CompilerIdentity = specCompiler,
): SpecPackageCheck =>
{
  return { compiler: compiler, state: 'accepted', acceptedCombinations: acceptedCombinations };
};

// The check of a version the platform accepted with the combination of each set, whose programs the registry lists.
export const buildSpecProgramCheck = (
  programSets: SpecProgramSet[],
  compiler: CompilerIdentity = specCompiler,
): SpecPackageCheck =>
{
  return {
    compiler: compiler,
    state: 'accepted',
    acceptedCombinations: programSets.map((set) => set.dependencies),
    programSets: programSets,
  };
};

const SPEC_PROGRAM_INTEGRITY = `sha256-${'P'.repeat(42)}A=`;

// A program with a file, at paths that name it and its target. A spec that serves the file gives its hash and size.
export const buildSpecServedProgram = (params: {
  name: string;
  target?: CompilerTarget;
  integrity?: string;
  sizeBytes?: number;
}): SpecServedProgram =>
{
  const target = params.target ?? 'x86_64-linux';

  return {
    name: params.name,
    target: target,
    state: 'served',
    integrity: params.integrity ?? SPEC_PROGRAM_INTEGRITY,
    sizeBytes: params.sizeBytes ?? 1000,
    path: `/api/programs/${target}/${params.name}`,
    licensesPath: `/api/programs/${target}/${params.name}/licenses`,
  };
};

export const buildSpecWithheldProgram = (params: {
  name: string;
  target?: CompilerTarget;
  cause: SpecWithheldProgramCause;
}): SpecWithheldProgram =>
{
  return { name: params.name, target: params.target ?? 'x86_64-linux', state: 'withheld', cause: params.cause };
};

// The checks of a version the platform accepted with the other compiler alone, whatever stands below it.
export const specAcceptedElsewhere: SpecPackageCheck[] = [buildSpecAcceptedCheck([{}], specOtherCompiler)];

// Why a project of specCompiler does not take such a version.
export const specAcceptedElsewhereRefusal: VersionRefusalNotAccepted = {
  kind: 'not-accepted',
  state: 'accepted-elsewhere',
  acceptedCompiler: specOtherCompiler,
  judgedCompiler: specCompiler,
};

// A state stands for one check of a single compiler, so the version reads as it. The empty combination contradicts no
// version below, so a case about anything else needs to list none.
const buildPackageChecks = (platform: SpecPlatform): SpecPackageCheck[] =>
{
  if (Array.isArray(platform))
  {
    return platform;
  }

  switch (platform)
  {
    case 'not-checked':
      return [];
    case 'accepted':
      return [buildSpecAcceptedCheck([{}])];
    case 'pending':
    case 'refused':
    case 'undecided':
    case 'uncheckable':
      return [{ compiler: specCompiler, state: platform }];
  }
};

// One version of a package document of a spec: each field a case leaves out takes a fixed value, and the schema
// brands the rest.
export const buildSpecPackageVersion = (params: SpecPackageVersionParams): PackageVersion =>
{
  return packageVersionSchema.parse({
    version: params.version,
    state: params.state ?? 'published',
    integrity: params.integrity,
    sizeBytes: 100,
    publishedAt: params.publishedAt,
    dependencies: params.dependencies ?? {},
    description: `The package ${params.name}.`,
    license: 'MIT',
    targets: [],
    proof: null,
    checks: buildPackageChecks(params.platform ?? 'accepted'),
    repository: params.repository ?? null,
    keywords: params.keywords ?? [],
    yank: params.yank ?? null,
    deprecation: params.deprecation ?? null,
    publisher: params.publisher ?? null,
    trustedPublisher: null,
  });
};

export const specDeprecation: VersionDeprecation = versionDeprecationSchema.parse({
  message: 'No longer maintained.',
  successor: 'acme__fetch',
  deprecatedAt: '2026-12-01T00:00:00.000Z',
});

// The package document of a spec, owned by acme.
export const buildSpecPackageDocumentFromVersions = (params: SpecPackageDocumentParams): PackageDocument =>
{
  return packageDocumentSchema.parse({ name: params.name, owner: 'acme', versions: params.versions });
};

// Differs for each name and version, so a spec sees which archive a lock or a request means.
export const buildSpecIntegrity = (name: string, version: string): Integrity =>
{
  return computeIntegrity(Buffer.from(`${name}@${version}`));
};

const HOUR_MS = 3_600_000;

// Older than every minimum release age of a spec.
export const SPEC_OLD_HOURS_AGO = 1000;

export type SpecAgedVersion = Omit<SpecPackageVersionParams, 'name' | 'integrity' | 'publishedAt'> & {
  // How long before now it was published; SPEC_OLD_HOURS_AGO when left out.
  hoursAgo?: number;
};

// The package document of a spec about the age of versions, each with the integrity of buildSpecIntegrity.
export const buildSpecAgedPackageDocument = (params: {
  name: string;
  now: Date;
  versions: SpecAgedVersion[];
}): PackageDocument =>
{
  return buildSpecPackageDocumentFromVersions({
    name: params.name,
    versions: params.versions.map(({ hoursAgo = SPEC_OLD_HOURS_AGO, ...version }) =>
    {
      return buildSpecPackageVersion({
        ...version,
        name: params.name,
        integrity: buildSpecIntegrity(params.name, version.version),
        publishedAt: new Date(params.now.getTime() - hoursAgo * HOUR_MS).toISOString(),
      });
    }),
  });
};
