import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../../command.ts';
import type { DirectStepEndStopped, LocalCheckPackage } from '../../resolve/direct/outcome.ts';
import type { DirectCrate } from '../../resolve/direct/plan.ts';
import type { DirectRecipe } from '../../resolve/direct/recipe.ts';
import type { WorkspaceCrate, WorkspacePlan } from '../../resolve/workspace-plan.ts';
import type { CompilerRoute } from '../host.ts';
import type { RattleTreeFolderFound } from '../rattle-home.ts';

import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { copyCrateSources } from '../../lib/crate-sources.ts';
import { attemptFileSystemCall, deleteFolderTree } from '../../lib/file-system.ts';
import { formatCount } from '../../lib/format-count.ts';
import { toLocalCheckPackages, toStoppedPackages } from '../../resolve/direct/outcome.ts';
import { findDirectDoubt, planDirectSteps } from '../../resolve/direct/plan.ts';
import { findDirectRecipe } from '../../resolve/direct/recipe.ts';
import { loadDirectKit } from './direct-kit.ts';
import { runDirectSteps, shortenTimeout } from './run-steps.ts';

const DIRECT_CHECK_FOLDER_PATH = '.rattlebell/check-direct';
const DIRECT_KITS_FOLDER_NAME = 'direct-kits';

// The result of a direct check. It stands under a key of its own, so what reads the packages of a check through Bazel
// finds none here.
export type LocalCheckResult = {
  localCheck: {
    // One per package of the graph, each after the packages it depends on, the root project last.
    packages: LocalCheckPackage[];
  };
};

const buildUnsupportedError = (message: string): BellError =>
{
  return {
    code: 'direct-check-unsupported',
    message: message,
    fix: 'Run `bell check` without --experimental-direct, which checks through Bazel.',
  };
};

type DirectKitSource = {
  kind: 'ready';
  recipe: DirectRecipe;
  kitFolderPath: string;
};

const loadKitSource = async (params: {
  tree: RattleTreeFolderFound;
  route: CompilerRoute;
  lockfile: Lockfile;
  timeout: ChildProcessTimeout | null;
  context: CommandContext;
}): Promise<BellResult<DirectKitSource | DirectStepEndStopped>> =>
{
  const toolchain = params.lockfile.toolchain;

  if (params.route.kind !== 'native')
  {
    return {
      success: false,
      error: buildUnsupportedError('A direct check runs on x86-64 Linux only, and this machine is another.'),
    };
  }

  if (params.tree.kind !== 'in-store' || toolchain === undefined)
  {
    return {
      success: false,
      error: buildUnsupportedError(
        'A direct check takes only the proof kit of the store, and RATTLE_HOME names another Rattle tree.',
      ),
    };
  }

  const recipe = findDirectRecipe(toolchain.rattle);

  if (recipe === null)
  {
    return {
      success: false,
      error: buildUnsupportedError(`This bell knows no direct check for the Rattle toolchain ${toolchain.rattle}.`),
    };
  }

  const proofKitIntegrity = await params.context.proofKits.loadIntegrity(toolchain);

  if (!proofKitIntegrity.success)
  {
    return proofKitIntegrity;
  }

  if (proofKitIntegrity.value === null)
  {
    return {
      success: false,
      error: buildUnsupportedError(
        `The proof kit ${params.tree.folderPath} does not record what it was unpacked from.`,
      ),
    };
  }

  const kit = await loadDirectKit({
    recipe: recipe,
    treeFolderPath: params.tree.folderPath,
    proofKitIntegrity: proofKitIntegrity.value,
    kitsFolderPath: join(
      dirname(params.context.proofKits.rootFolderPath),
      DIRECT_KITS_FOLDER_NAME,
      toolchain.target,
      toolchain.rattle,
      integrityToHexDigest(toolchain.integrity),
    ),
    timeout: params.timeout,
    reportPreparation: () =>
    {
      params.context.report({
        kind: 'activity',
        label: 'Preparing the direct check, once per proof kit',
        progress: null,
      });
    },
  });

  if (!kit.success)
  {
    return kit;
  }

  return kit.value.kind === 'stopped'
    ? { success: true, value: kit.value }
    : { success: true, value: { kind: 'ready', recipe: recipe, kitFolderPath: kit.value.folderPath } };
};

// The folder the plan copies the sources of the crate from, which it names beside the folder of the crate in the
// workspace of Bazel.
const getPackageFolderPath = (plan: WorkspacePlan, crate: WorkspaceCrate): string =>
{
  const plannedFolderPath = `${plan.workspaceFolderPath}/${crate.ownTarget.bazelPackage}`;
  const sourceCopy = [...plan.dependencySourceCopies, plan.rootSourceCopy].find((candidate) =>
  {
    return candidate.workspaceCrateFolderPath === plannedFolderPath;
  });

  if (sourceCopy === undefined)
  {
    throw new Error(`The plan of the check copies no sources of the crate ${crate.name}.`);
  }

  return sourceCopy.packageFolderPath;
};

