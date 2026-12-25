import type { WorkspaceCrate, WorkspaceCrateKind, WorkspacePlan, WorkspaceTarget } from './workspace-plan.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

// A crate as the plan places it, a library unless the spec says otherwise.
export const buildSpecWorkspaceCrate = (params: {
  name: string;
  version?: string;
  kind?: WorkspaceCrateKind;
  dependencyNames?: string[];
}): WorkspaceCrate =>
{
  const kind = params.kind ?? 'library';
  const ownTarget: WorkspaceTarget = { bazelPackage: params.name, label: `//${params.name}:${params.name}` };

  return {
    name: packageNameSchema.parse(params.name),
    version: versionSchema.parse(params.version ?? '1.0.0'),
    kind: kind,
    rootPath: kind === 'program' ? 'src/main.rt' : 'src/lib.rt',
    dependencyNames: (params.dependencyNames ?? []).map((name) => packageNameSchema.parse(name)),
    ownTarget: ownTarget,
    verdictTarget: kind === 'program'
      ? ownTarget
      : { bazelPackage: `verdict/${params.name}`, label: `//verdict/${params.name}:verdict` },
  };
};

// The plan of the program app above the library geometry, with one file and one flag of each kind.
export const buildSpecWorkspacePlan = (folderName: 'check' | 'prove'): WorkspacePlan =>
{
  const outputFolderPath = `/work/app/.rattlebell/${folderName}`;
  const workspaceFolderPath = `${outputFolderPath}/workspace`;
  const rootCrate = buildSpecWorkspaceCrate({ name: 'app', kind: 'program', dependencyNames: ['geometry'] });

  return {
    workspaceFolderPath: workspaceFolderPath,
    outputFolderPath: outputFolderPath,
    files: [{ relativePath: 'MODULE.bazel', text: 'bazel_dep(name = "rattle")\n' }],
    dependencySourceCopies: [],
    rootSourceCopy: { packageFolderPath: '/work/app', workspaceCrateFolderPath: `${workspaceFolderPath}/app` },
    crates: [buildSpecWorkspaceCrate({ name: 'geometry' }), rootCrate],
    rootTarget: rootCrate.ownTarget,
    buildFlags: ['--color=no'],
    downloadFlags: { sparingFlags: ['--spare'], plainFlags: ['--plain'] },
  };
};
