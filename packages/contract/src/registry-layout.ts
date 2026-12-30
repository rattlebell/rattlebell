import { z } from 'zod';

import type { CompilerCommit, CompilerKey, CompilerTarget } from './compilers.ts';
import type {
  CompilerArchive,
  CompilerArchiveKind,
  ListedCompilerArchive,
  ProofKitArchive,
} from './listed-toolchains.ts';
import type { PackageName, ProgramName } from './names.ts';
import type { ListedProofKit, ProofKitIdentity, RattleRevision, ToolchainTarget } from './toolchains.ts';
import type { Integrity, Version } from './versions.ts';

import { compilerKeySchema, formatCompilerKey } from './compilers.ts';
import { packageNameSchema } from './names.ts';
import { RELEASES_URL } from './site.ts';
import { integrityToHexDigest, sha256HexDigestExpression, versionSchema } from './versions.ts';

export const REGISTRY_BASE_PATH = '/registry';

// The logs of the CDN keep of a request only its path, so a download in CI is told apart by a path of its own. The edge
// serves the same file at it.
export const REGISTRY_CI_BASE_PATH = `${REGISTRY_BASE_PATH}/ci`;

// The segments of the path of an archive below its folder, the extension cut from the last. A string is the SHA-256 of
// the file, as integrityToHexDigest gives it. A program and its license texts are no archives, but files of the same
// form.
type ArchiveSegments = {
  tarball: [PackageName, Version];
  cargoArchive: [PackageName, Version];
  toolchain: [CompilerTarget, CompilerCommit];
  proofKit: [CompilerTarget, CompilerCommit, string];
  compilerArchive: [CompilerKey, CompilerArchiveKind, string];
  program: [PackageName, Version, CompilerTarget, string, ProgramName];
  programLicenses: [PackageName, Version, string];
};

type ArchiveKind = keyof ArchiveSegments;

type ArchivePathForm = {
  folder: string;
  extension: string;
};

// toolchain and proofKit name a compiler by its commit alone, as bell up to 0.8.0 reads them; compilerArchive replaces
// both.
const archivePathForms: Record<ArchiveKind, ArchivePathForm> = {
  tarball: { folder: 'tarballs', extension: '.tgz' },
  // The ZIP that cargo-rattle downloads of a version, not the tarball bell installs; the package index names its path.
  cargoArchive: { folder: 'cargo-archives', extension: '.zip' },
  toolchain: { folder: 'toolchains', extension: '.tgz' },
  proofKit: { folder: 'proof-kits', extension: '.tar.zst' },
  compilerArchive: { folder: 'compilers', extension: '.tar.zst' },
  // Its name comes last, so a download saves it under that name.
  program: { folder: 'programs', extension: '' },
  programLicenses: { folder: 'program-licenses', extension: '.txt' },
};

type VersionArchivePath = {
  kind: 'tarball' | 'cargoArchive';
  name: PackageName;
  version: Version;
  isCi: boolean;
};

type VersionArchivePathForm = Pick<VersionArchivePath, 'kind' | 'isCi'> & { basePath: string; };

// Every path at which a client reads an archive of a version. cargo-rattle takes the path the package index names, so
// no download of its ZIP is known to be one of CI.
const versionArchivePathForms: VersionArchivePathForm[] = [
  { kind: 'tarball', basePath: REGISTRY_BASE_PATH, isCi: false },
  { kind: 'cargoArchive', basePath: REGISTRY_BASE_PATH, isCi: false },
  { kind: 'tarball', basePath: REGISTRY_CI_BASE_PATH, isCi: true },
];

const versionArchiveSegmentsSchema = z.tuple([packageNameSchema, versionSchema]);

const archiveDigestSchema = z.string().regex(sha256HexDigestExpression);

