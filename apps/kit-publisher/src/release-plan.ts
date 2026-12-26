import type { ImportedToolchain, ListedCompilerArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { RepositoryRelease } from './gh.ts';

import { listProofKitArchives } from '@rattlebell/contract/listed-toolchains';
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

type ProofKitReleasePlanChanges = {
  kind: 'changes';
  // The tag of each draft, once per draft, so a tag two drafts share stands twice.
  draftTagsToDiscard: string[];
  releasesToPublish: ProofKitRelease[];
  // The releases with an archive GitHub does not take.
  tooLargeReleases: ProofKitRelease[];
  // The published releases of a listed kit that lack an asset with the bytes of one of their archives.
  mismatchedReleaseTags: string[];
  releaseTagsToWithdraw: string[];
};

// The registry lists no imported toolchain, and no release says it ever did.
type ProofKitReleasePlanBeforeFirstImport = { kind: 'before-first-import'; };

// The registry lists no imported toolchain, yet a release of a kit exists, so the list is at fault.
type ProofKitReleasePlanUntrustedList = { kind: 'untrusted-list'; };

export type ProofKitReleasePlan =
  | ProofKitReleasePlanChanges
  | ProofKitReleasePlanBeforeFirstImport
  | ProofKitReleasePlanUntrustedList;

// The build archive stands first: it is the small one, so a fault of it shows before the download of the kit.
export const listProofKitReleases = (toolchains: ListedToolchain[]): ProofKitRelease[] =>
{
  return toolchains
    .filter((toolchain) => toolchain.kind === 'imported')
    .flatMap((toolchain) =>
    {
      return listProofKitArchives([toolchain]).map((kit): ProofKitRelease =>
      {
        const buildArchive: ListedCompilerArchive = {
          compiler: toolchain.compiler,
          kind: 'build',
          integrity: toolchain.archives.build.integrity,
          sizeBytes: toolchain.archives.build.sizeBytes,
        };

        return {
          tag: buildCompilerProofKitReleaseTag(kit),
          toolchain: toolchain,
          archives: [buildArchive, kit],
        };
      });
    });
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
  releases: ProofKitRelease[],
  kitReleases: RepositoryRelease[],
): ProofKitReleasePlanChanges =>
{
  const drafts = kitReleases.filter((release) => release.isDraft);
  const publishedReleases = kitReleases.filter((release) => !release.isDraft);
  const publishedTags = new Set(publishedReleases.map((release) => release.tag));
  const releasesByTag = new Map(releases.map((release) => [release.tag, release]));
  const unpublishedReleases = [...releasesByTag.values()].filter((release) => !publishedTags.has(release.tag));

  const mismatchedReleases = publishedReleases.filter((publishedRelease) =>
  {
    const release = releasesByTag.get(publishedRelease.tag);

    return release !== undefined && !hasEveryArchive(publishedRelease, release);
  });

  return {
    kind: 'changes',
    // gh names a release by its tag alone, so a delete of a draft beside a published release of its tag could take the
    // published one: such a draft stays.
    draftTagsToDiscard: drafts.map((release) => release.tag).filter((tag) => !publishedTags.has(tag)),
    releasesToPublish: unpublishedReleases.filter((release) => listTooLargeArchives(release).length === 0),
    tooLargeReleases: unpublishedReleases.filter((release) => listTooLargeArchives(release).length > 0),
    mismatchedReleaseTags: mismatchedReleases.map((release) => release.tag),
    releaseTagsToWithdraw: [...publishedTags].filter((tag) => !releasesByTag.has(tag)),
  };
};

export const planProofKitReleases = (params: {
  toolchains: ListedToolchain[];
  releases: RepositoryRelease[];
}): ProofKitReleasePlan =>
{
  const kitReleases = params.releases.filter((release) => isCompilerProofKitReleaseTag(release.tag));

  // The registry never withdraws every imported toolchain at once, and the ones it built itself, which it lists as
  // evidence, ask for no release. An imported one without a kit is enough to trust the list.
  if (!params.toolchains.some((toolchain) => toolchain.kind === 'imported'))
  {
    return { kind: kitReleases.length === 0 ? 'before-first-import' : 'untrusted-list' };
  }

  return planReleaseChanges(listProofKitReleases(params.toolchains), kitReleases);
};
