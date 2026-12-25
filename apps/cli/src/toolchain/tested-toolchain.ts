import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedTestedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type {
  IndexTestedToolchain,
  RattleRevision,
  TestedToolchainBuildEvidence,
  TestedToolchainTarget,
  ToolchainPort,
} from '@rattlebell/contract/toolchains';

import type { CommandContext } from '../command.ts';

import { resolve } from 'node:path';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  getTestedToolchainBuildEvidence,
  testedToolchainTargetSchema,
  toolchainProofReachStatements,
  toolchainTargetSchema,
} from '@rattlebell/contract/toolchains';

import { saveLockfile } from '../lib/lockfile.ts';

// The toolchain a command works with: the verified one of x86_64-linux, or a tested one of a target only a port has.
export type ToolchainChoice =
  | { kind: 'verified'; }
  | { kind: 'tested'; target: TestedToolchainTarget; };

// Without --target the choice is the verified toolchain, on every machine.
export const parseToolchainChoice = (targetText: string | null): BellResult<ToolchainChoice> =>
{
  if (targetText === null || toolchainTargetSchema.safeParse(targetText).success)
  {
    return { success: true, value: { kind: 'verified' } };
  }

  const testedTarget = testedToolchainTargetSchema.safeParse(targetText);

  if (testedTarget.success)
  {
    return { success: true, value: { kind: 'tested', target: testedTarget.data } };
  }

  const targets = [...toolchainTargetSchema.options, ...testedToolchainTargetSchema.options].join(' or ');

  return {
    success: false,
    error: {
      code: 'invalid-request',
      message: `The value ${JSON.stringify(targetText)} of --target is no target bell builds for.`,
      fix: `Write ${targets} after --target, or leave --target out to take the verified toolchain.`,
    },
  };
};

export const formatToolchainPort = (port: ToolchainPort): string =>
{
  return `${port.repository} at ${port.commit}, under ${port.license}`;
};

const buildInstallCommandText = (target: TestedToolchainTarget): string =>
{
  return `bell toolchain install --target ${target}`;
};

// What the index says a tested toolchain stands on.
export type TestedToolchainGrounds = Pick<IndexTestedToolchain, 'publishedAt' | 'proofReach' | 'testRun'> & {
  buildEvidence: TestedToolchainBuildEvidence;
};

export const toTestedToolchainGrounds = (toolchain: IndexTestedToolchain): TestedToolchainGrounds =>
{
  return {
    publishedAt: toolchain.publishedAt,
    proofReach: toolchain.proofReach,
    testRun: toolchain.testRun,
    buildEvidence: getTestedToolchainBuildEvidence(toolchain),
  };
};

const buildEvidenceStatements = {
  'reproduced': 'More than one build gave the same archive.',
  'single-build': 'One build gave the archive, and no second build confirms its bytes.',
} as const satisfies Record<TestedToolchainBuildEvidence, string>;

export const formatTestedToolchainGrounds = (grounds: TestedToolchainGrounds): string[] =>
{
  const { passedCount, failedCount, skippedCount } = grounds.testRun;

  return [
    toolchainProofReachStatements[grounds.proofReach],
    `Test programs of the port: ${passedCount} passed, ${failedCount} failed, ${skippedCount} skipped.`,
    buildEvidenceStatements[grounds.buildEvidence],
  ];
};

export const toLockedTestedToolchain = (toolchain: IndexTestedToolchain): LockedTestedToolchain =>
{
  return {
    rattle: toolchain.rattle,
    target: toolchain.target,
    integrity: toolchain.integrity,
    port: toolchain.port,
  };
};

export type TestedToolchainInstallResult = {
  testedToolchain: LockedTestedToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
  // null when the lockfile named the toolchain, which reads no index.
  grounds: TestedToolchainGrounds | null;
};

type TestedToolchainProject = {
  folderPath: string;
  pin: RattleRevision | null;
  lockfile: Lockfile | null;
};

const isLockedForPin = (locked: LockedTestedToolchain, pin: RattleRevision | null): boolean =>
{
  return pin === null || locked.rattle === pin;
};

const installIntoTestedStore = async (params: {
  context: CommandContext;
  toolchain: LockedTestedToolchain;
  expectedSizeBytes: number | null;
}): Promise<BellResult<boolean>> =>
{
  if (await params.context.testedToolchains.has(params.toolchain))
  {
    return { success: true, value: false };
  }

  params.context.report({ kind: 'activity', label: 'Downloading the tested toolchain', progress: null });

  const answer = await params.context.registry.fetchTestedToolchainArchive(params.toolchain);

  if (!answer.success)
  {
    return answer;
  }

  const archive = toArchiveStream({
    response: answer.value,
    archiveText: `the tested toolchain of Rattle ${params.toolchain.rattle} for ${params.toolchain.target}`,
  });

  if (!archive.success)
  {
    return archive;
  }

  const added = await params.context.testedToolchains.add({
    key: params.toolchain,
    archive: archive.value,
    expectedIntegrity: params.toolchain.integrity,
    expectedSizeBytes: params.expectedSizeBytes,
  });

  return added.success ? { success: true, value: true } : added;
};

const findIndexTestedToolchain = async (params: {
  context: CommandContext;
  target: TestedToolchainTarget;
  rattle: RattleRevision | null;
}): Promise<BellResult<IndexTestedToolchain>> =>
{
  const index = await params.context.registry.toolchains.listToolchains({});

  if (!index.success)
  {
    return index;
  }

  const toolchain = index.value.testedToolchains.find((candidate) =>
  {
    return candidate.target === params.target && (params.rattle === null || candidate.rattle === params.rattle);
  });

  if (toolchain === undefined)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: `The registry lists no tested toolchain for ${params.target}${
          params.rattle === null ? '' : ` of Rattle ${params.rattle}`
        } that this bell can read.`,
        fix:
          'Run `bell toolchain ls` to see which tested toolchains the registry lists, or build without --target, which takes the verified toolchain.',
      },
    };
  }

  return { success: true, value: toolchain };
};