// The key of an archive in the registry bucket.
export const buildArchiveKey = <TKind extends ArchiveKind>(kind: TKind, segments: ArchiveSegments[TKind]): string =>
{
  const { folder, extension } = archivePathForms[kind];

  return `${folder}/${segments.join('/')}${extension}`;
};

// The path below the origin of the registry at which every client reads an archive.
export const buildArchivePath = <TKind extends ArchiveKind>(kind: TKind, segments: ArchiveSegments[TKind]): string =>
{
  return `${REGISTRY_BASE_PATH}/${buildArchiveKey(kind, segments)}`;
};

export const buildTarballKey = (name: PackageName, version: Version): string =>
{
  return buildArchiveKey('tarball', [name, version]);
};

export const buildTarballPath = (name: PackageName, version: Version): string =>
{
  return buildArchivePath('tarball', [name, version]);
};

export const buildCiTarballPath = (name: PackageName, version: Version): string =>
{
  return `${REGISTRY_CI_BASE_PATH}/${buildTarballKey(name, version)}`;
};

// The inverse of buildTarballPath, of buildCiTarballPath, and of buildArchivePath for a cargoArchive, on a decoded path;
// null for every path none of them builds.
export const parseVersionArchivePath = (path: string): VersionArchivePath | null =>
{
  for (const { kind, basePath, isCi } of versionArchivePathForms)
  {
    const { folder, extension } = archivePathForms[kind];
    const folderPath = `${basePath}/${folder}/`;

    if (path.startsWith(folderPath) && path.endsWith(extension))
    {
      const segments = versionArchiveSegmentsSchema.safeParse(
        path.slice(folderPath.length, path.length - extension.length).split('/'),
      );

      return segments.success
        ? { kind: kind, name: segments.data[0], version: segments.data[1], isCi: isCi }
        : null;
    }
  }

  return null;
};

// The inverse of buildTarballPath alone, so null for a path of CI too.
/** @deprecated Replaced by parseVersionArchivePath. */
export const parseTarballPath = (path: string): { name: PackageName; version: Version; } | null =>
{
  const archive = parseVersionArchivePath(path);

  return archive !== null && archive.kind === 'tarball' && !archive.isCi
    ? { name: archive.name, version: archive.version }
    : null;
};

// One proved program of a version. Its SHA-256 stands in the key, so the bytes behind a key never change.
export type StoredProgram = {
  packageName: PackageName;
  version: Version;
  target: CompilerTarget;
  integrity: Integrity;
  programName: ProgramName;
};

const listProgramSegments = (program: StoredProgram): ArchiveSegments['program'] =>
{
  return [
    program.packageName,
    program.version,
    program.target,
    integrityToHexDigest(program.integrity),
    program.programName,
  ];
};

export const buildProgramKey = (program: StoredProgram): string =>
{
  return buildArchiveKey('program', listProgramSegments(program));
};

// The path the package document names. A client reads it there, since it can change.
export const buildProgramPath = (program: StoredProgram): string =>
{
  return buildArchivePath('program', listProgramSegments(program));
};

// The license texts of one or more programs of a version, named by the SHA-256 of the text.
export type StoredProgramLicenses = Pick<StoredProgram, 'packageName' | 'version' | 'integrity'>;

const listProgramLicensesSegments = (licenses: StoredProgramLicenses): ArchiveSegments['programLicenses'] =>
{
  return [licenses.packageName, licenses.version, integrityToHexDigest(licenses.integrity)];
};

export const buildProgramLicensesKey = (licenses: StoredProgramLicenses): string =>
{
  return buildArchiveKey('programLicenses', listProgramLicensesSegments(licenses));
};

// The path the package document names, as buildProgramPath.
export const buildProgramLicensesPath = (licenses: StoredProgramLicenses): string =>
{
  return buildArchivePath('programLicenses', listProgramLicensesSegments(licenses));
};

