import { describe, expect, it } from 'vitest';

import type { CompilerArchive, ListedCompilerArchive, ListedProofKitArchive } from './listed-toolchains.ts';
import type { ListedProofKit } from './toolchains.ts';

import {
  buildSpecAnthropicCompiler,
  buildSpecFoundationCompiler,
  SPEC_ANTHROPIC_COMMIT,
  SPEC_FOUNDATION_COMMIT,
  SPEC_FOUNDATION_VERSION,
} from './compilers.fixtures.ts';
import { formatCompilerKey } from './compilers.ts';
import { packageNameSchema } from './names.ts';
import {
  buildArchiveKey,
  buildArchivePath,
  buildCompilerArchiveKey,
  buildCompilerArchivePath,
  buildCompilerProofKitReleaseAssetName,
  buildCompilerProofKitReleaseAssetUrl,
  buildCompilerProofKitReleaseTag,
  buildProofKitArchiveKey,
  buildProofKitArchivePath,
  buildProofKitReleaseAssetName,
  buildProofKitReleaseAssetUrl,
  buildProofKitReleaseTag,
  buildTarballKey,
  buildTarballPath,
  buildToolchainArchiveKey,
  buildToolchainArchivePath,
  isCompilerProofKitReleaseAsset,
  isCompilerProofKitReleaseTag,
  isProofKitReleaseAsset,
  isProofKitReleaseTag,
  parseRegistryArchivePath,
  parseTarballPath,
} from './registry-layout.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { integritySchema, versionSchema } from './versions.ts';

const RATTLE_REVISION = rattleRevisionSchema.parse('0123456789abcdef0123456789abcdef01234567');

const PROOF_KIT_INTEGRITY = integritySchema.parse('sha256-QjmWZPf5/iM6T/dqIXiEgIzJ3a9LYGdq67Nswew/3Ho=');
const PROOF_KIT_HEX_DIGEST = '42399664f7f9fe233a4ff76a217884808cc9ddaf4b60676aebb36cc1ec3fdc7a';

const FOUNDATION_KEY = `rattle-foundation@${SPEC_FOUNDATION_VERSION}@${SPEC_FOUNDATION_COMMIT}@x86_64-linux`;

describe('parseTarballPath', () =>
{
  it.each([
    { case: 'a flat name', name: 'file_path', version: '1.2.3' },
    { case: 'a scoped name', name: 'acme__file_path', version: '0.1.0' },
    { case: 'a version with a prerelease', name: 'file_path', version: '2.0.0-rc.1' },
  ])('takes back the name and the version of $case', (testCase) =>
  {
    const name = packageNameSchema.parse(testCase.name);
    const version = versionSchema.parse(testCase.version);

    expect(parseTarballPath(buildTarballPath(name, version))).toEqual({ name: name, version: version });
  });

  it.each([
    '/registry/tarballs/file_path/1.2.3.tar.gz',
    '/registry/tarballs/file_path/1.2.3',
    '/registry/tarballs/file_path/extra/1.2.3.tgz',
    '/registry/tarballs/1.2.3.tgz',
    '/registry/tarballs/',
    '/registry/other/file_path/1.2.3.tgz',
    '/api/v1/packages/file_path/index',
    'registry/tarballs/file_path/1.2.3.tgz',
    '/registry/tarballs/File_Path/1.2.3.tgz',
    '/registry/tarballs/@acme/file_path/1.2.3.tgz',
    '/registry/tarballs/file_path/v1.2.3.tgz',
    '/registry/tarballs/file_path/1.2.3+build.5.tgz',
    '/registry/tarballs/file_path/.tgz',
    '',
  ])('answers null for %j, which is no tarball', (path) =>
  {
    expect(parseTarballPath(path)).toBeNull();
  });
});

describe('buildToolchainArchiveKey', () =>
{
  it('keys the archive by its target and its commit in the folder toolchains', () =>
  {
    const key = buildToolchainArchiveKey('x86_64-linux', RATTLE_REVISION);

    expect(key).toBe(`toolchains/x86_64-linux/${RATTLE_REVISION}.tgz`);
  });
});

describe('buildToolchainArchivePath', () =>
{
  it('serves the archive below the registry, at a path parseTarballPath takes for no tarball', () =>
  {
    const path = buildToolchainArchivePath('x86_64-linux', RATTLE_REVISION);

    expect(path).toBe(`/registry/toolchains/x86_64-linux/${RATTLE_REVISION}.tgz`);
    expect(parseTarballPath(path)).toBeNull();
  });
});

