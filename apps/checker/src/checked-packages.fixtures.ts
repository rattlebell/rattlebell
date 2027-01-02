import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { packPackageFiles } from '@rattlebell/archive/archive.fixtures';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { packageDocumentSchema } from '@rattlebell/contract/package-document';
import { buildSpecVersionEntry } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

export const parserName = packageNameSchema.parse('acme__parser');
export const parserVersion = versionSchema.parse('1.4.0');
export const textName = packageNameSchema.parse('core_text');
export const textVersion = versionSchema.parse('2.0.1');
export const grammarName = packageNameSchema.parse('acme__grammar');
export const grammarVersion = versionSchema.parse('0.3.0');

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

export const acceptedAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

export const refusedAnswer: CheckAnswer = {
  state: 'refused',
  cause: {
    kind: 'goals-unproved',
    goals: [{
      place: { path: 'src/lib.rt', line: 1, column: 1 },
      functionName: 'acme__parser::parse',
      message: 'a goal',
    }],
    goalCount: 1,
  },
};

// Of a check whose proof took files of entries and ended in any other way than accepted.
export const discardedAnswer: CheckAnswer = {
  state: 'undecided',
  cause: {
    kind: 'no-verdict',
    message:
      'the proof took files of earlier proofs and did not end accepted, so the check has to be made without them',
  },
};

export type CheckedPackage = {
  name: PackageName;
  version: Version;
  dependencies: Record<string, string>;
  tarball: Buffer;
  integrity: Integrity;
};

export const buildCheckedPackage = (params: {
  name: PackageName;
  version: Version;
  dependencies: Record<string, string>;
  // The fields of rattlebell.json the package states otherwise than the registry lists it.
  manifestChanges?: Record<string, unknown>;
  // Beside its manifest and its root file, each text by its path.
  extraFiles?: Record<string, string>;
}): CheckedPackage =>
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
    ...packPackageFiles(manifest, files),
  };
};

// acme__parser 1.4.0, the version under check, and core_text 2.0.1 below it.
export const buildParserPackages = (): { parser: CheckedPackage; text: CheckedPackage; } =>
{
  return {
    parser: buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [textName]: '^2.0.0' },
    }),
    text: buildCheckedPackage({ name: textName, version: textVersion, dependencies: {} }),
  };
};

// acme__parser 1.4.0 over two packages, acme__grammar 0.3.0 and core_text 2.0.1. The files given stand beside the
// manifest of acme__parser, or in the place of its root file.
export const buildGrammarPackages = (
  parserFiles: Record<string, string> = {},
): { parser: CheckedPackage; grammar: CheckedPackage; text: CheckedPackage; } =>
{
  return {
    parser: buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [grammarName]: '^0.3.0', [textName]: '^2.0.0' },
      extraFiles: parserFiles,
    }),
    grammar: buildCheckedPackage({ name: grammarName, version: grammarVersion, dependencies: {} }),
    text: buildParserPackages().text,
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
