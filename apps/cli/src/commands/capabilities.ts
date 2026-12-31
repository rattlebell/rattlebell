import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';

import type { Command } from '../command.ts';
import type { CapabilitiesResult } from '../resolve/capabilities/capability-list.ts';

import { findKnownProof } from '../lib/known-proof.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { listCapabilitiesBlocks } from '../output/capability-blocks.ts';
import { buildCapabilitiesResult } from '../resolve/capabilities/capability-list.ts';
import { listLockedSources } from '../resolve/capabilities/locked-sources.ts';
import { listAcceptedNames } from '../resolve/known-proof.ts';
import { loadAnsweredLockedVersions } from '../resolve/load-documents.ts';
import { listProvedLockedVersions } from '../resolve/locked-versions.ts';
import { loadProjectReadings } from '../toolchain/capability-readings.ts';
import { CAPABILITIES_COMMAND_TEXT, openBuildRun } from '../toolchain/project-run.ts';
import { buildRunDocumentLoader } from './install.ts';

export const capabilitiesCommand: Command<'capabilities', CapabilitiesResult> = {
  run: async (_, context) =>
  {
    const opened = await openBuildRun({
      context: context,
      commandText: CAPABILITIES_COMMAND_TEXT,
      target: PROVING_COMPILER_TARGET,
    });

    if (!opened.success)
    {
      return opened;
    }

    const { lockfile, project, run } = opened.value;
    const toolchain = lockfile.toolchain ?? null;
    const loaded = await loadProjectReadings({
      context: context,
      opened: opened.value,
      sources: listLockedSources(lockfile, toolchain?.compilerIntegrity ?? null),
    });

    if (!loaded.success)
    {
      return loaded;
    }

    const { proofInputDigest, readings } = loaded.value;
    const knownProof = proofInputDigest === null ? null : await findKnownProof({
      store: context.store,
      projectFolderPath: project.folderPath,
      proofInputDigest: proofInputDigest,
    });

    context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

    const { proved, unchecked } = listProvedLockedVersions({
      locked: await loadAnsweredLockedVersions({
        loadDocument: buildRunDocumentLoader(context),
        versions: listLockedRegistryVersions(lockfile),
      }),
      compiler: toolchain?.compiler ?? null,
    });

    return {
      success: true,
      value: buildCapabilitiesResult({
        project: run.project,
        lockfile: lockfile,
        readings: readings,
        provedNames: new Set([...proved, ...listAcceptedNames(knownProof?.packages ?? [])]),
        unchecked: unchecked,
      }),
    };
  },
  blocks: listCapabilitiesBlocks,
};
