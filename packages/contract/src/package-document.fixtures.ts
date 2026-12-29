import type { z } from 'zod';

import type {
  listedProgramSchema,
  packageCheckSchema,
  VersionCheckState,
  withheldProgramCauseSchema,
} from './checks.ts';
import type { CompilerIdentity, CompilerTarget } from './compilers.ts';
import type {
  PackageDocument,
  PackageVersion,
  VersionAdvisory,
  VersionDeprecation,
  VersionYank,
} from './package-document.ts';

import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import {
  packageDocumentSchema,
  packageVersionSchema,
  versionAdvisorySchema,
  versionDeprecationSchema,
} from './package-document.ts';

// The compiler of specLockedRelease in apps/cli/src/testing/compiler-release.ts.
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
  integrity?: string;
  publishedAt?: string;
  state?: PackageVersion['state'];
  dependencies?: Record<string, string>;
  description?: string;
  repository?: string | null;
  keywords?: string[];
  yank?: VersionYank | null;
  deprecation?: VersionDeprecation | null;
  // None known when left out; null for a registry that sends no advisories.
  advisories?: VersionAdvisory[] | null;
  publisher?: PackageVersion['publisher'];
  trustedPublisher?: PackageVersion['trustedPublisher'];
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

// One version of a package document of a spec: each field a case leaves out takes a fixed value, most of them that of
// buildSpecVersionEntry, and the schema brands the rest.
export const buildSpecPackageVersion = (params: SpecPackageVersionParams): PackageVersion =>
{
  const { name, version, platform = 'accepted', advisories = [], ...fields } = params;

  return packageVersionSchema.parse(buildSpecVersionEntry(version, {
    description: `The package ${name}.`,
    license: 'MIT',
    ...fields,
    advisories: advisories ?? undefined,
    checks: buildPackageChecks(platform),
  }));
};

export const specDeprecation: VersionDeprecation = versionDeprecationSchema.parse({
  message: 'No longer maintained.',
  successor: 'acme__fetch',
  deprecatedAt: '2026-12-01T00:00:00.000Z',
});

// An advisory as a version it reaches lists it, fixed in 1.4.2 when no field says otherwise.
export const buildSpecVersionAdvisory = (fields: object = {}): VersionAdvisory =>
{
  return versionAdvisorySchema.parse({
    message: 'A crafted path escapes the folder it is joined to.',
    id: 'RATTLEBELL-2026-0001',
    severity: 'high',
    fixed: '1.4.2',
    publishedAt: '2026-12-01T10:00:00.000Z',
    ...fields,
  });
};

// The package document of a spec, owned by acme.
export const buildSpecPackageDocumentFromVersions = (params: SpecPackageDocumentParams): PackageDocument =>
{
  return packageDocumentSchema.parse({ name: params.name, owner: 'acme', versions: params.versions });
};

// A version of a package document before its parse, so a spec can also give it what the schema refuses.
export const buildSpecVersionEntry = (version: string, fields: object = {}): object =>
{
  return {
    version: version,
    state: 'published',
    integrity: `sha256-${'A'.repeat(43)}=`,
    sizeBytes: 100,
    publishedAt: '2026-01-01T00:00:00.000Z',
    dependencies: {},
    description: 'An HTTP parser.',
    license: 'Apache-2.0 OR MIT',
    targets: [],
    proof: null,
    repository: null,
    keywords: [],
    yank: null,
    deprecation: null,
    advisories: [],
    publisher: null,
    trustedPublisher: null,
    checks: [],
    ...fields,
  };
};
