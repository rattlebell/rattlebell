import type { CompilerTarget } from '@rattlebell/contract/compilers';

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
import { parseFetchSelection } from '../resolve/build-target.ts';
import { fetchProjectToolchain, getFetchToolchains } from '../toolchain/project-fetch.ts';
import { buildRunDocumentLoader, loadFrozenInstall } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

export type FetchResult = BroughtPackages & LockedVersionReport & ProjectToolchainFetch & {
  isBuildOnly?: true;
  isPackagesOnly?: true;
  target?: CompilerTarget;
};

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
const listGapBlocks = ({ toolchain, isBuildOnly, isPackagesOnly, target }: FetchResult): Block[] =>
{
  if (isPackagesOnly === true)
  {
    return [buildNote(parseProse('Run `bell install --offline --frozen-lockfile` to install the packages.'))];
  }

  if (target === 'aarch64-darwin')
  {
    return [
      buildNote(
        parseProse(
          'On Apple silicon, run `bell install --offline` and `bell build --target aarch64-darwin --offline`.',
        ),
      ),
    ];
  }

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

    const selection = parseFetchSelection('fetch', input.options);

    if (!selection.success)
    {
      return selection;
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
    const scope = selection.value;

    if (!report.success)
    {
      return report;
    }

    const toolchains = scope.kind === 'packages' ? null : getFetchToolchains({
      context: context,
      projectFolderPath: projectFolderPath.value,
      plan: plan,
      target: scope.target,
      isBuildOnly: scope.isBuildOnly,
    });

    if (toolchains !== null && !toolchains.success)
    {
      return toolchains;
    }

    const downloaded = await downloadMissingTarballs({
      context: context,
      versions: listLockedRegistryVersions(plan.lockfile),
    });

    if (!downloaded.success)
    {
      return downloaded;
    }

    const fetched = await fetchProjectToolchain({
      context: context,
      projectFolderPath: projectFolderPath.value,
      loadToolchains: buildRunToolchainLoader(context),
      toolchains: toolchains?.value ?? null,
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
        ...(scope.kind === 'packages' ? { isPackagesOnly: true } : {
          ...(scope.target === null ? {} : { target: scope.target }),
          ...(scope.isBuildOnly ? { isBuildOnly: true } : {}),
        }),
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
      ...listInstallAttentionBlocks({ ...result, passedOver: [], releaseAgeExclusion: null, waitingFixes: [] }),
      ...listGapBlocks(result),
    ];
  },
};
