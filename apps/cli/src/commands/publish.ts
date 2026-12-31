import type { PackedArchive } from '@rattlebell/archive/pack';
import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { packPackageFolder } from '@rattlebell/archive/pack';
import { findPrivatePackageRefusal, formatAsciiJsonString } from '@rattlebell/archive/rules';
import { fetchAnswer } from '@rattlebell/contract/client';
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
import type { Project } from '../lib/project.ts';
import type { PublishCheckResult } from './publish-check.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { formatCount } from '../lib/format-count.ts';
import { fetchActionsOidcToken, findActionsEnvironment } from '../lib/github-actions.ts';
import { listIgnoredFiles } from '../lib/ignored-files.ts';
import { buildNetworkRequiredError } from '../lib/offline.ts';
import { reportOtherRoots } from '../lib/package-sources.ts';
import { loadLocalPackages, loadProject } from '../lib/project.ts';
import { formatLoginCall } from '../lib/registry.ts';
import { buildNext, buildNote, buildStatus } from '../output/blocks.ts';
import { listArchiveLines } from '../output/packed-archive.ts';
import { openTokenClient } from '../private-packages/token-client.ts';
import { findCrateFaultsRefusal, findMissingRootFilesRefusal } from '../resolve/package-folder.ts';
import { buildUnreadProjectError } from '../resolve/proof-project.ts';
import { buildPublishCheckBlock, loadPrivateWaitRefusal, waitForPublishCheck } from './publish-check.ts';
import {
  askForVisibility,
  findVisibilityRefusal,
  getPublishedVisibility,
  parseVisibilityOptions,
} from './publish-visibility.ts';

type PublishResultDryRun = {
  isDryRun: true;
  name: PackageName;
  version: Version;
  integrity: Integrity;
  sizeBytes: number;
  // What the call asks for; null where it names neither, because a dry run asks nobody.
  visibility: PackageVisibility | null;
  entryPaths: string[];
};

type PublishResultPublished = {
  isDryRun: false;
  name: PackageName;
  version: Version;
  integrity: Integrity;
  sizeBytes: number;
  visibility: PackageVisibility;
  publishedAt: string;
  platformCheck?: PublishCheckResult;
};

export type PublishResult = PublishResultDryRun | PublishResultPublished;

type PublishCalls = RegistryClient['publish'];

type PublishStart = Extract<
  Awaited<ReturnType<PublishCalls['startPublish']>>,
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

