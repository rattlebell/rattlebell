import type { BellResult } from '@rattlebell/contract/errors';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findWaivingList } from '@rattlebell/resolver/version-refusals';

import type { Command } from '../command.ts';
import type { Block, StatusRow } from '../output/blocks.ts';
import type { LockedVersionReport, UnansweredPackage } from '../resolve/locked-versions.ts';
import type { ProjectToolchainFetch } from '../toolchain/project-fetch.ts';
import type { BroughtPackages, FrozenInstall } from './install.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { buildNetworkRequiredError } from '../lib/offline.ts';
import { downloadMissingTarballs } from '../lib/package-downloads.ts';
import { findProjectFolderPath } from '../lib/project.ts';
import { buildNote, buildStatus, buildStatusRow, parseProse } from '../output/blocks.ts';
import { buildPackagesRow, listInstallAttentionBlocks } from '../output/install-report.ts';
import { listToolchainRows } from '../output/toolchain-rows.ts';
import { fetchProjectToolchain } from '../toolchain/project-fetch.ts';
import { buildRunDocumentLoader, loadFrozenInstall } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

export type FetchResult = BroughtPackages & LockedVersionReport & {
  isBuildOnly?: true;
  // null for a project that pins no toolchain.
  toolchain: ProjectToolchainFetch['toolchain'] | null;
  macToolchain: ProjectToolchainFetch['macToolchain'];
  image: ProjectToolchainFetch['image'];
};

const nothingFetched = { toolchain: null, macToolchain: null, image: null };

// Also of a package the project waives, which an install takes without its document, because a later resolution needs
// it. That the registry does not know such a package is an answer, which the store holds too.
export const listUnansweredFetchDocuments = (frozen: FrozenInstall): UnansweredPackage[] =>
{
  return frozen.answered.flatMap(({ document, name }) =>
  {
    return document.success
        || (document.error.code === 'not-found' && findWaivingList(frozen.plan.manifest, name) !== null)
      ? []
      : [{ name: name, error: document.error }];
  });
};

const listImageRows = (image: FetchResult['image']): StatusRow[] =>
{
  return image === null ? [] : [
    buildStatusRow({
      state: 'done',
      title: 'Docker image of the compiler',
      detail: image.isPulled ? 'pulled' : 'on this machine already',
    }),
  ];
};

// What the project lacks, so a later run offline lacks it too.
const listGapBlocks = ({ toolchain, isBuildOnly }: FetchResult): Block[] =>
{
  if (toolchain === null)
  {
    return [
      buildStatus({
        state: 'attention',
        title: `${MANIFEST_FILE_NAME} pins no toolchain, so none was loaded`,
        lines: [
          parseProse(
            'A later run offline can install, but not build, check, or prove. Run `bell toolchain install`, which pins one, then `bell fetch` again.',
          ),
        ],
      }),
    ];
  }

  if (isBuildOnly === true)
  {
    return [buildNote(parseProse('With `--build-only`, `bell fetch` leaves out the proof kit.'))];
  }

  return toolchain.proofKit === null
    ? [
      buildStatus({
        state: 'attention',
        title: `${LOCKFILE_FILE_NAME} locks no proof kit, so none was loaded`,
        lines: [
          parseProse(
            'A later run offline can install and build, but not check or prove. Run `bell toolchain install`, which locks the proof kit once the registry lists one, then `bell fetch` again.',
          ),
        ],
      }),
    ]
    : [];
};

export const fetchCommand: Command<'fetch', FetchResult> = {
  run: async (input, context) =>
  {
    if (context.offline !== null)
    {
      return { success: false, error: buildNetworkRequiredError() };
    }

    const projectFolderPath = await findProjectFolderPath(context.cwd);

    if (!projectFolderPath.success)
    {
      return projectFolderPath;
    }

    const frozen = await loadFrozenInstall({
      context: context,
      projectFolderPath: projectFolderPath.value,
      loadDocument: buildRunDocumentLoader(context),
    });

    if (!frozen.success)
    {
      return frozen;
    }

    const [unanswered] = listUnansweredFetchDocuments(frozen.value);

    if (unanswered !== undefined)
    {
      return { success: false, error: unanswered.error };
    }

    const { plan, report } = frozen.value;
    const isBuildOnly = input.options['build-only'];

    if (!report.success)
    {
      return report;
    }

    const downloaded = await downloadMissingTarballs({
      context: context,
      versions: listLockedRegistryVersions(plan.lockfile),
    });

    if (!downloaded.success)
    {
      return downloaded;
    }

    // Store the list even when the machine already holds every archive.
    const loadToolchains = buildRunToolchainLoader(context);
    const toolchains = await loadToolchains();

    if (!toolchains.success)
    {
      return toolchains;
    }

    const fetched: BellResult<Pick<FetchResult, 'toolchain' | 'macToolchain' | 'image'>> = plan.manifest.rattle === null
      ? { success: true, value: nothingFetched }
      : await fetchProjectToolchain({
        context: context,
        projectFolderPath: projectFolderPath.value,
        pin: plan.manifest.rattle,
        loadToolchains: loadToolchains,
        isBuildOnly: isBuildOnly,
        lockfile: plan.lockfile,
      });

    if (!fetched.success)
    {
      return fetched;
    }

    const recordFault = context.findRecordFault();

    if (recordFault !== null)
    {
      return { success: false, error: recordFault };
    }

    return {
      success: true,
      value: {
        packages: plan.lockfile.packages,
        downloaded: downloaded.value.map((tarball) => tarball.name),
        ...report.value,
        ...fetched.value,
        ...(isBuildOnly ? { isBuildOnly: true } : {}),
      },
    };
  },
  blocks: (result) =>
  {
    return [
      {
        kind: 'status',
        rows: [
          buildPackagesRow(result),
          ...[result.toolchain, result.macToolchain]
            .filter((toolchain) => toolchain !== null)
            .flatMap(listToolchainRows),
          ...listImageRows(result.image),
        ],
        body: [],
      },
      ...listInstallAttentionBlocks({ ...result, passedOver: [], releaseAgeExclusion: null }),
      ...listGapBlocks(result),
    ];
  },
};
