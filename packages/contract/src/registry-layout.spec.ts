import { describe, expect, it } from 'vitest';

import type { ListedProofKit } from './toolchains.ts';

import { packageNameSchema } from './names.ts';
import {
  buildProofKitArchiveKey,
  buildProofKitArchivePath,
  buildProofKitReleaseAssetName,
  buildProofKitReleaseAssetUrl,
  buildProofKitReleaseTag,
  buildTarballKey,
  buildTarballPath,
  buildTestedToolchainArchiveKey,
  buildTestedToolchainArchivePath,
  buildToolchainArchiveKey,
  buildToolchainArchivePath,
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

const TESTED_TOOLCHAIN = {
  target: 'aarch64-darwin',
  rattle: RATTLE_REVISION,
  integrity: PROOF_KIT_INTEGRITY,
} as const;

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

describe('buildTestedToolchainArchivePath', () =>
{
  it('serves the archive below the registry by its target, its commit of Rattle, and its own SHA-256 in hex', () =>
  {
    expect(buildTestedToolchainArchivePath(TESTED_TOOLCHAIN)).toBe(
      `/registry/tested-toolchains/aarch64-darwin/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tgz`,
    );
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

describe('parseRegistryArchivePath', () =>
{
  it('takes back the key of a tarball', () =>
  {
    const name = packageNameSchema.parse('acme__file_path');
    const version = versionSchema.parse('2.0.0-rc.1');

    expect(parseRegistryArchivePath(buildTarballPath(name, version))).toBe(buildTarballKey(name, version));
  });

  it('takes back the key of a toolchain archive', () =>
  {
    const path = buildToolchainArchivePath('x86_64-linux', RATTLE_REVISION);

    expect(parseRegistryArchivePath(path)).toBe(buildToolchainArchiveKey('x86_64-linux', RATTLE_REVISION));
  });

  it('takes back the key of the archive of a tested toolchain', () =>
  {
    expect(parseRegistryArchivePath(buildTestedToolchainArchivePath(TESTED_TOOLCHAIN)))
      .toBe(buildTestedToolchainArchiveKey(TESTED_TOOLCHAIN));
  });

  it('takes back the key of a proof kit archive', () =>
  {
    const params = { target: 'x86_64-linux', rattle: RATTLE_REVISION, proofKitIntegrity: PROOF_KIT_INTEGRITY } as const;

    expect(parseRegistryArchivePath(buildProofKitArchivePath(params))).toBe(buildProofKitArchiveKey(params));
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
    `/registry/toolchains/aarch64-darwin/${RATTLE_REVISION}.tgz`,
    `/registry/proof-kits/aarch64-darwin/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    `/registry/tested-toolchains/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tgz`,
    `/registry/tested-toolchains/aarch64-darwin/${RATTLE_REVISION}.tgz`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST.toUpperCase()}.tar.zst`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST.slice(2)}.tar.zst`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}.tgz`,
    `/registry/proof-kits/x86_64-linux/${PROOF_KIT_HEX_DIGEST}.tar.zst`,
    `/registry/proof-kits/x86_64-linux/${RATTLE_REVISION}/${PROOF_KIT_HEX_DIGEST}/extra.tar.zst`,
    '/registry/toolchains.json',
    '/api/v1/packages/file_path/index',
    '/registry/',
    '',
  ])('answers null for %j, which no archive path builds', (path) =>
  {
    expect(parseRegistryArchivePath(path)).toBeNull();
  });
});
