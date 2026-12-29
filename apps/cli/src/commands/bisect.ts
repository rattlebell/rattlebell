import type { BellError } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import type { Command } from '../command.ts';
import type { BisectResult } from '../resolve/bisect/bisect-result.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { FrozenInstall } from './install.ts';

import { loadEarlierLockfile } from '../lib/earlier-lockfile.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { collectMissingDocuments, findNotStoredError } from '../lib/offline.ts';
import { parseRequiredOption } from '../lib/option-request.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { findProjectFolderPath } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { listBisectBlocks } from '../output/bisect-report.ts';
import { getBisectExitStatus } from '../resolve/bisect/bisect-result.ts';
import { bisectProject } from '../toolchain/bisect-run.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions, loadFrozenInstall } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

// Why an install would not take the locked versions of the project. The report names one document an offline run lacks;
// the error here names those of both lockfiles.
const findLockedVersionsError = async (params: {
  report: FrozenInstall['report'];
  lockfiles: LockfileFormat2[];
  loadDocument: LoadDocument;
}): Promise<BellError | null> =>
{
  if (params.report.success)
  {
    return null;
  }

  if (params.report.error.code !== 'not-stored')
  {
    return params.report.error;
  }

  const versions = params.lockfiles.flatMap(listLockedRegistryVersions);
  const { missingTexts } = await collectMissingDocuments(params.loadDocument, async (loadDocument) =>
  {
    return {
      success: true,
      value: await loadAnsweredLockedVersions({ loadDocument: loadDocument, versions: versions }),
    };
  });

  return findNotStoredError(missingTexts) ?? params.report.error;
};

export const bisectCommand: Command<'bisect', BisectResult> = {
  run: async (input, context) =>
  {
    const good = parseRequiredOption(
      { commandName: 'bisect', example: 'bell bisect --good HEAD~1' },
      {
        name: 'good',
        text: input.options.good,
        purpose: `names an earlier ${LOCKFILE_FILE_NAME} the project was proved with`,
      },
    );

    if (!good.success)
    {
      return good;
    }

    const timeoutSeconds = parsePositiveIntegerOption({
      commandName: 'bisect',
      optionName: 'timeout',
      text: input.options.timeout,
      maximum: CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
    });

    if (!timeoutSeconds.success)
    {
      return timeoutSeconds;
    }

    const projectFolderPath = await findProjectFolderPath(context.cwd);

    if (!projectFolderPath.success)
    {
      return projectFolderPath;
    }

    // Before the install, which asks the registry for the document of every locked package.
    const earlier = await loadEarlierLockfile({
      good: good.value,
      cwd: context.cwd,
      projectFolderPath: projectFolderPath.value,
      env: context.env,
    });

    if (!earlier.success)
    {
      return earlier;
    }

    const loadDocument = buildRunDocumentLoader(context);
    const frozen = await loadFrozenInstall({
      context: context,
      projectFolderPath: projectFolderPath.value,
      loadDocument: loadDocument,
    });

    if (!frozen.success)
    {
      return frozen;
    }

    const { locals, plan, report } = frozen.value;
    const lockedVersionsError = await findLockedVersionsError({
      report: report,
      lockfiles: [plan.lockfile, earlier.value.lockfile],
      loadDocument: loadDocument,
    });

    if (lockedVersionsError !== null)
    {
      return { success: false, error: lockedVersionsError };
    }

    return bisectProject({
      context: context,
      projectFolderPath: projectFolderPath.value,
      inputs: {
        root: plan.manifest,
        compiler: plan.lockfile.toolchain?.compiler ?? null,
        locals: locals,
        loadDocument: loadDocument,
        now: context.now(),
        earlier: earlier.value.lockfile,
        current: plan.lockfile,
      },
      earlierOrigin: earlier.value.origin,
      loadToolchains: buildRunToolchainLoader(context),
      registry: findRegistryOption(context),
      timeoutSeconds: timeoutSeconds.value,
    });
  },
  blocks: listBisectBlocks,
  exitStatus: getBisectExitStatus,
};