// The SHA-256 of the build archive or the proof kit names it beside its compiler, so an archive packed anew takes a new
// key, and the bytes behind a key never change.
const listCompilerArchiveSegments = (archive: CompilerArchive): ArchiveSegments['compilerArchive'] =>
{
  return [formatCompilerKey(archive.compiler), archive.kind, integrityToHexDigest(archive.integrity)];
};

export const buildCompilerArchiveKey = (archive: CompilerArchive): string =>
{
  return buildArchiveKey('compilerArchive', listCompilerArchiveSegments(archive));
};

export const buildCompilerArchivePath = (archive: CompilerArchive): string =>
{
  return buildArchivePath('compilerArchive', listCompilerArchiveSegments(archive));
};

/** @deprecated Replaced by buildCompilerArchiveKey. */
export const buildToolchainArchiveKey = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return buildArchiveKey('toolchain', [target, rattle]);
};

/** @deprecated Replaced by buildCompilerArchivePath. */
export const buildToolchainArchivePath = (target: ToolchainTarget, rattle: RattleRevision): string =>
{
  return buildArchivePath('toolchain', [target, rattle]);
};

// A kit build may not be reproducible, so the SHA-256 of the kit archive, not of its toolchain, names it: a rebuilt kit
// takes a new key, and the bytes behind a key never change.
const listProofKitSegments = (proofKit: ProofKitIdentity): ArchiveSegments['proofKit'] =>
{
  return [proofKit.target, proofKit.rattle, integrityToHexDigest(proofKit.proofKitIntegrity)];
};

/** @deprecated Replaced by buildCompilerArchiveKey. */
export const buildProofKitArchiveKey = (proofKit: ProofKitIdentity): string =>
{
  return buildArchiveKey('proofKit', listProofKitSegments(proofKit));
};

/** @deprecated Replaced by buildCompilerArchivePath. */
export const buildProofKitArchivePath = (proofKit: ProofKitIdentity): string =>
{
  return buildArchivePath('proofKit', listProofKitSegments(proofKit));
};

export const buildReleaseAssetUrl = (tag: string, assetName: string): string =>
{
  return `${RELEASES_URL}/download/${tag}/${assetName}`;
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

// The tag of the release that holds the kit and, beside it, the build archive of its compiler: `proof-kit@`, the key of
// the compiler, and the SHA-256 of the kit, joined by the @ that parts the key too. So a kit packed anew takes a new
// release, and the bytes of the kit behind a tag never change; the tag fixes those of the kit alone.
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
export const buildCompilerProofKitReleaseAssetName = (archive: CompilerArchive): string =>
{
  return `${archive.kind}-${integrityToHexDigest(archive.integrity)}${archivePathForms.compilerArchive.extension}`;
};

export const buildCompilerProofKitReleaseAssetUrl = (proofKit: ProofKitArchive): string =>
{
  return buildReleaseAssetUrl(
    buildCompilerProofKitReleaseTag(proofKit),
    buildCompilerProofKitReleaseAssetName(proofKit),
  );
};

// Whether an asset holds the bytes of the archive, the kit or the build archive beside it. The publisher asks before it
// publishes a release and the registry before it sends a download there, so what one accepts the other accepts.
export const isCompilerProofKitReleaseAsset = (archive: ListedCompilerArchive, asset: ReleaseAsset): boolean =>
{
  return isSameReleaseAsset(asset, {
    name: buildCompilerProofKitReleaseAssetName(archive),
    sizeBytes: archive.sizeBytes,
    integrity: archive.integrity,
  });
};

// The tag of the release that holds the archive of the kit as its one asset. The SHA-256 of the kit stands in it, so a
// rebuilt kit takes a new release, and the bytes behind a tag never change.
/** @deprecated Replaced by buildCompilerProofKitReleaseTag. */
export const buildProofKitReleaseTag = (proofKit: ProofKitIdentity): string =>
{
  const digest = integrityToHexDigest(proofKit.proofKitIntegrity);

  return `proof-kit-${proofKit.target}-${proofKit.rattle}-${digest}`;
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