const buildNotLoggedInError = (context: Pick<CommandContext, 'registryUrl' | 'env'>): BellError =>
{
  const loginCall = formatLoginCall(context);

  return {
    code: 'not-logged-in',
    message: `bell publish needs a login to ${context.registryUrl}, but there is none.`,
    fix: `Run \`${loginCall}\`, or set RATTLEBELL_TOKEN to a token of kind cli or ci, then run \`bell publish\` again.`,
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
}): Promise<BellResult<Pick<RegistryClient, 'publish'>>> =>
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
      return { success: false, error: buildNotLoggedInError(params.context) };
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

      return {
        success: true,
        value: openTokenClient({
          registryUrl: params.context.registryUrl,
          fetch: params.context.fetch,
          token: issued.value.secret,
        }),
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

const packLoadedProject = async (
  params: Pick<CommandContext, 'env' | 'report'>,
  project: Project,
): Promise<BellResult<PackedArchive>> =>
{
  // Ahead of the checks of the path dependencies, which do not concern a package that is never published.
  const privateRefusal = findPrivatePackageRefusal(project.manifest);

  if (privateRefusal !== null)
  {
    return { success: false, error: privateRefusal };
  }

  const failedProofRefusal = findFailedProofRefusal(project.manifest);

  if (failedProofRefusal !== null)
  {
    return { success: false, error: failedProofRefusal };
  }

  const localPackages = await loadLocalPackages(project);

  if (!localPackages.success)
  {
    return localPackages;
  }

  const loaded = await loadProofPackage({
    manifest: project.manifest,
    folderPath: project.folderPath,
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

  const packed = await packPackageFolder(project.folderPath);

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
  await reportPackedFiles(params, project.folderPath, packed.value.entryPaths);

  const reportListNotice = <TItem>(items: TItem[], formatNotice: (items: TItem[]) => string): void =>
  {
    if (items.length > 0)
    {
      params.report({ kind: 'notice', text: formatNotice(items) });
    }
  };

  reportListNotice(listPackageNames(project.manifest.overrides), formatOverridesLeftOutNotice);
  reportListNotice(listPackageNames(project.manifest.unsafeDependencies), formatUnsafeDependenciesPackedNotice);
  reportListNotice(packed.value.nestedPackagePaths, formatNestedPackagesLeftOutNotice);

  return packed;
};

export const packPublishableProject = async (
  params: Pick<CommandContext, 'cwd' | 'env' | 'report'>,
): Promise<BellResult<PackedArchive>> =>
{
  const project = await loadProject(params.cwd);

  return project.success ? await packLoadedProject(params, project.value) : project;
};

export const publishCommand: Command<'publish', PublishResult> = {
  run: async (input, context) =>
  {
    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const flagged = parseVisibilityOptions({ options: input.options, name: project.value.manifest.name });

    if (!flagged.success)
    {
      return flagged;
    }

    const packed = await packLoadedProject(context, project.value);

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
          visibility: flagged.value,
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

    // A job that publishes with an OIDC token asks nobody, so the registry decides there.
    const asked = flagged.value === null && context.token !== null
      ? await askForVisibility({ context: context, name: name })
      : flagged;

    if (!asked.success)
    {
      return asked;
    }

    const startRequest: Parameters<PublishCalls['startPublish']>[0] = {
      name: name,
      version: version,
      sizeBytes: sizeBytes,
      integrity: packed.value.integrity,
    };

    // Left out in place of null, here and below, so a registry that knows public packages alone gets the request it
    // knows.
    if (asked.value !== null)
    {
      startRequest.visibility = asked.value;
    }

    const started = await registry.value.publish.startPublish(startRequest);

    if (!started.success)
    {
      return started;
    }

    const visibilityRefusal = findVisibilityRefusal({ asked: asked.value, answered: started.value.visibility });

    if (visibilityRefusal !== null)
    {
      return { success: false, error: visibilityRefusal };
    }

    const visibility = getPublishedVisibility(started.value.visibility);

    if (input.options.wait && visibility === 'private')
    {
      const waitRefusal = await loadPrivateWaitRefusal({ context: context, name: name });

      if (waitRefusal !== null)
      {
        return { success: false, error: waitRefusal };
      }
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

    const finalizeRequest: Parameters<PublishCalls['finalizePublish']>[0] = {
      name: name,
      version: version,
      uploadId: started.value.uploadId,
    };

    if (started.value.visibility !== null)
    {
      finalizeRequest.visibility = started.value.visibility;
    }

    const finalized = await registry.value.publish.finalizePublish(finalizeRequest);

    if (!finalized.success)
    {
      return finalized;
    }

    let check: PublishCheckResult | undefined;

    if (input.options.wait)
    {
      context.report({ kind: 'notice', text: `Published ${label}. Waiting for the platform check.` });
      check = await waitForPublishCheck({
        context: context,
        packed: { name: name, version: version, integrity: packed.value.integrity },
        receipt: finalized.value,
        visibility: visibility,
      });
    }

    return {
      success: true,
      value: {
        isDryRun: false,
        name: name,
        version: version,
        integrity: finalized.value.integrity,
        sizeBytes: sizeBytes,
        visibility: visibility,
        publishedAt: finalized.value.publishedAt,
        ...(check === undefined ? {} : { platformCheck: check }),
      },
    };
  },
  blocks: (result) =>
  {
    const name = formatPackageVersionDisplayName(result.name, result.version);
    const label = result.visibility === 'private' ? `${name} as private` : name;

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
      buildNext({ command: result.visibility === null ? 'publish' : `publish --${result.visibility}`, text: null }),
    ];
  },
  exitStatus: (result) =>
  {
    return result.isDryRun || result.platformCheck === undefined || result.platformCheck.state === 'accepted' ? 0 : 2;
  },
};
