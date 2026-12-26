import type { Result } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { RepositoryRelease } from './gh.ts';
import type { ProofKitRelease, ProofKitReleasePlan } from './release-plan.ts';

import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  buildSpecIntegrity,
  SPEC_BUILD_ARCHIVE,
  SPEC_PROOF_KIT_ARCHIVE,
  specBuiltToolchain,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { buildCompilerProofKitReleaseAssetName } from '@rattlebell/contract/registry-layout';
import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { getSpecRelease } from './release-plan.fixtures.ts';
import { listProofKitReleases, listTooLargeArchives, planProofKitReleases } from './release-plan.ts';

const emptyPlan: ProofKitReleasePlan = {
  draftTagsToDiscard: [],
  releasesToPublish: [],
  tooLargeReleases: [],
  mismatchedReleaseTags: [],
  releaseTagsToWithdraw: [],
};

// The answer of the planner that holds these changes and no other.
const buildPlanned = (changes: Partial<ProofKitReleasePlan>): Result<ProofKitReleasePlan, never> =>
{
  return { success: true, value: { ...emptyPlan, ...changes } };
};

const buildToolchain = (version: string, proofKit: ListedArchive | null): ImportedToolchain =>
{
  return buildSpecImportedToolchain({
    compiler: buildSpecFoundationCompiler(version),
    importedAt: '2026-12-21T09:00:00.000Z',
    proofKit: proofKit,
  });
};

const firstToolchain = buildToolchain('0.1.0', { integrity: buildSpecIntegrity('d'), sizeBytes: 100 });
const secondToolchain = buildToolchain('0.2.0', { integrity: buildSpecIntegrity('e'), sizeBytes: 200 });
const thirdToolchain = buildToolchain('0.3.0', { integrity: buildSpecIntegrity('f'), sizeBytes: 300 });
const toolchainWithoutKit = buildToolchain('0.4.0', null);
const firstRelease = getSpecRelease(firstToolchain);
const secondRelease = getSpecRelease(secondToolchain);
const thirdRelease = getSpecRelease(thirdToolchain);

const oldFormTag = `proof-kit-x86_64-linux-${'a'.repeat(40)}-${'0'.repeat(64)}`;

const buildRepositoryRelease = (release: ProofKitRelease, isDraft: boolean): RepositoryRelease =>
{
  return {
    tag: release.tag,
    isDraft: isDraft,
    assets: release.archives.map((archive) =>
    {
      return {
        name: buildCompilerProofKitReleaseAssetName(archive),
        sizeBytes: archive.sizeBytes,
        digest: `sha256:${integrityToHexDigest(archive.integrity)}`,
      };
    }),
  };
};

describe('listProofKitReleases', () =>
{
  it('asks for one release per imported toolchain with a kit, the build archive before the kit', () =>
  {
    const compiler = firstToolchain.compiler;

    expect(listProofKitReleases([specBuiltToolchain, toolchainWithoutKit, firstToolchain])).toEqual([{
      tag: firstRelease.tag,
      toolchain: firstToolchain,
      archives: [
        { ...SPEC_BUILD_ARCHIVE, compiler: compiler, kind: 'build' },
        { integrity: buildSpecIntegrity('d'), sizeBytes: 100, compiler: compiler, kind: 'proof-kit' },
      ],
    }]);
  });
});

