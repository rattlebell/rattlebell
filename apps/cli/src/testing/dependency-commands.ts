import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageAtVersion, PackageName } from '@rattlebell/contract/names';
import type {
  PackageDocument,
  PackageVersion,
  VersionAdvisory,
  VersionDeprecation,
  VersionYank,
} from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams, SpecPlatform } from '@rattlebell/contract/package-document.fixtures';
import type { Integrity, Range, Version } from '@rattlebell/contract/versions';

import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { getDirectDependencies, projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecAcceptedCheck,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';
import {
  findNewestSatisfyingVersion,
  integrityToHexDigest,
  isVersionSatisfying,
  versionSchema,
} from '@rattlebell/contract/versions';
import { vi } from 'vitest';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { InstallReport, PlannedChange } from '../commands/install.ts';
import type * as ReviewCapabilitiesModule from '../commands/review-capabilities.ts';
import type { JsonFileOutcome } from '../lib/json-file.ts';
import type { CrateLinkChanges } from '../lib/links.ts';
import type * as LinksModule from '../lib/links.ts';
import type * as LockfileModule from '../lib/lockfile.ts';
import type * as ProjectModule from '../lib/project.ts';
import type { PackageStore } from '../lib/store.ts';
import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { LockedVersionReport } from '../resolve/locked-versions.ts';
import type * as ResolveModule from '../resolve/resolve.ts';
import type { LocalPackage, PassedOverPackage, ReleaseAgeHold, WaitingFix } from '../resolve/resolve.ts';
import type { ReviewingCommandText } from '../toolchain/host.ts';
import type { SpecAgedVersion } from './package-documents.ts';

import { buildNotStoredError, formatDocumentText } from '../lib/offline.ts';
import { createPackageStore } from '../lib/store.ts';
import { emptyCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { parseJsonValue } from '../resolve/json-text.ts';
import { findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { buildSpecCommandContextFromFetch, readFixedSpecTime, SPEC_REGISTRY_URL } from './command-context.ts';
import { specListedRelease, specLockedRelease } from './compiler-release.ts';
import { specOfflineRun } from './offline-run.ts';
import { buildSpecAgedPackageDocument, buildSpecIntegrity } from './package-documents.ts';

type SpecWrite = 'record' | 'manifest' | 'lockfile' | 'package' | 'links';

type SpecTarballFault = 'not-found' | 'no-body';

type SpecStoreAdd = {
  name: PackageName;
  version: Version;
  expectedIntegrity: Integrity;
  archiveText: string;
};

type SpecReview = {
  commandText: ReviewingCommandText;
  change: PlannedChange;
  writesBefore: SpecWrite[];
};

// The disk, the registry, and the store of one spec, behind the fakes of the modules the commands call.
type SpecWorld = {
  manifest: ProjectManifest;
  // The answer of loadManifest instead of the manifest.
  manifestFailure: BellError | null;
  // The pin the manifest on the disk holds in the form of bell before 0.9.0, until a command writes the manifest.
  oldPin: string | null;
  lockfile: LockfileFormat2 | null;
  // Whether the lockfile on the disk has the format before 0.9.0, until a command writes it.
  hasOldLockfile: boolean;
  locals: Record<PackageName, LocalPackage>;
  // The answer of loadLocalPackages instead of the locals.
  localsFailure: BellError | null;
  resolutionError: BellError | null;
  // What the fake resolver answers as passed over, since the rule has its home in resolve/resolve.ts.
  resolutionPassedOver: PassedOverPackage[];
  // What it answers as held back by the minimum release age, for the same reason.
  resolutionReleaseAgeHold: ReleaseAgeHold | null;
  // And as the fixes that wait.
  resolutionWaitingFixes: WaitingFix[];
  documents: PackageDocument[];
  toolchains: ListedToolchain[];
  toolchainListReadCount: number;
  tarballFaults: Map<string, SpecTarballFault>;
  storedPackages: Set<string>;
  integrityMismatches: Set<string>;
  storeAdds: SpecStoreAdd[];
  // What a person does to the project while the next request of a document waits for its answer; it runs once.
  editDuringDocumentRead: (() => void) | null;
  documentReads: string[];
  tarballFetches: string[];
  savedManifests: ProjectManifest[];
  savedLockfiles: LockfileFormat2[];
  savedLinks: Record<PackageName, string>[];
  linkedProjectFolderPaths: string[];
  // The answer of the record of the project instead of its success.
  linkedProjectFailure: BellError | null;
  // What the fake of saveCrateLinks answers, since the rule of the changes has its home in lib/links.ts.
  linkChanges: CrateLinkChanges;
  // What the fake of reviewCapabilities answers, since its rule has its home in commands/review-capabilities.ts.
  capabilityReview: CapabilityReview;
  // The answer of that fake instead of its review.
  capabilityReviewFailure: BellError | null;
  // What a person does to the project while the next review runs; it runs once.
  editDuringReview: (() => void) | null;
  reviews: SpecReview[];
  writes: SpecWrite[];
  events: CommandEvent[];
};

export const SPEC_PROJECT_FOLDER_PATH = '/work/app';

const SPEC_STORE_FOLDER_PATH = '/store';

// A value of its own for each caller, so the world of a spec and the value a spec expects are never one object.
const buildEmptyCrateLinkChanges = (): CrateLinkChanges =>
{
  return { added: [], replaced: [], removed: [] };
};

export const emptyCrateLinkChanges = buildEmptyCrateLinkChanges();

export const emptyLockedVersionReport: LockedVersionReport = {
  yanks: { yanked: [], unchecked: [] },
  deprecated: [],
  advisories: { affected: [], unserved: [], fixCommand: null },
  youngFixes: [],
  platform: { unsafe: [] },
};

// Of an install that has nothing to say beside its packages.
export const emptyInstallReport: InstallReport = {
  ...emptyLockedVersionReport,
  passedOver: [],
  releaseAgeExclusion: null,
  waitingFixes: [],
};

export type SpecWaivingLists = {
  unsafeDependencies?: Record<string, string>;
  failedProofDependencies?: Record<string, string>;
};

export const buildSpecManifest = (
  dependencies: Record<string, string | { path: string; }>,
  waivingLists: SpecWaivingLists = {},
): ProjectManifest =>
{
  return projectManifestSchema.parse({
    name: 'app',
    version: '1.0.0',
    description: 'The application of the spec.',
    license: 'MIT',
    dependencies: dependencies,
    ...waivingLists,
  });
};

// The manifest of buildSpecManifest with the pin of specLockedRelease.
export const buildSpecPinnedManifest = (
  dependencies: Record<string, string>,
  waivingLists: SpecWaivingLists = {},
): ProjectManifest =>
{
  return {
    ...buildSpecManifest(dependencies, waivingLists),
    rattle: SPEC_PIN,
  };
};

const buildEmptySpecWorld = (): SpecWorld =>
{
  return {
    manifest: buildSpecManifest({}),
    manifestFailure: null,
    oldPin: null,
    lockfile: null,
    hasOldLockfile: false,
    locals: {},
    localsFailure: null,
    resolutionError: null,
    resolutionPassedOver: [],
    resolutionReleaseAgeHold: null,
    resolutionWaitingFixes: [],
    documents: [],
    toolchains: [specListedRelease],
    toolchainListReadCount: 0,
    tarballFaults: new Map(),
    storedPackages: new Set(),
    integrityMismatches: new Set(),
    storeAdds: [],
    editDuringDocumentRead: null,
    documentReads: [],
    tarballFetches: [],
    savedManifests: [],
    savedLockfiles: [],
    savedLinks: [],
    linkedProjectFolderPaths: [],
    linkedProjectFailure: null,
    linkChanges: buildEmptyCrateLinkChanges(),
    capabilityReview: emptyCapabilityReview,
    capabilityReviewFailure: null,
    editDuringReview: null,
    reviews: [],
    writes: [],
    events: [],
  };
};

export const specWorld: SpecWorld = buildEmptySpecWorld();

export const resetSpecWorld = (): void =>
{
  Object.assign(specWorld, buildEmptySpecWorld());
};

export const toSpecName = (text: string): PackageName =>
{
  return packageNameSchema.parse(text);
};

export const toSpecVersion = (text: string): Version =>
{
  return versionSchema.parse(text);
};

// Of the version of each package, by name.
export const listSpecPackagesAtVersions = (versions: Record<string, string>): PackageAtVersion[] =>
{
  return Object.entries(versions).map(([name, version]) =>
  {
    return { name: toSpecName(name), version: toSpecVersion(version) };
  });
};

const toPackageKey = (name: string, version: string): string =>
{
  return `${name}@${version}`;
};

// The store holds an archive under its integrity, so one version may stand in it once per integrity.
const toStoredPackageKey = (name: string, version: string, integrity: Integrity): string =>
{
  return `${toPackageKey(name, version)} ${integrity}`;
};

export const buildSpecLockfile = (packages: Record<string, LockedPackage>): LockfileFormat2 =>
{
  return { formatVersion: 2, packages: packages };
};

// The lockfile of a project with the manifest of buildSpecPinnedManifest.
export const buildSpecPinnedLockfile = (packages: Record<string, LockedPackage>): LockfileFormat2 =>
{
  return { ...buildSpecLockfile(packages), toolchain: specLockedRelease };
};

// The dependency names stand sorted, as the resolver writes them.
export const buildLockedRegistryPackage = (
  name: string,
  version: string,
  dependencyNames: string[] = [],
): LockedPackage =>
{
  return {
    source: 'registry',
    version: toSpecVersion(version),
    integrity: buildSpecIntegrity(name, version),
    dependencies: dependencyNames.map(toSpecName).toSorted(),
  };
};

// Each map is keyed by the version.
export type SpecPackageDocumentDetails = {
  dependencies?: Record<string, Record<string, string>>;
  yanks?: Record<string, VersionYank>;
  deprecations?: Record<string, VersionDeprecation>;
  // A version left out has none; null stands for a registry that sends no advisories.
  advisories?: Record<string, VersionAdvisory[] | null>;
  // A version left out reads as accepted.
  platforms?: Record<string, SpecPlatform>;
  // A version left out reads as published.
  states?: Record<string, PackageVersion['state']>;
};

// The document of one package with its versions, each with the ranges of its dependencies, its yank, its deprecation, its
// advisories, its platform state or checks, and whether it is published.
export const buildSpecPackageDocument = (
  name: string,
  versions: string[],
  details: SpecPackageDocumentDetails = {},
): PackageDocument =>
{
  const packageVersions = versions.map((version) =>
  {
    const versionParams: SpecPackageVersionParams = {
      name: name,
      version: version,
      integrity: buildSpecIntegrity(name, version),
      publishedAt: '2025-01-01T00:00:00.000Z',
      state: details.states?.[version] ?? 'published',
      dependencies: details.dependencies?.[version] ?? {},
      yank: details.yanks?.[version] ?? null,
      deprecation: details.deprecations?.[version] ?? null,
    };
    const advisories = details.advisories?.[version];
    const platform = details.platforms?.[version];

    if (advisories !== undefined)
    {
      versionParams.advisories = advisories;
    }

    if (platform !== undefined)
    {
      versionParams.platform = platform;
    }

    return buildSpecPackageVersion(versionParams);
  });

  return buildSpecPackageDocumentFromVersions({ name: name, versions: packageVersions });
};

// Adds the document of buildSpecPackageDocument to the registry of the spec.
export const publishSpecPackage = (name: string, versions: string[], details: SpecPackageDocumentDetails = {}): void =>
{
  specWorld.documents.push(buildSpecPackageDocument(name, versions, details));
};

// Adds a document whose versions have an age by the clock of buildSpecCommandContext.
export const publishSpecAgedPackage = (name: string, versions: SpecAgedVersion[]): void =>
{
  specWorld.documents.push(buildSpecAgedPackageDocument({ name: name, now: readFixedSpecTime(), versions: versions }));
};

// http 1.0.0 depends on json, and the platform accepted it with each of these combinations.
export const buildSpecHttpDocument = (acceptedCombinations: Record<string, string>[]): PackageDocument =>
{
  return buildSpecPackageDocument('http', ['1.0.0'], {
    dependencies: { '1.0.0': { json: '^1.0.0' } },
    platforms: { '1.0.0': [buildSpecAcceptedCheck(acceptedCombinations)] },
  });
};

export const specJsonDocument = buildSpecPackageDocument('json', ['1.0.0', '1.1.0']);

export const buildSpecLockedHttpWithJson = (jsonVersion: string): LockfileFormat2 =>
{
  return buildSpecLockfile({
    http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
    json: buildLockedRegistryPackage('json', jsonVersion),
  });
};

export const setSpecTarballFault = (name: string, version: string, fault: SpecTarballFault): void =>
{
  specWorld.tarballFaults.set(toPackageKey(name, version), fault);
};

// Without an integrity, the one the registry of the spec publishes and buildLockedRegistryPackage locks.
export const addSpecStoredPackage = (
  name: string,
  version: string,
  integrity: Integrity = buildSpecIntegrity(name, version),
): void =>
{
  specWorld.storedPackages.add(toStoredPackageKey(name, version, integrity));
};

export const setSpecIntegrityMismatch = (name: string, version: string): void =>
{
  specWorld.integrityMismatches.add(toPackageKey(name, version));
};

// Without an integrity, the folder of the archive the registry of the spec publishes.
export const getSpecStoreFolderPath = (
  name: string,
  version: string,
  integrity: Integrity = buildSpecIntegrity(name, version),
): string =>
{
  return `${SPEC_STORE_FOLDER_PATH}/${name}/${version}+${integrityToHexDigest(integrity)}`;
};

const buildFrozenError = (message: string): BellError =>
{
  return { code: 'lockfile-frozen', message: message, fix: 'Run `bell install --no-frozen-lockfile`.' };
};

const findLockedVersionThatFits = (locked: LockedPackage | undefined, range: Range): LockedPackage | null =>
{
  if (locked?.source !== 'registry')
  {
    return null;
  }

  return isVersionSatisfying(locked.version, range) ? locked : null;
};

const resolveSpecDependency = async (params: {
  name: PackageName;
  dependency: ProjectManifest['dependencies'][PackageName];
  locals: Record<PackageName, LocalPackage>;
  loadDocument: ResolveModule.LoadDocument;
  locked: LockfileFormat2 | null;
}): Promise<BellResult<LockedPackage>> =>
{
  if (typeof params.dependency !== 'string')
  {
    const local = params.locals[params.name];

    if (local === undefined)
    {
      throw new Error(`The spec world holds no local package ${params.name}.`);
    }

    return { success: true, value: { source: 'path', path: local.path, dependencies: [] } };
  }

  // Read also when the locked version stands, as the resolver does, so the specs see what the shared memo holds.
  const document = await params.loadDocument(params.name);
  const locked = findLockedVersionThatFits(params.locked?.packages[params.name], params.dependency);

  if (locked !== null)
  {
    return { success: true, value: locked };
  }

  if (!document.success)
  {
    return document;
  }

  const versions = document.value.versions.map((packageVersion) =>
  {
    return packageVersion.version;
  });
  const version = findNewestSatisfyingVersion(versions, params.dependency);

  if (version === null)
  {
    return {
      success: false,
      error: { code: 'version-unsatisfied', message: `No version of ${params.name} fits.`, fix: 'Pick another range.' },
    };
  }

  return { success: true, value: buildLockedRegistryPackage(params.name, version) };
};

// A resolver of the direct dependencies alone: a locked version that still fits stands, else the newest that fits. It
// counts no version as too young.
export const fakeResolveModule: Pick<
  typeof ResolveModule,
  'loadNeededReleaseAgeExclusions' | 'resolveDependencies'
> = {
  loadNeededReleaseAgeExclusions: () =>
  {
    return Promise.resolve({ success: true, value: { entries: [], releasedNames: new Set() } });
  },
  resolveDependencies: async (params) =>
  {
    if (specWorld.resolutionError !== null)
    {
      return { success: false, error: specWorld.resolutionError };
    }

    const packages: LockfileFormat2['packages'] = {};

    for (const [name, dependency] of Object.entries(getDirectDependencies(params.root)))
    {
      const locked = await resolveSpecDependency({
        name: toSpecName(name),
        dependency: dependency,
        locals: params.locals,
        loadDocument: params.loadDocument,
        locked: params.locked,
      });

      if (!locked.success)
      {
        return locked;
      }

      packages[toSpecName(name)] = locked.value;
    }

    return {
      success: true,
      value: {
        lockfile: { formatVersion: 2, packages: packages },
        requirements: [],
        passedOver: specWorld.resolutionPassedOver,
        releaseAgeHold: specWorld.resolutionReleaseAgeHold,
        waitingFixes: specWorld.resolutionWaitingFixes,
      },
    };
  },
};

const actualProjectModule = await vi.importActual<typeof ProjectModule>('../lib/project.ts');

// The manifest on the disk of the spec, whatever its pin.
const readSpecManifest = (): JsonFileOutcome<ProjectManifest> =>
{
  return parseJsonValue(
    specWorld.oldPin === null ? specWorld.manifest : { ...specWorld.manifest, rattle: specWorld.oldPin },
    projectManifestSchema,
  );
};

export const fakeProjectModule: typeof ProjectModule = {
  ...actualProjectModule,
  runWithProjectWrite: (_folderPath, run) => run(),
  loadManifestOutcome: () =>
  {
    return Promise.resolve(readSpecManifest());
  },
  loadManifest: (folderPath) =>
  {
    return Promise.resolve(
      specWorld.manifestFailure === null
        ? actualProjectModule.projectOutcomeToResult(folderPath, readSpecManifest())
        : { success: false, error: specWorld.manifestFailure },
    );
  },
  findProjectFolderPath: () =>
  {
    return Promise.resolve({ success: true, value: SPEC_PROJECT_FOLDER_PATH });
  },
  loadProject: () =>
  {
    const manifest = actualProjectModule.projectOutcomeToResult(SPEC_PROJECT_FOLDER_PATH, readSpecManifest());

    return Promise.resolve(
      manifest.success
        ? { success: true, value: { folderPath: SPEC_PROJECT_FOLDER_PATH, manifest: manifest.value } }
        : manifest,
    );
  },
  loadLocalPackages: () =>
  {
    return Promise.resolve(
      specWorld.localsFailure === null
        ? { success: true, value: specWorld.locals }
        : { success: false, error: specWorld.localsFailure },
    );
  },
  saveManifest: (params) =>
  {
    specWorld.manifest = params.manifest;
    specWorld.oldPin = null;
    specWorld.savedManifests.push(params.manifest);
    specWorld.writes.push('manifest');

    return Promise.resolve({ success: true, value: null });
  },
};

const actualLockfileModule = await vi.importActual<typeof LockfileModule>('../lib/lockfile.ts');

// The lockfile on the disk of the spec, whatever its format.
const readSpecLockfile = (): JsonFileOutcome<LockfileFormat2> =>
{
  if (specWorld.hasOldLockfile)
  {
    return parseJsonValue({ formatVersion: 1, packages: {} }, lockfileFormat2Schema);
  }

  return specWorld.lockfile === null ? { kind: 'absent' } : { kind: 'parsed', value: specWorld.lockfile };
};

export const fakeLockfileModule: typeof LockfileModule = {
  ...actualLockfileModule,
  loadLockfileOutcome: () =>
  {
    return Promise.resolve(readSpecLockfile());
  },
  loadLockfile: (projectFolderPath) =>
  {
    return Promise.resolve(actualLockfileModule.lockfileOutcomeToResult(projectFolderPath, readSpecLockfile()));
  },
  saveLockfile: (params) =>
  {
    specWorld.lockfile = params.lockfile;
    specWorld.hasOldLockfile = false;
    specWorld.savedLockfiles.push(params.lockfile);
    specWorld.writes.push('lockfile');

    return Promise.resolve({ success: true, value: null });
  },
  validateFrozenLockfile: (params) =>
  {
    if (params.lockfile === null)
    {
      return buildFrozenError('The project holds no lockfile.');
    }

    const pin = params.rootManifest.rattle;

    if (pin !== null && findLockedToolchain(params.lockfile.toolchain ?? null, pin) === null)
    {
      return buildFrozenError('The lockfile holds no toolchain of the pin.');
    }

    const lockedPackages = params.lockfile.packages;
    const dependencies = Object.entries(getDirectDependencies(params.rootManifest));
    const fits = dependencies.length === Object.keys(lockedPackages).length
      && dependencies.every(([name, dependency]) =>
      {
        const locked = lockedPackages[toSpecName(name)];

        if (typeof dependency !== 'string')
        {
          return locked?.source === 'path';
        }

        return findLockedVersionThatFits(locked, dependency) !== null;
      });

    return fits ? null : buildFrozenError('The lockfile no longer fits the manifest.');
  },
};

// The mock of lib/links.ts adds the actual module: that one imports lib/project.ts, whose mock waits for this file.
export const fakeLinkFunctions: Pick<typeof LinksModule, 'saveCrateLinks'> = {
  saveCrateLinks: (params) =>
  {
    specWorld.savedLinks.push(params.targetFolderPaths);
    specWorld.writes.push('links');

    return Promise.resolve({ success: true, value: specWorld.linkChanges });
  },
};

export const fakeReviewModule: typeof ReviewCapabilitiesModule = {
  reviewCapabilities: ({ change, commandText }) =>
  {
    specWorld.reviews.push({ commandText: commandText, change: change, writesBefore: [...specWorld.writes] });

    const edit = specWorld.editDuringReview;

    specWorld.editDuringReview = null;
    edit?.();

    return Promise.resolve(
      specWorld.capabilityReviewFailure === null
        ? { success: true, value: specWorld.capabilityReview }
        : { success: false, error: specWorld.capabilityReviewFailure },
    );
  },
};

const gatherArchiveText = async (archive: AsyncIterable<unknown>): Promise<string> =>
{
  const chunks: Buffer[] = [];

  for await (const chunk of archive)
  {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }

  return Buffer.concat(chunks).toString('utf8');
};

// The store of SPEC_STORE_FOLDER_PATH, whose writes the install specs make reach the spec world instead.
const specPackageStore: PackageStore = {
  ...createPackageStore(SPEC_STORE_FOLDER_PATH),
  has: (params) =>
  {
    return Promise.resolve(
      specWorld.storedPackages.has(toStoredPackageKey(params.name, params.version, params.integrity)),
    );
  },
  add: async (params) =>
  {
    const archiveText = await gatherArchiveText(params.archive);
    const key = toPackageKey(params.name, params.version);

    specWorld.storeAdds.push({
      name: params.name,
      version: params.version,
      expectedIntegrity: params.expectedIntegrity,
      archiveText: archiveText,
    });

    if (specWorld.integrityMismatches.has(key))
    {
      return {
        success: false,
        error: { code: 'integrity-mismatch', message: `The tarball of ${key} does not match.`, fix: 'Report it.' },
      };
    }

    specWorld.storedPackages.add(toStoredPackageKey(params.name, params.version, params.expectedIntegrity));
    specWorld.writes.push('package');

    return {
      success: true,
      value: { folderPath: getSpecStoreFolderPath(params.name, params.version, params.expectedIntegrity) },
    };
  },
  getPackageFolderPath: (params) =>
  {
    return getSpecStoreFolderPath(params.name, params.version, params.integrity);
  },
  saveLinkedProject: (projectFolderPath) =>
  {
    if (specWorld.linkedProjectFailure !== null)
    {
      return Promise.resolve({ success: false, error: specWorld.linkedProjectFailure });
    }

    specWorld.linkedProjectFolderPaths.push(projectFolderPath);
    specWorld.writes.push('record');

    return Promise.resolve({ success: true, value: null });
  },
};

const answerTarballRequest = (key: string): Response =>
{
  const fault = specWorld.tarballFaults.get(key);

  if (fault === 'not-found')
  {
    return new Response(null, { status: 404 });
  }

  if (fault === 'no-body')
  {
    return new Response(null, { status: 200 });
  }

  return new Response(`tarball of ${key}`, { status: 200 });
};

const answerSpecRequest = (url: string): Response =>
{
  if (url === `${SPEC_REGISTRY_URL}/api/v1/toolchain-list`)
  {
    specWorld.toolchainListReadCount += 1;

    return Response.json({ toolchains: specWorld.toolchains });
  }

  for (const document of specWorld.documents)
  {
    if (url === `${SPEC_REGISTRY_URL}/api/v1/packages/${document.name}/document`)
    {
      const edit = specWorld.editDuringDocumentRead;

      specWorld.documentReads.push(document.name);
      specWorld.editDuringDocumentRead = null;
      edit?.();

      return Response.json(document);
    }

    for (const packageVersion of document.versions)
    {
      if (url === `${SPEC_REGISTRY_URL}${buildTarballPath(document.name, packageVersion.version)}`)
      {
        const key = toPackageKey(document.name, packageVersion.version);

        specWorld.tarballFetches.push(key);

        return answerTarballRequest(key);
      }
    }
  }

  return Response.json({ code: 'not-found', message: `Nothing at ${url}.`, fix: 'Publish it.' }, { status: 404 });
};

const toSpecUrl = (input: string | URL | Request): string =>
{
  return input instanceof Request ? input.url : String(input);
};

const specFetch = (input: string | URL | Request): Promise<Response> =>
{
  return Promise.resolve(answerSpecRequest(toSpecUrl(input)));
};

// The registry of the world, whose contracts come from fetchContracts, such as the fetch of the fakeRegistry.
export const buildSpecContractsFetch = (fetchContracts: typeof fetch): typeof fetch =>
{
  return (input, init) =>
  {
    return toSpecUrl(input).endsWith('/contracts') ? fetchContracts(input, init) : specFetch(input);
  };
};

// By default, a registry that serves no contracts.
export const buildSpecCommandContext = (
  env: Record<string, string> = {},
  fetchFromRegistry: typeof fetch = specFetch,
): CommandContext =>
{
  return buildSpecCommandContextFromFetch({
    cwd: `${SPEC_PROJECT_FOLDER_PATH}/src`,
    env: env,
    fetch: fetchFromRegistry,
    store: specPackageStore,
    report: (event) =>
    {
      specWorld.events.push(event);
    },
  });
};

// Of a run offline whose store holds the published documents alone.
export const buildSpecOfflineCommandContext = (): CommandContext =>
{
  const context = buildSpecCommandContext();

  return {
    ...context,
    offline: specOfflineRun,
    registry: {
      ...context.registry,
      packages: {
        ...context.registry.packages,
        getPackageDocument: (request) =>
        {
          const document = specWorld.documents.find((published) => published.name === request.name);

          return Promise.resolve(
            document === undefined
              ? { success: false, error: buildNotStoredError([formatDocumentText(toSpecName(request.name))]) }
              : { success: true, value: document },
          );
        },
      },
    },
  };
};
