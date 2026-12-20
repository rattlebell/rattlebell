import type { PackageName } from './names.ts';
import type { RattleRevision, ToolchainTarget } from './toolchains.ts';
import type { Integrity, Version } from './versions.ts';

import { packageNameSchema } from './names.ts';
import { integrityToHexDigest, versionSchema } from './versions.ts';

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

// The inverse of buildTarballPath on a decoded path; null for every path it does not build.
export const parseTarballPath = (path: string): { name: PackageName; version: Version; } | null =>
{
  const folderPath = `${REGISTRY_BASE_PATH}/${TARBALL_FOLDER}/`;

  if (!path.startsWith(folderPath) || !path.endsWith(TARBALL_EXTENSION))
  {
    return null;
  }

  const [nameText, fileName, ...rest] = path.slice(folderPath.length).split('/');

  if (nameText === undefined || fileName === undefined || rest.length > 0)
  {
    return null;
  }

  const name = packageNameSchema.safeParse(nameText);
  const version = versionSchema.safeParse(fileName.slice(0, -TARBALL_EXTENSION.length));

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