describe('buildProofKitArchiveKey', () =>
{
  it('keys the archive by the target and the commit of its toolchain and by its own SHA-256 in hex', () =>
  {
    const key = buildProofKitArchiveKey({
      target: 'x86_64-linux',
      rattle: RATTLE_REVISION,
      proofKitIntegrity: PROOF_KIT_INTEGRITY,
    });

    expect(key).toBe(`proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tar.zst`);
  });
});

describe('buildProofKitArchivePath', () =>
{
  it('serves the archive below the registry, at a path parseTarballPath takes for no tarball', () =>
  {
    const path = buildProofKitArchivePath({
      target: 'x86_64-linux',
      rattle: RATTLE_REVISION,
      proofKitIntegrity: PROOF_KIT_INTEGRITY,
    });

    expect(path).toBe(`/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tar.zst`);
    expect(parseTarballPath(path)).toBeNull();
  });
});

describe('the release of a proof kit', () =>
{
  const kit: ListedProofKit = {
    target: 'x86_64-linux',
    rattle: RATTLE_REVISION,
    proofKitIntegrity: PROOF_KIT_INTEGRITY,
    sizeBytes: 401_792_428,
  };
  const tag = `proof-kit-x86_64-linux-${RATTLE_REVISION}-${PROOF_KIT_HEX_DIGEST}`;
  const asset = { name: `${tag}.tar.zst`, sizeBytes: 401_792_428, digest: `sha256:${PROOF_KIT_HEX_DIGEST}` };

  it('is tagged by the target and the commit of the toolchain and by the SHA-256 of the kit', () =>
  {
    expect(buildProofKitReleaseTag(kit)).toBe(tag);
    expect(isProofKitReleaseTag(tag)).toBe(true);
  });

  it.each([
    'cli-v0.7.0',
    `v1-${tag}`,
    `${tag}\n`,
    `${tag}-1`,
    'proof-kit-',
    `proof-kit-${RATTLE_REVISION}-${PROOF_KIT_HEX_DIGEST}`,
    `proof-kit-aarch64-linux-${RATTLE_REVISION}-${PROOF_KIT_HEX_DIGEST}`,
    `proof-kit-x86_64-linux-1.0.0-${PROOF_KIT_HEX_DIGEST}`,
    `proof-kit-x86_64-linux-${RATTLE_REVISION.slice(1)}-${PROOF_KIT_HEX_DIGEST}`,
    `proof-kit-x86_64-linux-${RATTLE_REVISION}-${PROOF_KIT_HEX_DIGEST.toUpperCase()}`,
    `proof-kit-x86_64-linux-${RATTLE_REVISION}-${PROOF_KIT_HEX_DIGEST.slice(1)}`,
  ])('has no tag of the form %j', (otherTag) =>
  {
    expect(isProofKitReleaseTag(otherTag)).toBe(false);
  });

  it('holds one asset named as the tag, at the download address of the public repository', () =>
  {
    expect(buildProofKitReleaseAssetName(kit)).toBe(`${tag}.tar.zst`);
    expect(buildProofKitReleaseAssetUrl(kit)).toBe(
      `https://github.com/rattlebell/rattlebell/releases/download/${tag}/${tag}.tar.zst`,
    );
  });

  it('accepts the asset with the name, the size, and the SHA-256 of the kit', () =>
  {
    expect(isProofKitReleaseAsset(kit, asset)).toBe(true);
  });

  it.each([
    { case: 'another name', asset: { ...asset, name: 'proof-kit.tar.zst' } },
    { case: 'another size', asset: { ...asset, sizeBytes: 401_792_427 } },
    { case: 'another digest', asset: { ...asset, digest: `sha256:${'0'.repeat(64)}` } },
    { case: 'a digest without its algorithm', asset: { ...asset, digest: PROOF_KIT_HEX_DIGEST } },
    { case: 'no digest', asset: { ...asset, digest: null } },
  ])('refuses an asset with $case', (testCase) =>
  {
    expect(isProofKitReleaseAsset(kit, testCase.asset)).toBe(false);
  });
});