const loadDirectCrate = async (
  workspaceFolderPath: string,
  crate: WorkspaceCrate,
): Promise<BellResult<DirectCrate>> =>
{
  const folderPath = join(workspaceFolderPath, crate.ownTarget.bazelPackage);

  return attemptFileSystemCall({
    action: 'list the folder',
    path: folderPath,
    call: async () =>
    {
      const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });
      const filePaths = entries.filter((entry) => entry.isFile()).map((entry) =>
      {
        return join(entry.parentPath, entry.name).slice(folderPath.length + 1);
      });

      return { crate: crate, filePaths: filePaths };
    },
  });
};

const checkInFolder = async (params: {
  plan: WorkspacePlan;
  source: DirectKitSource;
  treeFolderPath: string;
  runFolderPath: string;
  // Bounds the whole check since startedMs, the copying of the sources included.
  timeout: ChildProcessTimeout | null;
  startedMs: number;
  context: CommandContext;
}): Promise<BellResult<LocalCheckResult>> =>
{
  const workspaceFolderPath = join(params.runFolderPath, 'workspace');
  const { crates } = params.plan;
  const directCrates: DirectCrate[] = [];

  for (const crate of crates)
  {
    const crateFolderPath = join(workspaceFolderPath, crate.ownTarget.bazelPackage);
    const created = await attemptFileSystemCall({
      action: 'create the folder',
      path: crateFolderPath,
      call: () => mkdir(crateFolderPath, { recursive: true }),
    });
    const copied = created.success
      ? await copyCrateSources({
        packageFolderPath: getPackageFolderPath(params.plan, crate),
        workspaceCrateFolderPath: crateFolderPath,
      })
      : created;

    if (!copied.success)
    {
      return copied;
    }

    // The steps read the copy alone, so an edit during the check changes nothing about it.
    const directCrate = await loadDirectCrate(workspaceFolderPath, crate);

    if (!directCrate.success)
    {
      return directCrate;
    }

    directCrates.push(directCrate.value);
  }

  const doubts = new Map<PackageName, string>();
  const plannedCrates: DirectCrate[] = [];

  for (const directCrate of directCrates)
  {
    const { name, dependencyNames } = directCrate.crate;
    const doubt = findDirectDoubt(directCrate, crates, params.source.recipe);

    if (doubt !== null)
    {
      doubts.set(name, doubt);
    }
    else if (dependencyNames.every((dependencyName) => plannedCrates.some((it) => it.crate.name === dependencyName)))
    {
      plannedCrates.push(directCrate);
    }
  }

  params.context.report({
    kind: 'activity',
    label: `Checking ${formatCount(crates.length, 'crate', 'crates')} without Bazel`,
    progress: null,
  });

  const steps = planDirectSteps({
    recipe: params.source.recipe,
    crates: plannedCrates,
    treeFolderPath: params.treeFolderPath,
    kitFolderPath: params.source.kitFolderPath,
    outputFolderPath: join(params.runFolderPath, 'out'),
  });
  const ends = await runDirectSteps({
    steps: steps,
    compilerPath: join(params.treeFolderPath, TOOLCHAIN_COMPILER_PATH),
    workspaceFolderPath: workspaceFolderPath,
    timeout: shortenTimeout(params.timeout, params.startedMs),
    report: (_step, lines) =>
    {
      for (const { stream, line } of lines)
      {
        params.context.report({ kind: 'compiler-output', stream: stream, line: line });
      }
    },
  });

  return {
    success: true,
    value: {
      localCheck: { packages: toLocalCheckPackages({ crates: crates, steps: steps, ends: ends, doubts: doubts }) },
    },
  };
};

// Checks the crates of the plan by running the steps of the rules of Rattle itself. Every run proves every crate in a
// new folder of its own and takes nothing from an earlier one but the direct kit.
export const runDirectCheck = async (params: {
  plan: WorkspacePlan;
  tree: RattleTreeFolderFound;
  route: CompilerRoute;
  lockfile: Lockfile;
  projectFolderPath: string;
  timeout: ChildProcessTimeout | null;
  context: CommandContext;
}): Promise<BellResult<LocalCheckResult>> =>
{
  const startedMs = performance.now();
  const loaded = await loadKitSource(params);

  if (!loaded.success)
  {
    return loaded;
  }

  const source = loaded.value;

  if (source.kind === 'stopped')
  {
    return {
      success: true,
      value: { localCheck: { packages: toStoppedPackages(params.plan.crates, source) } },
    };
  }

  const runsFolderPath = join(params.projectFolderPath, DIRECT_CHECK_FOLDER_PATH);
  const runFolderPath = await attemptFileSystemCall({
    action: 'create a folder in',
    path: runsFolderPath,
    call: async () =>
    {
      await mkdir(runsFolderPath, { recursive: true });

      return mkdtemp(join(runsFolderPath, 'run-'));
    },
  });

  if (!runFolderPath.success)
  {
    return runFolderPath;
  }

  try
  {
    return await checkInFolder({
      plan: params.plan,
      source: source,
      treeFolderPath: params.tree.folderPath,
      runFolderPath: runFolderPath.value,
      timeout: params.timeout,
      startedMs: startedMs,
      context: params.context,
    });
  }
  finally
  {
    await deleteFolderTree(runFolderPath.value);
  }
};
