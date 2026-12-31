import type { PackedArchive } from '@rattlebell/archive/pack';
import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { packPackageFolder } from '@rattlebell/archive/pack';
import { findPrivatePackageRefusal, formatAsciiJsonString } from '@rattlebell/archive/rules';
import { createRegistryClient, fetchAnswer } from '@rattlebell/contract/client';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  listPackageEntries,
  listPackageNames,
} from '@rattlebell/contract/names';
import { packedRules } from '@rattlebell/proof-system/package/rules';
import { loadProofPackage } from '@rattlebell/proof-system/proof-crate';

import type { Command, CommandContext } from '../command.ts';
import type { PublishCheckResult } from './publish-check.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { formatCount } from '../lib/format-count.ts';
import { fetchActionsOidcToken, findActionsEnvironment } from '../lib/github-actions.ts';
import { listIgnoredFiles } from '../lib/ignored-files.ts';
import { buildNetworkRequiredError } from '../lib/offline.ts';
import { reportOtherRoots } from '../lib/package-sources.ts';
import { loadLocalPackages, loadProject } from '../lib/project.ts';
import { buildNext, buildNote, buildStatus } from '../output/blocks.ts';
import { listArchiveLines } from '../output/packed-archive.ts';
import { findCrateFaultsRefusal, findMissingRootFilesRefusal } from '../resolve/package-folder.ts';
import { buildUnreadProjectError } from '../resolve/proof-project.ts';
import { buildPublishCheckBlock, waitForPublishCheck } from './publish-check.ts';

type PublishResultDryRun = {
  isDryRun: true;
  name: PackageName;
  version: Version;
  integrity: Integrity;
  sizeBytes: number;
  entryPaths: string[];
};

type PublishResultPublished = {
  isDryRun: false;
  name: PackageName;
  version: Version;
  integrity: Integrity;
  sizeBytes: number;
  publishedAt: string;
  platformCheck?: PublishCheckResult;
};

export type PublishResult = PublishResultDryRun | PublishResultPublished;

type PublishStart = Extract<
  Awaited<ReturnType<RegistryClient['publish']['startPublish']>>,
  { success: true; }
>['value'];

type PublishUpload = PublishStart['upload'];

const formatOverridesLeftOutNotice = (overriddenNames: PackageName[]): string =>
{
  const displayNames = formatPackageDisplayNames(overriddenNames);

  return `rattlebell.json overrides ${displayNames}. The package is packed without these overrides, so a project that depends on it resolves the ranges the package declares.`;
};

const formatUnsafeDependenciesPackedNotice = (unsafeNames: PackageName[]): string =>
{
  const displayNames = formatPackageDisplayNames(unsafeNames);

  return `rattlebell.json lists ${displayNames} in unsafeDependencies; the package carries them as dependencies, so a project that installs it needs a version the platform accepted or its own entry in unsafeDependencies.`;
};

const PACKED_EXAMPLE_COUNT = 3;

// The allowlist applies below these two folders too, and to a file Git ignores, such as private notes. Give an example
// of each from the archive itself.
const reportPackedFiles = async (
  context: Pick<CommandContext, 'env' | 'report'>,
  folderPath: string,
  paths: string[],
): Promise<void> =>
{
  const folderExamples = [
    paths.find((path) => path.startsWith('node_modules/')),
    paths.find((path) => path.startsWith('target/')),
  ].filter((path) => path !== undefined);
  const ignoredPaths = await listIgnoredFiles({ folderPath: folderPath, paths: paths, env: context.env });
  const surprises = [...new Set([...folderExamples, ...ignoredPaths])];
  const leftCount = surprises.length - PACKED_EXAMPLE_COUNT;
  const leftText = leftCount > 0 ? `, and ${formatCount(leftCount, 'more file', 'more files')} Git ignores` : '';

  if (surprises.length > 0)
  {
    context.report({
      kind: 'notice',
      text: `The package includes ${
        surprises.slice(0, PACKED_EXAMPLE_COUNT).join(', ')
      }${leftText}. The list in .gitignore does not apply to a package. To leave files out, move them outside the package folder. Run \`bell publish --dry-run\` to see every file.`,
    });
  }
};

const formatNestedPackagesLeftOutNotice = (nestedPackagePaths: string[]): string =>
{
  const pathsText = nestedPackagePaths.map((nestedPackagePath) => formatAsciiJsonString(nestedPackagePath)).join(', ');

  return `The package is packed without ${pathsText}, since a folder with a ${MANIFEST_FILE_NAME} of its own is another package, which is published from there.`;
};

const findFailedProofRefusal = (manifest: ProjectManifest): BellError | null =>
{
  const failedProofEntries = listPackageEntries(manifest.failedProofDependencies);

  if (failedProofEntries.length === 0)
  {
    return null;
  }

  const versionsText = failedProofEntries
    .map(([name, version]) => formatPackageVersionDisplayName(name, version))
    .join(', ');
  const namesText = formatPackageDisplayNames(failedProofEntries.map(([name]) => name));

  return {
    code: 'version-not-accepted',
    message:
      `${MANIFEST_FILE_NAME} lists ${versionsText} in failedProofDependencies. A project that builds with a package whose proof failed is not packed or published.`,
    fix:
      `Replace ${namesText} with a version the platform accepted, added by \`bell add\` without a flag, or with another package, so that failedProofDependencies in ${MANIFEST_FILE_NAME} is empty, then run the command again.`,
  };
};

