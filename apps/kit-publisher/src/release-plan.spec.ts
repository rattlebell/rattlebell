import type { ListedProofKit } from '@rattlebell/contract/toolchains';

import type { RepositoryRelease } from './gh.ts';
import type { ProofKitReleasePlan } from './release-plan.ts';

import { buildProofKitReleaseAssetName, buildProofKitReleaseTag } from '@rattlebell/contract/registry-layout';
import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildSpecKit } from './listed-kits.fixtures.ts';
import { planProofKitReleases } from './release-plan.ts';

const EMPTY_PLAN: ProofKitReleasePlan = {
  draftTagsToDiscard: [],
  kitsToPublish: [],
  tooLargeKits: [],
  mismatchedReleaseTags: [],
  releaseTagsToWithdraw: [],
};

const firstKit = buildSpecKit('a', Buffer.from('the first kit'));
const secondKit = buildSpecKit('b', Buffer.from('the second kit'));
const firstTag = buildProofKitReleaseTag(firstKit);

const buildKitRelease = (kit: ListedProofKit, isDraft: boolean): RepositoryRelease =>
{
  return {
    tag: buildProofKitReleaseTag(kit),
    isDraft: isDraft,
    assets: [{
      name: buildProofKitReleaseAssetName(kit),
      sizeBytes: kit.sizeBytes,
      digest: `sha256:${integrityToHexDigest(kit.proofKitIntegrity)}`,
    }],
  };
};

describe('planProofKitReleases', () =>
{
  it('publishes each listed kit without a published release, in the order of the list', () =>
  {
    const thirdKit = buildSpecKit('c', Buffer.from('the third kit'));

    expect(planProofKitReleases({
      kits: [secondKit, firstKit, thirdKit],
      releases: [buildKitRelease(firstKit, false)],
    })).toEqual({ ...EMPTY_PLAN, kitsToPublish: [secondKit, thirdKit] });
  });

  it('publishes a rebuilt kit and withdraws the release of the kit before', () =>
  {
    const rebuiltKit = buildSpecKit('a', Buffer.from('the first kit, built again'));

    expect(planProofKitReleases({ kits: [rebuiltKit], releases: [buildKitRelease(firstKit, false)] })).toEqual({
      ...EMPTY_PLAN,
      kitsToPublish: [rebuiltKit],
      releaseTagsToWithdraw: [firstTag],
    });
  });

  it('discards every draft of a kit, listed or not, and publishes the listed one anew', () =>
  {
    expect(planProofKitReleases({
      kits: [firstKit],
      releases: [buildKitRelease(firstKit, true), buildKitRelease(firstKit, true), buildKitRelease(secondKit, true)],
    })).toEqual({
      ...EMPTY_PLAN,
      draftTagsToDiscard: [firstTag, firstTag, buildProofKitReleaseTag(secondKit)],
      kitsToPublish: [firstKit],
    });
  });

  it('leaves a draft beside the published release of its tag, which a delete by the tag could take', () =>
  {
    expect(planProofKitReleases({
      kits: [firstKit],
      releases: [buildKitRelease(firstKit, true), buildKitRelease(firstKit, false)],
    })).toEqual(EMPTY_PLAN);
  });

  // The list drops an entry of a target or a revision form this code does not know, so a release of such a kit looks
  // unlisted here and is not.
  it.each([
    { case: 'another app', tag: 'cli-v0.7.0' },
    { case: 'a kit of an unknown target', tag: firstTag.replace('x86_64-linux', 'aarch64-linux') },
    { case: 'a kit of an unknown revision form', tag: firstTag.replace(firstKit.rattle, '1.0.0') },
  ])('touches no release of $case, neither a published one nor a draft', (testCase) =>
  {
    for (const isDraft of [false, true])
    {
      expect(planProofKitReleases({
        kits: [],
        releases: [{ tag: testCase.tag, isDraft: isDraft, assets: [] }],
      })).toEqual(EMPTY_PLAN);
    }
  });

  it('holds back a kit of 2 GiB or more, and publishes one a byte smaller', () =>
  {
    const largestKit = { ...firstKit, sizeBytes: 2 ** 31 - 1 };
    const tooLargeKit = { ...secondKit, sizeBytes: 2 ** 31 };

    expect(planProofKitReleases({ kits: [largestKit, tooLargeKit], releases: [] })).toEqual({
      ...EMPTY_PLAN,
      kitsToPublish: [largestKit],
      tooLargeKits: [tooLargeKit],
    });
  });

  it.each<{ case: string; assets: RepositoryRelease['assets']; }>([
    { case: 'no asset', assets: [] },
    { case: 'the asset of another kit', assets: buildKitRelease(secondKit, false).assets },
  ])('names a published release of a listed kit with $case, and neither publishes nor withdraws it', (testCase) =>
  {
    expect(planProofKitReleases({
      kits: [firstKit],
      releases: [{ tag: firstTag, isDraft: false, assets: testCase.assets }],
    })).toEqual({ ...EMPTY_PLAN, mismatchedReleaseTags: [firstTag] });
  });
});