describe('planProofKitReleases', () =>
{
  it('publishes each listed kit without a published release, in the order of the list', () =>
  {
    expect(planProofKitReleases({
      toolchains: [secondToolchain, firstToolchain, thirdToolchain],
      releases: [buildRepositoryRelease(firstRelease, false)],
    })).toEqual(buildPlanned({ releasesToPublish: [secondRelease, thirdRelease] }));
  });

  it('publishes a kit packed anew and withdraws the release of the kit before', () =>
  {
    const repackedToolchain = buildToolchain('0.1.0', SPEC_PROOF_KIT_ARCHIVE);

    expect(planProofKitReleases({
      toolchains: [repackedToolchain],
      releases: [buildRepositoryRelease(firstRelease, false)],
    })).toEqual(buildPlanned({
      releasesToPublish: [getSpecRelease(repackedToolchain)],
      releaseTagsToWithdraw: [firstRelease.tag],
    }));
  });

  it('discards every draft of a kit, listed or not, and publishes the listed one anew', () =>
  {
    expect(planProofKitReleases({
      toolchains: [firstToolchain],
      releases: [
        buildRepositoryRelease(firstRelease, true),
        buildRepositoryRelease(firstRelease, true),
        buildRepositoryRelease(secondRelease, true),
      ],
    })).toEqual(buildPlanned({
      draftTagsToDiscard: [firstRelease.tag, firstRelease.tag, secondRelease.tag],
      releasesToPublish: [firstRelease],
    }));
  });

  it('leaves a draft beside the published release of its tag, which a delete by the tag could take', () =>
  {
    expect(planProofKitReleases({
      toolchains: [firstToolchain],
      releases: [buildRepositoryRelease(firstRelease, true), buildRepositoryRelease(firstRelease, false)],
    })).toEqual(buildPlanned({}));
  });

  // The list drops an entry of a compiler this code does not know, so a release of such a kit looks unlisted here and
  // is not.
  it.each([
    { case: 'another app', tag: 'cli-v0.7.0' },
    { case: 'a kit of the older tag form', tag: oldFormTag },
    { case: 'a kit of an unknown target', tag: firstRelease.tag.replace('x86_64-linux', 'aarch64-linux') },
    { case: 'a kit of an unknown distribution', tag: firstRelease.tag.replace('rattle-foundation', 'somebody') },
  ])('touches no release of $case, neither a published one nor a draft', (testCase) =>
  {
    for (const isDraft of [false, true])
    {
      const releases = [{ tag: testCase.tag, isDraft: isDraft, assets: [] }];

      expect(planProofKitReleases({ toolchains: [toolchainWithoutKit], releases: releases })).toEqual(buildPlanned({}));
      expect(planProofKitReleases({ toolchains: [firstToolchain], releases: releases })).toEqual(
        buildPlanned({ releasesToPublish: [firstRelease] }),
      );
      expect(planProofKitReleases({ toolchains: [], releases: releases })).toEqual({
        success: false,
        error: 'before-first-import',
      });
    }
  });

  it('trusts a list whose one imported toolchain has no kit, and withdraws the release it no longer names', () =>
  {
    expect(planProofKitReleases({
      toolchains: [toolchainWithoutKit],
      releases: [buildRepositoryRelease(firstRelease, false)],
    })).toEqual(buildPlanned({ releaseTagsToWithdraw: [firstRelease.tag] }));
  });

  it.each<{ case: string; toolchains: ListedToolchain[]; }>([
    { case: 'no toolchain', toolchains: [] },
    { case: 'built toolchains alone', toolchains: [specBuiltToolchain] },
  ])('changes nothing for a list of $case, which is at fault once a release or a draft of a kit exists', (testCase) =>
  {
    expect(planProofKitReleases({ toolchains: testCase.toolchains, releases: [] })).toEqual({
      success: false,
      error: 'before-first-import',
    });

    for (const isDraft of [false, true])
    {
      expect(planProofKitReleases({
        toolchains: testCase.toolchains,
        releases: [buildRepositoryRelease(firstRelease, isDraft)],
      })).toEqual({ success: false, error: 'untrusted-list' });
    }
  });

  it('holds back a kit of 2 GiB or more, and publishes one a byte smaller', () =>
  {
    const largestToolchain = buildToolchain('0.1.0', { ...SPEC_PROOF_KIT_ARCHIVE, sizeBytes: 2 ** 31 - 1 });
    const tooLargeToolchain = buildToolchain('0.2.0', { ...SPEC_PROOF_KIT_ARCHIVE, sizeBytes: 2 ** 31 });

    expect(planProofKitReleases({ toolchains: [largestToolchain, tooLargeToolchain], releases: [] })).toEqual(
      buildPlanned({
        releasesToPublish: [getSpecRelease(largestToolchain)],
        tooLargeReleases: [getSpecRelease(tooLargeToolchain)],
      }),
    );
  });

  it('holds back a kit whose build archive alone is too large, and names that archive', () =>
  {
    const toolchain = buildSpecImportedToolchain({
      compiler: firstToolchain.compiler,
      importedAt: firstToolchain.importedAt,
      build: { ...SPEC_BUILD_ARCHIVE, sizeBytes: 2 ** 31 },
      proofKit: SPEC_PROOF_KIT_ARCHIVE,
    });
    const release = getSpecRelease(toolchain);

    expect(planProofKitReleases({ toolchains: [toolchain], releases: [] })).toEqual(
      buildPlanned({ tooLargeReleases: [release] }),
    );
    expect(listTooLargeArchives(release).map((archive) => archive.kind)).toEqual(['build']);
  });

  const firstAssets = buildRepositoryRelease(firstRelease, false).assets;

  it.each<{ case: string; assets: RepositoryRelease['assets']; }>([
    { case: 'no asset', assets: [] },
    { case: 'the assets of another kit', assets: buildRepositoryRelease(secondRelease, false).assets },
    {
      case: 'assets of the right names and other bytes',
      assets: firstAssets.map((asset) => ({ ...asset, digest: `sha256:${'0'.repeat(64)}` })),
    },
    { case: 'the kit without the build archive', assets: firstAssets.slice(1) },
    { case: 'the build archive without the kit', assets: firstAssets.slice(0, 1) },
  ])('names a published release of a listed kit with $case, and neither publishes nor withdraws it', (testCase) =>
  {
    expect(planProofKitReleases({
      toolchains: [firstToolchain],
      releases: [{ tag: firstRelease.tag, isDraft: false, assets: testCase.assets }],
    })).toEqual(buildPlanned({ mismatchedReleaseTags: [firstRelease.tag] }));
  });
});
