import type { PackageName } from './names.ts';
import type { RattleRevision, ToolchainTarget } from './toolchains.ts';
import type { Integrity, Version } from './versions.ts';

import { packageNameSchema } from './names.ts';
import { rattleRevisionSchema, toolchainTargetSchema } from './toolchains.ts';
import { hexDigestToIntegrity, integrityToHexDigest, versionSchema } from './versions.ts';

export const REGISTRY_BASE_PATH = '/registry';

const TARBALL_FOLDER = 'tarballs';
const TOOLCHAIN_FOLDER = 'toolchains';
const PROOF_KIT_FOLDER = 'proof-kits';
const TARBALL_EXTENSION = '.tgz';
const PROOF_KIT_EXTENSION = '.tar.zst';

// The key of a tarball in the registry bucket.
export const buildTarballKey = (name: PackageName, version: Version): string =>
{
  return `${TARBALL_FOLDER}/${name}/${version}${TARBALL_EXTENSION}`;
};

// The path below the origin of the registry at which every client reads a tarball.
export const buildTarballPath = (name: PackageName, version: Version): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildTarballKey(name, version)}`;
};

// The segments of a decoded path below a folder of the registry that ends in the extension, the extension cut from the
// last segment; null for a path below another folder or with another extension.
const splitArchivePath = (params: { path: string; folder: string; extension: string; }): string[] | null =>
{
  const folderPath = `${REGISTRY_BASE_PATH}/${params.folder}/`;

  if (!params.path.startsWith(folderPath) || !params.path.endsWith(params.extension))
  {
    return null;
  }

  return params.path.slice(folderPath.length, params.path.length - params.extension.length).split('/');
};

// The inverse of buildTarballPath on a decoded path; null for every path it does not build.
export const parseTarballPath = (path: string): { name: PackageName; version: Version; } | null =>
{
  const segments = splitArchivePath({ path: path, folder: TARBALL_FOLDER, extension: TARBALL_EXTENSION });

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
  return `${TOOLCHAIN_FOLDER}/${target}/${rattle}${TARBALL_EXTENSION}`;
};

// The path below the origin of the registry at which every client reads a toolchain archive.
export const buildToolchainArchivePath = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildToolchainArchiveKey(target, rattle)}`;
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

  return `${PROOF_KIT_FOLDER}/${params.target}/${params.rattle}/${digest}${PROOF_KIT_EXTENSION}`;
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

const parseToolchainArchivePath = (path: string): { target: ToolchainTarget; rattle: RattleRevision; } | null =>
{
  const segments = splitArchivePath({ path: path, folder: TOOLCHAIN_FOLDER, extension: TARBALL_EXTENSION });

  if (segments === null)
  {
    return null;
  }

  const [targetText, rattleText, ...rest] = segments;

  if (targetText === undefined || rattleText === undefined || rest.length > 0)
  {
    return null;
  }

  const target = toolchainTargetSchema.safeParse(targetText);
  const rattle = rattleRevisionSchema.safeParse(rattleText);

  if (!target.success || !rattle.success)
  {
    return null;
  }

  return { target: target.data, rattle: rattle.data };
};

const parseProofKitArchivePath = (path: string): {
  target: ToolchainTarget;
  rattle: RattleRevision;
  proofKitIntegrity: Integrity;
} | null =>
{
  const segments = splitArchivePath({ path: path, folder: PROOF_KIT_FOLDER, extension: PROOF_KIT_EXTENSION });

  if (segments === null)
  {
    return null;
  }

  const [targetText, rattleText, digestText, ...rest] = segments;

  if (targetText === undefined || rattleText === undefined || digestText === undefined || rest.length > 0)
  {
    return null;
  }

  const target = toolchainTargetSchema.safeParse(targetText);
  const rattle = rattleRevisionSchema.safeParse(rattleText);
  const proofKitIntegrity = hexDigestToIntegrity(digestText);

  if (!target.success || !rattle.success || proofKitIntegrity === null)
  {
    return null;
  }

  return { target: target.data, rattle: rattle.data, proofKitIntegrity: proofKitIntegrity };
};

// The inverse of every archive path above on a decoded path: the key of its archive in the registry bucket, or null for
// every path none of them builds.
export const parseRegistryArchivePath = (path: string): string | null =>
{
  const tarball = parseTarballPath(path);

  if (tarball !== null)
  {
    return buildTarballKey(tarball.name, tarball.version);
  }

  const toolchainArchive = parseToolchainArchivePath(path);

  if (toolchainArchive !== null)
  {
    return buildToolchainArchiveKey(toolchainArchive.target, toolchainArchive.rattle);
  }

  const proofKitArchive = parseProofKitArchivePath(path);

  if (proofKitArchive !== null)
  {
    return buildProofKitArchiveKey(proofKitArchive);
  }

  return null;
};
