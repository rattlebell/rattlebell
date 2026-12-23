import { z } from 'zod';

import type { PackageName } from './names.ts';
import type { RattleRevision, TestedToolchainTarget, ToolchainTarget } from './toolchains.ts';
import type { Integrity, Version } from './versions.ts';

import { packageNameSchema } from './names.ts';
import { rattleRevisionSchema, testedToolchainTargetSchema, toolchainTargetSchema } from './toolchains.ts';
import { integrityToHexDigest, versionSchema } from './versions.ts';

export const REGISTRY_BASE_PATH = '/registry';

type ArchivePathForm = {
  folder: string;
  extension: string;
  // One schema per segment below the folder, the extension cut from the last.
  segmentSchemas: z.ZodType[];
};

const hexDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

const archivePathForms: Record<'tarball' | 'toolchain' | 'testedToolchain' | 'proofKit', ArchivePathForm> = {
  tarball: { folder: 'tarballs', extension: '.tgz', segmentSchemas: [packageNameSchema, versionSchema] },
  toolchain: { folder: 'toolchains', extension: '.tgz', segmentSchemas: [toolchainTargetSchema, rattleRevisionSchema] },
  testedToolchain: {
    folder: 'tested-toolchains',
    extension: '.tgz',
    segmentSchemas: [testedToolchainTargetSchema, rattleRevisionSchema, hexDigestSchema],
  },
  proofKit: {
    folder: 'proof-kits',
    extension: '.tar.zst',
    segmentSchemas: [toolchainTargetSchema, rattleRevisionSchema, hexDigestSchema],
  },
};

// The key of a tarball in the registry bucket.
export const buildTarballKey = (name: PackageName, version: Version): string =>
{
  return `${archivePathForms.tarball.folder}/${name}/${version}${archivePathForms.tarball.extension}`;
};

// The path below the origin of the registry at which every client reads a tarball.
export const buildTarballPath = (name: PackageName, version: Version): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildTarballKey(name, version)}`;
};

// The segments of a decoded path below the folder of the form that ends in its extension, the extension cut from the
// last segment; null for a path below another folder or with another extension.
const splitArchivePath = (path: string, form: ArchivePathForm): string[] | null =>
{
  const folderPath = `${REGISTRY_BASE_PATH}/${form.folder}/`;

  if (!path.startsWith(folderPath) || !path.endsWith(form.extension))
  {
    return null;
  }

  return path.slice(folderPath.length, path.length - form.extension.length).split('/');
};

// The inverse of buildTarballPath on a decoded path; null for every path it does not build.
export const parseTarballPath = (path: string): { name: PackageName; version: Version; } | null =>
{
  const segments = splitArchivePath(path, archivePathForms.tarball);

  if (segments === null)
  {
    return null;
  }

  const [nameText, versionText, ...rest] = segments;

  if (nameText === undefined || versionText === undefined || rest.length > 0)
  {
    return null;
  }

  const name = packageNameSchema.safeParse(nameText);
  const version = versionSchema.safeParse(versionText);

  if (!name.success || !version.success)
  {
    return null;
  }

  return { name: name.data, version: version.data };
};

// The key of a toolchain archive in the registry bucket.
export const buildToolchainArchiveKey = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return `${archivePathForms.toolchain.folder}/${target}/${rattle}${archivePathForms.toolchain.extension}`;
};

// The path below the origin of the registry at which every client reads a toolchain archive.
export const buildToolchainArchivePath = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildToolchainArchiveKey(target, rattle)}`;
};

// The key of the archive of a tested toolchain in the registry bucket. Several ports, and several commits of one port,
// stand on one commit of Rattle, so the SHA-256 of the archive names it, and the bytes behind a key never change.
export const buildTestedToolchainArchiveKey = (params: {
  target: TestedToolchainTarget;
  rattle: RattleRevision;
  integrity: Integrity;
}): string =>
{
  const form = archivePathForms.testedToolchain;

  return `${form.folder}/${params.target}/${params.rattle}/${integrityToHexDigest(params.integrity)}${form.extension}`;
};

// The path below the origin of the registry at which every client reads the archive of a tested toolchain.
export const buildTestedToolchainArchivePath = (params: {
  target: TestedToolchainTarget;
  rattle: RattleRevision;
  integrity: Integrity;
}): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildTestedToolchainArchiveKey(params)}`;
};

// The key of a proof kit archive in the registry bucket. A kit build may not be reproducible, so the SHA-256 of the kit
// archive, not of its toolchain, names it: a rebuilt kit takes a new key, and the bytes behind a key never change.
export const buildProofKitArchiveKey = (params: {
  target: ToolchainTarget;
  rattle: RattleRevision;
  proofKitIntegrity: Integrity;
}): string =>
{
  const digest = integrityToHexDigest(params.proofKitIntegrity);

  return `${archivePathForms.proofKit.folder}/${params.target}/${params.rattle}/${digest}${archivePathForms.proofKit.extension}`;
};

// The path below the origin of the registry at which every client reads a proof kit archive.
export const buildProofKitArchivePath = (params: {
  target: ToolchainTarget;
  rattle: RattleRevision;
  proofKitIntegrity: Integrity;
}): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildProofKitArchiveKey(params)}`;
};

const isArchivePathOfForm = (path: string, form: ArchivePathForm): boolean =>
{
  const segments = splitArchivePath(path, form);

  if (segments === null || segments.length !== form.segmentSchemas.length)
  {
    return false;
  }

  return form.segmentSchemas.every((schema, i) =>
  {
    return schema.safeParse(segments[i]).success;
  });
};

// The inverse of every archive path above on a decoded path: the key of its archive in the registry bucket, or null for
// every path none of them builds. No segment schema rewrites its text, so the key is the path below the registry.
export const parseRegistryArchivePath = (path: string): string | null =>
{
  const isArchivePath = Object.values(archivePathForms).some((form) =>
  {
    return isArchivePathOfForm(path, form);
  });

  if (!isArchivePath)
  {
    return null;
  }

  return path.slice(`${REGISTRY_BASE_PATH}/`.length);
};