const buildFrozenError = (params: {
  message: string;
  target: TestedToolchainTarget;
  // The commit the arguments name, which the fix keeps; null without one.
  rattle: RattleRevision | null;
}): BellError =>
{
  const commandText = [
    buildInstallCommandText(params.target),
    ...(params.rattle === null ? [] : [params.rattle]),
    '--no-frozen-lockfile',
  ].join(' ');

  return {
    code: 'lockfile-frozen',
    message: params.message,
    fix: `Run \`${commandText}\` outside CI, then commit the new ${LOCKFILE_FILE_NAME}.`,
  };
};

// Installs a tested toolchain and locks it in the project. It never writes the pin of rattlebell.json, which names the
// commit of the verified toolchain, and takes only a toolchain of that commit, so both build one language and library.
export const installTestedToolchain = async (params: {
  context: CommandContext;
  target: TestedToolchainTarget;
  // The commit the arguments name; null without one.
  rattle: RattleRevision | null;
  // null outside a project, where no file is written.
  project: TestedToolchainProject | null;
  isFrozen: boolean;
}): Promise<BellResult<TestedToolchainInstallResult>> =>
{
  const pin = params.project?.pin ?? null;

  if (pin !== null && params.rattle !== null && params.rattle !== pin)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message:
          `The argument names Rattle ${params.rattle}, but ${MANIFEST_FILE_NAME} pins ${pin}, and a tested toolchain has to stand on the pinned commit.`,
        fix: `Run \`${
          buildInstallCommandText(params.target)
        }\` without a commit, or first pin the other commit with \`bell toolchain install ${params.rattle}\`.`,
      },
    };
  }

  const wanted = params.rattle ?? pin;
  const locked = params.project?.lockfile?.testedToolchain;

  // The locked toolchain stays, though the registry lists a newer one or one of another port.
  if (locked !== undefined && locked.target === params.target && isLockedForPin(locked, wanted))
  {
    const installed = await installIntoTestedStore({
      context: params.context,
      toolchain: locked,
      expectedSizeBytes: null,
    });

    return installed.success
      ? { success: true, value: { testedToolchain: locked, installed: installed.value, grounds: null } }
      : installed;
  }

  if (params.project !== null && params.isFrozen)
  {
    return {
      success: false,
      error: buildFrozenError({
        message: `${LOCKFILE_FILE_NAME} locks no tested toolchain for ${params.target}${
          wanted === null ? '' : ` of Rattle ${wanted}`
        }, and a frozen install never writes one.`,
        target: params.target,
        rattle: params.rattle,
      }),
    };
  }

  const listed = await findIndexTestedToolchain({ context: params.context, target: params.target, rattle: wanted });

  if (!listed.success)
  {
    return listed;
  }

  const toolchain = toLockedTestedToolchain(listed.value);
  const installed = await installIntoTestedStore({
    context: params.context,
    toolchain: toolchain,
    expectedSizeBytes: listed.value.sizeBytes,
  });

  if (!installed.success)
  {
    return installed;
  }

  if (params.project !== null)
  {
    const saved = await saveLockfile({
      projectFolderPath: params.project.folderPath,
      lockfile: {
        ...(params.project.lockfile ?? { formatVersion: 1, packages: {} }),
        testedToolchain: toolchain,
      },
    });

    if (!saved.success)
    {
      return saved;
    }
  }

  return {
    success: true,
    value: {
      testedToolchain: toolchain,
      installed: installed.value,
      grounds: toTestedToolchainGrounds(listed.value),
    },
  };
};

// The toolchain a build for the target takes with its absolute folder in the store, or the error that says why it has
// none.
export const findInstalledTestedToolchain = async (params: {
  context: CommandContext;
  target: TestedToolchainTarget;
  pin: RattleRevision | null;
  lockfile: Lockfile;
}): Promise<BellResult<{ toolchain: LockedTestedToolchain; folderPath: string; }>> =>
{
  const locked = params.lockfile.testedToolchain;
  const buildNotInstalled = (message: string): BellResult<never> =>
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-installed',
        message: message,
        fix: `Run \`${
          buildInstallCommandText(params.target)
        }\`, then run \`bell build --target ${params.target}\` again; or build without --target, which takes the verified toolchain.`,
      },
    };
  };

  if (locked === undefined || locked.target !== params.target)
  {
    return buildNotInstalled(`${LOCKFILE_FILE_NAME} locks no tested toolchain for ${params.target}.`);
  }

  if (!isLockedForPin(locked, params.pin))
  {
    return buildNotInstalled(
      `${LOCKFILE_FILE_NAME} locks a tested toolchain of Rattle ${locked.rattle}, but ${MANIFEST_FILE_NAME} pins ${
        String(params.pin)
      }.`,
    );
  }

  if (!(await params.context.testedToolchains.has(locked)))
  {
    return buildNotInstalled(
      `The store does not hold the tested toolchain of Rattle ${locked.rattle} for ${params.target} that ${LOCKFILE_FILE_NAME} locks.`,
    );
  }

  return {
    success: true,
    // Resolved against cwd, since the compiler would resolve a relative folder against one of its own.
    value: {
      toolchain: locked,
      folderPath: resolve(params.context.cwd, params.context.testedToolchains.getFolderPath(locked)),
    },
  };
};
