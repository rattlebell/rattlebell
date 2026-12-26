import type { Result } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedCompilerArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { RepositoryRelease } from './gh.ts';

import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import {
  buildCompilerProofKitReleaseTag,
  isCompilerProofKitReleaseAsset,
  isCompilerProofKitReleaseTag,
} from '@rattlebell/contract/registry-layout';

// GitHub takes an asset only below this size.
const RELEASE_ASSET_SIZE_LIMIT_BYTES = 2 ** 31;

// One release the registry asks for, with every archive it must hold.
export type ProofKitRelease = {
  tag: string;
  toolchain: ImportedToolchain;
  archives: ListedCompilerArchive[];
};

export type ProofKitReleasePlan = {
  // The tag of each draft, once per draft, so a tag two drafts share stands twice.
  draftTagsToDiscard: string[];
  releasesToPublish: ProofKitRelease[];
  // The releases with an archive GitHub does not take.
  tooLargeReleases: ProofKitRelease[];
  // The published releases of a listed kit that lack an asset with the bytes of one of their archives.
  mismatchedReleaseTags: string[];
  releaseTagsToWithdraw: string[];
};

// Why a list without an imported toolchain gives no plan.
export type ProofKitReleasePlanFailure =
  // No release says the registry ever listed one.
  | 'before-first-import'
  // A release of a kit exists, so the list is at fault.
  | 'untrusted-list';

// The build archive goes out beside the kit because it alone holds the LICENSE and the NOTICE of Rattle, which must go
// with each copy.
export const listProofKitReleases = (toolchains: ListedToolchain[]): ProofKitRelease[] =>
{
  const releases: ProofKitRelease[] = [];

  for (const toolchain of toolchains.filter((candidate) => candidate.kind === 'imported'))
  {
    const { build, proofKit } = getCompilerArchives(toolchain);

    if (proofKit !== null)
    {
      releases.push({
        tag: buildCompilerProofKitReleaseTag(proofKit),
        toolchain: toolchain,
        // The build archive stands first: it is the small one, so a fault of it shows before the download of the kit.
        archives: [build, proofKit],
      });
    }
  }

  return releases;
};

export const hasEveryArchive = (
  repositoryRelease: RepositoryRelease,
  release: ProofKitRelease,
): boolean =>
{
  return release.archives.every((archive) =>
  {
    return repositoryRelease.assets.some((asset) => isCompilerProofKitReleaseAsset(archive, asset));
  });
};

export const listTooLargeArchives = (release: ProofKitRelease): ListedCompilerArchive[] =>
{
  return release.archives.filter((archive) => archive.sizeBytes >= RELEASE_ASSET_SIZE_LIMIT_BYTES);
};

const planReleaseChanges = (
  askedReleases: ProofKitRelease[],
  repositoryReleases: RepositoryRelease[],
): ProofKitReleasePlan =>
{
  const repositoryDrafts = repositoryReleases.filter((repositoryRelease) => repositoryRelease.isDraft);
  const publishedRepositoryReleases = repositoryReleases.filter((repositoryRelease) => !repositoryRelease.isDraft);
  const publishedTags = new Set(publishedRepositoryReleases.map((repositoryRelease) => repositoryRelease.tag));
  const askedReleasesByTag = new Map(askedReleases.map((askedRelease) => [askedRelease.tag, askedRelease]));

  const unpublishedAskedReleases = [...askedReleasesByTag.values()].filter((askedRelease) =>
  {
    return !publishedTags.has(askedRelease.tag);
  });

  const mismatchedRepositoryReleases = publishedRepositoryReleases.filter((repositoryRelease) =>
  {
    const askedRelease = askedReleasesByTag.get(repositoryRelease.tag);

    return askedRelease !== undefined && !hasEveryArchive(repositoryRelease, askedRelease);
  });

  return {
    // gh names a release by its tag alone, so a delete of a draft beside a published release of its tag could take the
    // published one: such a draft stays.
    draftTagsToDiscard: repositoryDrafts
      .map((repositoryRelease) => repositoryRelease.tag)
      .filter((tag) => !publishedTags.has(tag)),
    releasesToPublish: unpublishedAskedReleases.filter((askedRelease) =>
    {
      return listTooLargeArchives(askedRelease).length === 0;
    }),
    tooLargeReleases: unpublishedAskedReleases.filter((askedRelease) => listTooLargeArchives(askedRelease).length > 0),
    mismatchedReleaseTags: mismatchedRepositoryReleases.map((repositoryRelease) => repositoryRelease.tag),
    releaseTagsToWithdraw: [...publishedTags].filter((tag) => !askedReleasesByTag.has(tag)),
  };
};

export const planProofKitReleases = (params: {
  toolchains: ListedToolchain[];
  releases: RepositoryRelease[];
}): Result<ProofKitReleasePlan, ProofKitReleasePlanFailure> =>
{
  const kitRepositoryReleases = params.releases.filter((repositoryRelease) =>
  {
    return isCompilerProofKitReleaseTag(repositoryRelease.tag);
  });

  // The registry never withdraws every imported toolchain at once, and the ones it built itself, which it lists as
  // evidence, ask for no release. An imported one without a kit is enough to trust the list.
  if (!params.toolchains.some((toolchain) => toolchain.kind === 'imported'))
  {
    return { success: false, error: kitRepositoryReleases.length === 0 ? 'before-first-import' : 'untrusted-list' };
  }

  return { success: true, value: planReleaseChanges(listProofKitReleases(params.toolchains), kitRepositoryReleases) };
};