describe('buildCompilerArchiveKey', () =>
{
  it.each(['build', 'proof-kit'] as const)('keys the archive %s by its compiler and its own SHA-256 in hex', (kind) =>
  {
    const archive = { compiler: buildSpecFoundationCompiler(), kind: kind, integrity: PROOF_KIT_INTEGRITY };

    expect(buildCompilerArchiveKey(archive))
      .toBe(`compilers/${FOUNDATION_KEY}/${kind}/${PROOF_KIT_HEX_DIGEST}.tar.zst`);
  });
});

describe('the release of the proof kit of a compiler', () =>
{
  const kit: ListedProofKitArchive = {
    compiler: buildSpecFoundationCompiler(),
    kind: 'proof-kit',
    integrity: PROOF_KIT_INTEGRITY,
    sizeBytes: 401_792_428,
  };
  const tag = `proof-kit@${FOUNDATION_KEY}@${PROOF_KIT_HEX_DIGEST}`;
  const assetName = `proof-kit-${PROOF_KIT_HEX_DIGEST}.tar.zst`;
  const asset = { name: assetName, sizeBytes: 401_792_428, digest: `sha256:${PROOF_KIT_HEX_DIGEST}` };

  it.each([
    { compiler: buildSpecFoundationCompiler(), tag: tag },
    {
      compiler: buildSpecAnthropicCompiler(),
      tag: `proof-kit@anthropic@${SPEC_ANTHROPIC_COMMIT}@x86_64-linux@${PROOF_KIT_HEX_DIGEST}`,
    },
  ])('is tagged $tag', (testCase) =>
  {
    expect(buildCompilerProofKitReleaseTag({ ...kit, compiler: testCase.compiler })).toBe(testCase.tag);
    expect(isCompilerProofKitReleaseTag(testCase.tag)).toBe(true);
  });

  it.each([
    'cli-v0.7.0',
    `v1-${tag}`,
    `${tag}\n`,
    `${tag}@1`,
    'proof-kit@',
    `proof-kit-x86_64-linux-${RATTLE_REVISION}-${PROOF_KIT_HEX_DIGEST}`,
    `proof-kit@${PROOF_KIT_HEX_DIGEST}`,
    `proof-kit@${FOUNDATION_KEY}`,
    `proof-kit@${FOUNDATION_KEY}@${PROOF_KIT_HEX_DIGEST.toUpperCase()}`,
    `proof-kit@${FOUNDATION_KEY}@${PROOF_KIT_HEX_DIGEST.slice(1)}`,
    tag.replace('rattle-foundation', 'somebody'),
    tag.replace('x86_64', 'aarch64'),
  ])('has no tag of the form %j', (otherTag) =>
  {
    expect(isCompilerProofKitReleaseTag(otherTag)).toBe(false);
  });

  it('names the kit so that GitHub keeps it as it is, at the download address of the public repository', () =>
  {
    expect(buildCompilerProofKitReleaseAssetName(kit)).toBe(assetName);
    expect(assetName).toMatch(/^[\w.-]+$/u);
    expect(buildCompilerProofKitReleaseAssetUrl(kit)).toBe(
      `https://github.com/rattlebell/rattlebell/releases/download/${tag}/${assetName}`,
    );
  });

  it.each([
    { case: 'the asset of the kit', asset: asset, isTaken: true },
    { case: 'another name', asset: { ...asset, name: 'proof-kit.tar.zst' }, isTaken: false },
    { case: 'another size', asset: { ...asset, sizeBytes: 401_792_427 }, isTaken: false },
    { case: 'another digest', asset: { ...asset, digest: `sha256:${'0'.repeat(64)}` }, isTaken: false },
    { case: 'no digest', asset: { ...asset, digest: null }, isTaken: false },
  ])('judges an asset, $case: $isTaken', (testCase) =>
  {
    expect(isCompilerProofKitReleaseAsset(kit, testCase.asset)).toBe(testCase.isTaken);
  });

  it('names the build archive beside the kit by its own kind, and takes no asset of the one for the other', () =>
  {
    const buildArchive: ListedCompilerArchive = { ...kit, kind: 'build' };
    const buildAsset = { ...asset, name: `build-${PROOF_KIT_HEX_DIGEST}.tar.zst` };

    expect(buildCompilerProofKitReleaseAssetName(buildArchive)).toBe(buildAsset.name);
    expect(isCompilerProofKitReleaseAsset(buildArchive, buildAsset)).toBe(true);
    expect(isCompilerProofKitReleaseAsset(buildArchive, asset)).toBe(false);
  });
});