const buildNotLoggedInError = (registryUrl: string): BellError =>
{
  return {
    code: 'not-logged-in',
    message: `bell publish needs a login to ${registryUrl}, but there is none.`,
    fix:
      `Run \`bell login --registry ${registryUrl}\`, or set RATTLEBELL_TOKEN to a token of kind cli or ci, then run \`bell publish\` again.`,
  };
};

const buildNotLoggedInJobError = (registryUrl: string): BellError =>
{
  return {
    code: 'not-logged-in',
    message:
      `bell publish needs a token for ${registryUrl}, but this job of GitHub Actions has neither RATTLEBELL_TOKEN nor an OIDC token.`,
    fix:
      'Grant the job the permission `id-token: write` and have an owner of the scope add a trusted publisher of the package for this repository and workflow, or set RATTLEBELL_TOKEN from a secret that holds a ci token, then run the job again.',
  };
};

const loadPublishRegistry = async (params: {
  context: CommandContext;
  name: PackageName;
}): Promise<BellResult<RegistryClient>> =>
{
  if (params.context.token !== null)
  {
    return { success: true, value: params.context.registry };
  }

  const environment = findActionsEnvironment(params.context.env);

  if (!environment.success)
  {
    return environment;
  }

  switch (environment.value.kind)
  {
    case 'outside-actions':
    {
      return { success: false, error: buildNotLoggedInError(params.context.registryUrl) };
    }
    case 'job-without-oidc':
    {
      return { success: false, error: buildNotLoggedInJobError(params.context.registryUrl) };
    }
    case 'job-with-oidc':
    {
      const displayName = formatPackageDisplayName(params.name);

      params.context.report({
        kind: 'notice',
        text: `Exchanging the OIDC token of this GitHub Actions job for a token that publishes ${displayName}.`,
      });

      const oidcToken = await fetchActionsOidcToken({
        request: environment.value.request,
        audience: params.context.registryUrl,
        fetch: params.context.fetch,
      });

      if (!oidcToken.success)
      {
        return oidcToken;
      }

      const issued = await params.context.registry.trustedPublishing.exchangeOidcToken({
        name: params.name,
        oidcToken: oidcToken.value,
      });

      if (!issued.success)
      {
        return issued;
      }

      const { registryUrl, fetch } = params.context;

      return {
        success: true,
        value: createRegistryClient({ baseUrl: registryUrl, fetch: fetch, token: issued.value.secret }),
      };
    }
  }
};

const buildUploadUnreachableError = (uploadOrigin: string): BellError =>
{
  return {
    code: 'registry-unreachable',
    message: `The upload storage did not answer at ${uploadOrigin}.`,
    fix:
      'Check the network connection, then run `bell publish` again, which packs the same bytes and starts a new upload.',
  };
};

const buildUploadFailedError = (params: {
  uploadOrigin: string;
  status: number;
}): BellError =>
{
  return {
    code: 'upload-failed',
    message: `The upload storage at ${params.uploadOrigin} refused the package with status ${params.status}.`,
    fix:
      `Run \`bell publish\` again, which packs the same bytes and starts a new upload. If status ${params.status} comes back, report it to the maintainers of the registry.`,
  };
};

// Sends the headers of the registry and nothing else: the URL is presigned, so the token of the registry never goes
// to it. A message names only the origin, because the query carries the signature.
const uploadPackedArchive = async (params: {
  fetch: typeof fetch;
  upload: PublishUpload;
  bytes: Uint8Array;
}): Promise<BellResult<null>> =>
{
  const uploadOrigin = new URL(params.upload.url).origin;
  const answer = await fetchAnswer({
    fetch: params.fetch,
    url: params.upload.url,
    init: { method: 'PUT', headers: params.upload.headers, body: params.bytes },
    address: uploadOrigin,
    buildUnansweredError: buildUploadUnreachableError,
  });

  if (!answer.success)
  {
    return answer;
  }

  if (!answer.value.ok)
  {
    return {
      success: false,
      error: buildUploadFailedError({ uploadOrigin: uploadOrigin, status: answer.value.status }),
    };
  }

  return { success: true, value: null };
};

