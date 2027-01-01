import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import type { Command } from '../command.ts';
import type { BisectResult } from '../resolve/bisect/bisect-result.ts';

import { loadEarlierLockfile } from '../lib/earlier-lockfile.ts';
import { buildInterruptibleContext } from '../lib/interruptible-context.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { parseRequiredOption } from '../lib/option-request.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { findProjectFolderPath } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { listBisectBlocks } from '../output/bisect-report.ts';
import { getBisectExitStatus } from '../resolve/bisect/bisect-result.ts';
import { loadAnsweredLockedVersions } from '../resolve/load-documents.ts';
import { bisectProject } from '../toolchain/bisect-run.ts';
import { buildRunDocumentLoader, loadFrozenInstall } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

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

    const interruptible = buildInterruptibleContext(context);
    const loadDocument = buildRunDocumentLoader(interruptible.context);
    const frozen = await loadFrozenInstall({
      context: interruptible.context,
      projectFolderPath: projectFolderPath.value,
      loadDocument: loadDocument,
    });

    if (!frozen.success)
    {
      return frozen;
    }

    const { locals, plan, report } = frozen.value;
    // The report names one document an offline run lacks; this names those of both lockfiles.
    const namedReport = await nameEachMissingDocument(loadDocument, async (loadRecordedDocument) =>
    {
      if (!report.success && report.error.code === 'not-stored')
      {
        await loadAnsweredLockedVersions({
          loadDocument: loadRecordedDocument,
          versions: [plan.lockfile, earlier.value.lockfile].flatMap(listLockedRegistryVersions),
        });
      }

      return report;
    });

    if (!namedReport.success)
    {
      return namedReport;
    }

    return bisectProject({
      ...interruptible,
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
      loadToolchains: buildRunToolchainLoader(interruptible.context),
      registry: findRegistryOption(context),
      timeoutSeconds: timeoutSeconds.value,
    });
  },
  blocks: listBisectBlocks,
  exitStatus: getBisectExitStatus,
};