describe('parseRegistryArchivePath', () =>
{
  const name = packageNameSchema.parse('acme__file_path');
  const prerelease = versionSchema.parse('2.0.0-rc.1');
  const release = versionSchema.parse('1.2.0');
  const proofKit = { target: 'x86_64-linux', rattle: RATTLE_REVISION, proofKitIntegrity: PROOF_KIT_INTEGRITY } as const;
  const compilerArchives: CompilerArchive[] = [
    { compiler: buildSpecFoundationCompiler(), kind: 'build', integrity: PROOF_KIT_INTEGRITY },
    {
      compiler: buildSpecFoundationCompiler('1.0.0-rc.1-x86-64-linux.2'),
      kind: 'proof-kit',
      integrity: PROOF_KIT_INTEGRITY,
    },
    { compiler: buildSpecAnthropicCompiler(), kind: 'build', integrity: PROOF_KIT_INTEGRITY },
  ];

  it.each([
    {
      archive: 'a tarball',
      path: buildTarballPath(name, prerelease),
      key: buildTarballKey(name, prerelease),
      pathText: '/registry/tarballs/acme__file_path/2.0.0-rc.1.tgz',
    },
    {
      archive: 'an archive for cargo-rattle',
      path: buildArchivePath('cargoArchive', [name, release]),
      key: buildArchiveKey('cargoArchive', [name, release]),
      pathText: '/registry/cargo-archives/acme__file_path/1.2.0.zip',
    },
    {
      archive: 'a toolchain archive',
      path: buildToolchainArchivePath('x86_64-linux', RATTLE_REVISION),
      key: buildToolchainArchiveKey('x86_64-linux', RATTLE_REVISION),
      pathText: `/registry/toolchains/x86_64-linux/${RATTLE_REVISION}.tgz`,
    },
    {
      archive: 'a proof kit archive',
      path: buildProofKitArchivePath(proofKit),
      key: buildProofKitArchiveKey(proofKit),
      pathText: `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    },
    ...compilerArchives.map((archive) =>
    {
      const compilerKey = formatCompilerKey(archive.compiler);

      return {
        archive: `the archive ${archive.kind} of ${compilerKey}`,
        path: buildCompilerArchivePath(archive),
        key: buildCompilerArchiveKey(archive),
        pathText: `/registry/compilers/${compilerKey}/${archive.kind}/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
      };
    }),
  ])('takes back the key of $archive', (testCase) =>
  {
    expect(testCase.path).toBe(testCase.pathText);
    expect(parseRegistryArchivePath(testCase.path)).toBe(testCase.key);
  });

  it.each([
    '/registry/tarballs/file_path/1.2.3.tar.gz',
    '/registry/tarballs/file_path/extra/1.2.3.tgz',
    '/registry/tarballs/../file_path/1.2.3.tgz',
    `/registry/toolchains/aarch64-linux/${RATTLE_REVISION}.tgz`,
    `/registry/toolchains/x86_64-linux/${RATTLE_REVISION.toUpperCase()}.tgz`,
    `/registry/toolchains/x86_64-linux/${RATTLE_REVISION.slice(1)}.tgz`,
    `/registry/toolchains/x86_64-linux/${RATTLE_REVISION}.tar.zst`,
    `/registry/toolchains/x86_64-linux/extra/${RATTLE_REVISION}.tgz`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST.toUpperCase()}.tar.zst`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST.slice(2)}.tar.zst`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tgz`,
    `/registry/proof-kits/x86_64-linux/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}/extra.tar.zst`,
    `/registry/compilers/${FOUNDATION_KEY}/sources/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    `/registry/compilers/${FOUNDATION_KEY}/build/${PROOF_KIT_HEX_DIGEST}.tgz`,
    `/registry/compilers/${FOUNDATION_KEY}/build/${PROOF_KIT_HEX_DIGEST.toUpperCase()}.tar.zst`,
    `/registry/compilers/${FOUNDATION_KEY}/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    `/registry/compilers/${FOUNDATION_KEY}/../build/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    `/registry/compilers/${SPEC_ANTHROPIC_COMMIT}/build/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    '/registry/toolchains.json',
    '/api/v1/packages/file_path/index',
    '/registry/',
    '',
  ])('answers null for %j, which no archive path builds', (path) =>
  {
    expect(parseRegistryArchivePath(path)).toBeNull();
  });
});
