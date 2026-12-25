import { z } from 'zod';

import type { CompilerArchive, ListedProofKitArchive, ProofKitArchive } from './listed-toolchains.ts';
import type { PackageName } from './names.ts';
import type { ListedProofKit, ProofKitIdentity, RattleRevision, ToolchainTarget } from './toolchains.ts';
import type { Integrity, Version } from './versions.ts';

import { compilerCommitSchema, compilerKeySchema, compilerTargetSchema, formatCompilerKey } from './compilers.ts';
import { compilerArchiveKinds } from './listed-toolchains.ts';
import { packageNameSchema } from './names.ts';
import { buildGithubRepositoryUrl, PUBLIC_REPOSITORY } from './site.ts';
import { integrityToHexDigest, versionSchema } from './versions.ts';

export const REGISTRY_BASE_PATH = '/registry';

type ArchivePathForm = {
  folder: string;
  extension: string;
  // One schema per segment below the folder, the extension cut from the last.
  segmentSchemas: z.ZodType[];
};

// The SHA-256 of an archive, as integrityToHexDigest gives it.
const archiveDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

type ArchiveKind = 'tarball' | 'cargoArchive' | 'toolchain' | 'proofKit' | 'compilerArchive';

// toolchain and proofKit name a compiler by its commit alone, as bell up to 0.8.0 reads them; compilerArchive replaces
// both.
const archivePathForms: Record<ArchiveKind, ArchivePathForm> = {
  tarball: { folder: 'tarballs', extension: '.tgz', segmentSchemas: [packageNameSchema, versionSchema] },
  cargoArchive: { folder: 'cargo-archives', extension: '.zip', segmentSchemas: [packageNameSchema, versionSchema] },
  toolchain: { folder: 'toolchains', extension: '.tgz', segmentSchemas: [compilerTargetSchema, compilerCommitSchema] },
  proofKit: {
    folder: 'proof-kits',
    extension: '.tar.zst',
    segmentSchemas: [compilerTargetSchema, compilerCommitSchema, archiveDigestSchema],
  },
  compilerArchive: {
    folder: 'compilers',
    extension: '.tar.zst',
    segmentSchemas: [compilerKeySchema, z.enum(compilerArchiveKinds), archiveDigestSchema],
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

// The key in the registry bucket of the ZIP that cargo-rattle downloads of a version.
export const buildCargoArchiveKey = (name: PackageName, version: Version): string =>
{
  return `${archivePathForms.cargoArchive.folder}/${name}/${version}${archivePathForms.cargoArchive.extension}`;
};

// The path below the origin of the registry at which cargo-rattle reads that ZIP; the package index names it.
export const buildCargoArchivePath = (name: PackageName, version: Version): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildCargoArchiveKey(name, version)}`;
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

// The key of the build archive or the proof kit of a compiler in the registry bucket. The SHA-256 of the archive names
// it beside its compiler, so an archive packed anew takes a new key, and the bytes behind a key never change.
export const buildCompilerArchiveKey = (archive: CompilerArchive): string =>
{
  const { folder, extension } = archivePathForms.compilerArchive;
  const digest = integrityToHexDigest(archive.integrity);

  return `${folder}/${formatCompilerKey(archive.compiler)}/${archive.kind}/${digest}${extension}`;
};

// The path below the origin of the registry at which every client reads an archive of a compiler.
export const buildCompilerArchivePath = (archive: CompilerArchive): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildCompilerArchiveKey(archive)}`;
};

// The key of a toolchain archive in the registry bucket.
/** @deprecated Replaced by buildCompilerArchiveKey. */
export const buildToolchainArchiveKey = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return `${archivePathForms.toolchain.folder}/${target}/${rattle}${archivePathForms.toolchain.extension}`;
};

// The path below the origin of the registry at which every client reads a toolchain archive.
/** @deprecated Replaced by buildCompilerArchivePath. */
export const buildToolchainArchivePath = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildToolchainArchiveKey(target, rattle)}`;
};

// The key of a proof kit archive in the registry bucket. A kit build may not be reproducible, so the SHA-256 of the kit
// archive, not of its toolchain, names it: a rebuilt kit takes a new key, and the bytes behind a key never change.
/** @deprecated Replaced by buildCompilerArchiveKey. */
export const buildProofKitArchiveKey = (proofKit: ProofKitIdentity): string =>
{
  const digest = integrityToHexDigest(proofKit.proofKitIntegrity);

  return `${archivePathForms.proofKit.folder}/${proofKit.target}/${proofKit.rattle}/${digest}${archivePathForms.proofKit.extension}`;
};

// The path below the origin of the registry at which every client reads a proof kit archive.
/** @deprecated Replaced by buildCompilerArchivePath. */
export const buildProofKitArchivePath = (proofKit: ProofKitIdentity): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildProofKitArchiveKey(proofKit)}`;
};

const buildReleaseAssetUrl = (tag: string, assetName: string): string =>
{
  const releasesUrl = `${buildGithubRepositoryUrl(PUBLIC_REPOSITORY)}/releases`;

  return `${releasesUrl}/download/${tag}/${assetName}`;
};

// An asset as the REST API of GitHub answers it. The digest is `sha256:<hex>`, or null where GitHub holds none.
type ReleaseAsset = {
  name: string;
  sizeBytes: number;
  digest: string | null;
};

