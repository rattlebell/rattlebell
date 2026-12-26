import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { buildGzipTarball } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { packageDocumentSchema } from '@rattlebell/contract/package-document';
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

export type CheckedPackage = {
  name: PackageName;
  version: Version;
  dependencies: Record<string, string>;
  tarball: Buffer;
  integrity: Integrity;
};

export const buildCheckedPackage = async (params: {
  name: PackageName;
  version: Version;
  dependencies: Record<string, string>;
  // The fields of rattlebell.json the package states otherwise than the registry lists it.
  manifestChanges?: Record<string, unknown>;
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
  const files = { 'rattlebell.json': JSON.stringify(manifest), 'src/lib.rt': `// The root of ${params.name}.\n` };
  const tarball = await buildGzipTarball({ files: files, entryPaths: Object.keys(files) });

  return {
    name: params.name,
    version: params.version,
    dependencies: params.dependencies,
    tarball: tarball,
    integrity: computeIntegrity(tarball),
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
    versions: [{
      version: checkedPackage.version,
      state: state,
      integrity: checkedPackage.integrity,
      sizeBytes: checkedPackage.sizeBytes,
      publishedAt: '2026-12-01T00:00:00.000Z',
      dependencies: checkedPackage.dependencies,
      description: 'A package of a spec.',
      license: 'MIT',
      targets: [],
      proof: null,
      repository: null,
      keywords: [],
      yank: null,
      publisher: null,
      trustedPublisher: null,
      checks: [],
    }],
  });
};
