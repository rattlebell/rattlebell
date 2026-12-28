import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { buildGzipTarball } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { packageDocumentSchema } from '@rattlebell/contract/package-document';
import { buildSpecVersionEntry } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

export const parserName = packageNameSchema.parse('acme__parser');
export const parserVersion = versionSchema.parse('1.4.0');
export const textName = packageNameSchema.parse('core_text');
export const textVersion = versionSchema.parse('2.0.1');

export const checkIdentity = {
  name: parserName,
  version: parserVersion,
  compiler: buildSpecFoundationCompiler(),
};

export const checkerEnvironmentVariables: Record<string, string> = {
  PLATFORM_CHECK_RUN_ID: 'run-7f3a',
  PLATFORM_CHECK_NAME: checkIdentity.name,
  PLATFORM_CHECK_VERSION: checkIdentity.version,
  PLATFORM_CHECK_COMPILER: formatCompilerKey(checkIdentity.compiler),
  PLATFORM_CHECK_TIMEOUT_SECONDS: '3600',
  PLATFORM_CHECK_REGISTRY_URL: 'https://registry.example.com',
  PLATFORM_CHECK_REGISTRY_BUCKET_NAME: 'registry-objects',
  PLATFORM_CHECK_RESULTS_BUCKET_NAME: 'platform-check-results',
  PLATFORM_CHECK_RESULT_FOLDER: 'runs/2026-12-21',
  AWS_REGION: 'eu-central-1',
};

export const specIntegrities = {
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
};

export const acceptedAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

export type CheckedPackage = {
  name: PackageName;
  version: Version;
  dependencies: Record<string, string>;
  tarball: Buffer;
  integrity: Integrity;
};

// The tarball of a package with the manifest and the files, each text by its path.
export const packPackageFiles = async (
  manifest: Record<string, unknown>,
  files: Record<string, string>,
): Promise<Pick<CheckedPackage, 'tarball' | 'integrity'>> =>
{
  const packedFiles = { [MANIFEST_FILE_NAME]: JSON.stringify(manifest), ...files };
  const tarball = await buildGzipTarball({ files: packedFiles, entryPaths: Object.keys(packedFiles) });

  return { tarball: tarball, integrity: computeIntegrity(tarball) };
};

export const buildCheckedPackage = async (params: {
  name: PackageName;
  version: Version;
  dependencies: Record<string, string>;
  // The fields of rattlebell.json the package states otherwise than the registry lists it.
  manifestChanges?: Record<string, unknown>;
  // Beside its manifest and its root file, each text by its path.
  extraFiles?: Record<string, string>;
}): Promise<CheckedPackage> =>
{
  const manifest = {
    name: params.name,
    version: params.version,
    description: 'A package of a spec.',
    license: 'MIT',
    dependencies: params.dependencies,
    ...params.manifestChanges,
  };
  const files = { 'src/lib.rt': `// The root of ${params.name}.\n`, ...params.extraFiles };

  return {
    name: params.name,
    version: params.version,
    dependencies: params.dependencies,
    ...await packPackageFiles(manifest, files),
  };
};

// acme__parser 1.4.0, the version under check, and core_text 2.0.1 below it.
export const buildParserPackages = async (): Promise<{ parser: CheckedPackage; text: CheckedPackage; }> =>
{
  return {
    parser: await buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [textName]: '^2.0.0' },
    }),
    text: await buildCheckedPackage({ name: textName, version: textVersion, dependencies: {} }),
  };
};

export const buildSpecPackageDocument = (
  checkedPackage: Pick<CheckedPackage, 'name' | 'version' | 'dependencies' | 'integrity'> & { sizeBytes: number; },
  state: 'published' | 'unpublished' = 'published',
): PackageDocument =>
{
  return packageDocumentSchema.parse({
    name: checkedPackage.name,
    owner: 'acme',
    versions: [
      buildSpecVersionEntry(checkedPackage.version, {
        state: state,
        integrity: checkedPackage.integrity,
        sizeBytes: checkedPackage.sizeBytes,
        dependencies: checkedPackage.dependencies,
      }),
    ],
  });
};