const isSameReleaseAsset = (
  asset: ReleaseAsset,
  archive: { name: string; sizeBytes: number; integrity: Integrity; },
): boolean =>
{
  return asset.name === archive.name
    && asset.sizeBytes === archive.sizeBytes
    && asset.digest === `sha256:${integrityToHexDigest(archive.integrity)}`;
};

// The tag of the release that holds the archive of the kit as its one asset: `proof-kit@`, the key of the compiler, and
// the SHA-256 of the kit, joined by the @ that parts the key too. So a kit packed anew takes a new release, and the
// bytes behind a tag never change.
export const buildCompilerProofKitReleaseTag = (proofKit: ProofKitArchive): string =>
{
  return `${proofKit.kind}@${formatCompilerKey(proofKit.compiler)}@${integrityToHexDigest(proofKit.integrity)}`;
};

// Whether buildCompilerProofKitReleaseTag builds the tag for some kit. The publisher of the kits deletes a release of
// such a tag once the registry lists no kit of it, and touches no other release. A tag of a compiler this code does not
// know is no such tag, since the list of the toolchains drops the entries this code does not know too.
export const isCompilerProofKitReleaseTag = (tag: string): boolean =>
{
  const match = /^proof-kit@(.+)@([^@]+)$/u.exec(tag);

  return match !== null
    && compilerKeySchema.safeParse(match[1]).success
    && archiveDigestSchema.safeParse(match[2]).success;
};

// Without the key of the compiler, since GitHub rewrites an @ in the name of an asset.
export const buildCompilerProofKitReleaseAssetName = (proofKit: ProofKitArchive): string =>
{
  return `${proofKit.kind}-${integrityToHexDigest(proofKit.integrity)}${archivePathForms.compilerArchive.extension}`;
};

export const buildCompilerProofKitReleaseAssetUrl = (proofKit: ProofKitArchive): string =>
{
  return buildReleaseAssetUrl(
    buildCompilerProofKitReleaseTag(proofKit),
    buildCompilerProofKitReleaseAssetName(proofKit),
  );
};

// Whether an asset holds the bytes of the kit. The publisher asks before it publishes a release and the registry before
// it sends a download there, so what one accepts the other accepts.
export const isCompilerProofKitReleaseAsset = (kit: ListedProofKitArchive, asset: ReleaseAsset): boolean =>
{
  return isSameReleaseAsset(asset, {
    name: buildCompilerProofKitReleaseAssetName(kit),
    sizeBytes: kit.sizeBytes,
    integrity: kit.integrity,
  });
};

const PROOF_KIT_RELEASE_TAG_PREFIX = 'proof-kit-';

// The tag of the release that holds the archive of the kit as its one asset. The SHA-256 of the kit stands in it, so a
// rebuilt kit takes a new release, and the bytes behind a tag never change.
/** @deprecated Replaced by buildCompilerProofKitReleaseTag. */
export const buildProofKitReleaseTag = (proofKit: ProofKitIdentity): string =>
{
  const digest = integrityToHexDigest(proofKit.proofKitIntegrity);

  return `${PROOF_KIT_RELEASE_TAG_PREFIX}${proofKit.target}-${proofKit.rattle}-${digest}`;
};

const hasSegmentsOfForm = (form: ArchivePathForm, segments: string[]): boolean =>
{
  return segments.length === form.segmentSchemas.length && form.segmentSchemas.every((schema, i) =>
  {
    return schema.safeParse(segments[i]).success;
  });
};

// Whether buildProofKitReleaseTag builds the tag for some kit. The publisher of the kits deletes a release of such a tag
// once the registry lists no kit of it, and touches no other release. A tag of a target or a commit form this code does
// not know is no such tag, since the list of the toolchains drops the entries this code does not know too.
/** @deprecated Replaced by isCompilerProofKitReleaseTag. */
export const isProofKitReleaseTag = (tag: string): boolean =>
{
  if (!tag.startsWith(PROOF_KIT_RELEASE_TAG_PREFIX))
  {
    return false;
  }

  // A target may hold a hyphen itself, the commit and the SHA-256 never do.
  const match = /^(.+)-([^-]+)-([^-]+)$/u.exec(tag.slice(PROOF_KIT_RELEASE_TAG_PREFIX.length));

  return match !== null && hasSegmentsOfForm(archivePathForms.proofKit, match.slice(1));
};

/** @deprecated Replaced by buildCompilerProofKitReleaseAssetName. */
export const buildProofKitReleaseAssetName = (proofKit: ProofKitIdentity): string =>
{
  return `${buildProofKitReleaseTag(proofKit)}${archivePathForms.proofKit.extension}`;
};

/** @deprecated Replaced by buildCompilerProofKitReleaseAssetUrl. */
export const buildProofKitReleaseAssetUrl = (proofKit: ProofKitIdentity): string =>
{
  return buildReleaseAssetUrl(buildProofKitReleaseTag(proofKit), buildProofKitReleaseAssetName(proofKit));
};

/** @deprecated Replaced by isCompilerProofKitReleaseAsset. */
export const isProofKitReleaseAsset = (kit: ListedProofKit, asset: ReleaseAsset): boolean =>
{
  return isSameReleaseAsset(asset, {
    name: buildProofKitReleaseAssetName(kit),
    sizeBytes: kit.sizeBytes,
    integrity: kit.proofKitIntegrity,
  });
};

const isArchivePathOfForm = (path: string, form: ArchivePathForm): boolean =>
{
  const segments = splitArchivePath(path, form);

  return segments !== null && hasSegmentsOfForm(form, segments);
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