export const packPublishableProject = async (
  params: Pick<CommandContext, 'cwd' | 'env' | 'report'>,
): Promise<BellResult<PackedArchive>> =>
{
  const project = await loadProject(params.cwd);

  if (!project.success)
  {
    return project;
  }

  // Ahead of the checks of the path dependencies, which do not concern a package that is never published.
  const privateRefusal = findPrivatePackageRefusal(project.value.manifest);

  if (privateRefusal !== null)
  {
    return { success: false, error: privateRefusal };
  }

  const failedProofRefusal = findFailedProofRefusal(project.value.manifest);

  if (failedProofRefusal !== null)
  {
    return { success: false, error: failedProofRefusal };
  }

  const localPackages = await loadLocalPackages(project.value);

  if (!localPackages.success)
  {
    return localPackages;
  }

  const loaded = await loadProofPackage({
    manifest: project.value.manifest,
    folderPath: project.value.folderPath,
    rules: packedRules,
  });

  if (!loaded.success)
  {
    return { success: false, error: buildUnreadProjectError(loaded.error) };
  }

  const crateFaultsRefusal = findCrateFaultsRefusal(loaded.value);

  if (crateFaultsRefusal !== null)
  {
    return { success: false, error: crateFaultsRefusal };
  }

  const packed = await packPackageFolder(project.value.folderPath);

  if (!packed.success)
  {
    return packed;
  }

  const missingRootFilesRefusal = findMissingRootFilesRefusal({ ...loaded.value, archive: packed.value });

  if (missingRootFilesRefusal !== null)
  {
    return { success: false, error: missingRootFilesRefusal };
  }

  reportOtherRoots(packed.value.manifest.root, packed.value.entryPaths, params.report);
  await reportPackedFiles(params, project.value.folderPath, packed.value.entryPaths);

  const reportListNotice = <TItem>(items: TItem[], formatNotice: (items: TItem[]) => string): void =>
  {
    if (items.length > 0)
    {
      params.report({ kind: 'notice', text: formatNotice(items) });
    }
  };

  reportListNotice(listPackageNames(project.value.manifest.overrides), formatOverridesLeftOutNotice);
  reportListNotice(listPackageNames(project.value.manifest.unsafeDependencies), formatUnsafeDependenciesPackedNotice);
  reportListNotice(packed.value.nestedPackagePaths, formatNestedPackagesLeftOutNotice);

  return packed;
};

export const publishCommand: Command<'publish', PublishResult> = {
  run: async (input, context) =>
  {
    const packed = await packPublishableProject(context);

    if (!packed.success)
    {
      return packed;
    }

    const name = packed.value.manifest.name;
    const version = packed.value.manifest.version;
    const sizeBytes = packed.value.bytes.length;

    if (input.options['dry-run'])
    {
      return {
        success: true,
        value: {
          isDryRun: true,
          name: name,
          version: version,
          integrity: packed.value.integrity,
          sizeBytes: sizeBytes,
          entryPaths: packed.value.entryPaths,
        },
      };
    }

    // Before the OIDC token, whose own error would blame GitHub.
    if (context.offline !== null)
    {
      return { success: false, error: buildNetworkRequiredError() };
    }

    const registry = await loadPublishRegistry({ context: context, name: name });

    if (!registry.success)
    {
      return registry;
    }

    const started = await registry.value.publish.startPublish({
      name: name,
      version: version,
      sizeBytes: sizeBytes,
      integrity: packed.value.integrity,
    });

    if (!started.success)
    {
      return started;
    }

    const label = formatPackageVersionDisplayName(name, version);

    context.report({ kind: 'activity', label: `Uploading ${label}, ${formatByteSize(sizeBytes)}`, progress: null });

    const uploaded = await uploadPackedArchive({
      fetch: context.fetch,
      upload: started.value.upload,
      bytes: packed.value.bytes,
    });

    if (!uploaded.success)
    {
      return uploaded;
    }

    context.report({ kind: 'activity', label: `Finalizing ${label}`, progress: null });

    const finalized = await registry.value.publish.finalizePublish({
      name: name,
      version: version,
      uploadId: started.value.uploadId,
    });

    if (!finalized.success)
    {
      return finalized;
    }

    let check: PublishCheckResult | undefined;

    if (input.options.wait)
    {
      context.report({ kind: 'notice', text: `Published ${label}. Waiting for the platform check.` });
      check = await waitForPublishCheck(context, {
        name: name,
        version: version,
        integrity: packed.value.integrity,
      }, finalized.value);
    }

    return {
      success: true,
      value: {
        isDryRun: false,
        name: name,
        version: version,
        integrity: finalized.value.integrity,
        sizeBytes: sizeBytes,
        publishedAt: finalized.value.publishedAt,
        ...(check === undefined ? {} : { platformCheck: check }),
      },
    };
  },
  blocks: (result) =>
  {
    const label = formatPackageVersionDisplayName(result.name, result.version);

    if (!result.isDryRun)
    {
      return [
        buildStatus({ state: 'done', title: `Published ${label}`, lines: listArchiveLines(result) }),
        ...(result.platformCheck === undefined
          ? []
          : [buildPublishCheckBlock(result.platformCheck)]),
      ];
    }

    return [
      buildStatus({
        state: 'done',
        title: `Packed ${label} and published nothing`,
        lines: listArchiveLines(result),
        // A dry run is there to show them.
        body: [buildNote(...result.entryPaths)],
      }),
      buildNext({ command: 'publish', text: null }),
    ];
  },
  exitStatus: (result) =>
  {
    return result.isDryRun || result.platformCheck === undefined || result.platformCheck.state === 'accepted' ? 0 : 2;
  },
};
