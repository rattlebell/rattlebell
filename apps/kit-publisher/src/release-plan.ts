import type { ListedProofKit } from '@rattlebell/contract/toolchains';

import type { RepositoryRelease } from './gh.ts';

import {
  buildProofKitReleaseTag,
  isProofKitReleaseAsset,
  isProofKitReleaseTag,
} from '@rattlebell/contract/registry-layout';

// GitHub takes an asset only below this size.
const RELEASE_ASSET_SIZE_LIMIT_BYTES = 2 ** 31;

export type ProofKitReleasePlan = {
  // The tag of each draft, once per draft, so a tag two drafts share stands twice.
  draftTagsToDiscard: string[];
  kitsToPublish: ListedProofKit[];
  tooLargeKits: ListedProofKit[];
  // The published releases of a listed kit that hold no asset with the bytes of the kit.
  mismatchedReleaseTags: string[];
  releaseTagsToWithdraw: string[];
};

export const planProofKitReleases = (params: {
  kits: ListedProofKit[];
  releases: RepositoryRelease[];
}): ProofKitReleasePlan =>
{
  const kitReleases = params.releases.filter((release) => isProofKitReleaseTag(release.tag));
  const drafts = kitReleases.filter((release) => release.isDraft);
  const publishedReleases = kitReleases.filter((release) => !release.isDraft);
  const publishedTags = new Set(publishedReleases.map((release) => release.tag));
  const kitsByTag = new Map(params.kits.map((kit) => [buildProofKitReleaseTag(kit), kit]));
  const unpublishedKits = [...kitsByTag].filter(([tag]) => !publishedTags.has(tag)).map(([, kit]) => kit);

  const mismatchedReleases = publishedReleases.filter((release) =>
  {
    const kit = kitsByTag.get(release.tag);

    return kit !== undefined && !release.assets.some((asset) => isProofKitReleaseAsset(kit, asset));
  });

  return {
    // gh names a release by its tag alone, so a delete of a draft beside a published release of its tag could take the
    // published one: such a draft stays.
    draftTagsToDiscard: drafts.map((release) => release.tag).filter((tag) => !publishedTags.has(tag)),
    kitsToPublish: unpublishedKits.filter((kit) => kit.sizeBytes < RELEASE_ASSET_SIZE_LIMIT_BYTES),
    tooLargeKits: unpublishedKits.filter((kit) => kit.sizeBytes >= RELEASE_ASSET_SIZE_LIMIT_BYTES),
    mismatchedReleaseTags: mismatchedReleases.map((release) => release.tag),
    releaseTagsToWithdraw: [...publishedTags].filter((tag) => !kitsByTag.has(tag)),
  };
};
