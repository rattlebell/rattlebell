import type { WorkspaceCrate, WorkspaceCrateKind, WorkspaceTarget } from './workspace-plan.ts';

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
    dependencyNames: (params.dependencyNames ?? []).map((name) => packageNameSchema.parse(name)),
    ownTarget: ownTarget,
    verdictTarget: kind === 'program'
      ? ownTarget
      : { bazelPackage: `verdict/${params.name}`, label: `//verdict/${params.name}:verdict` },
  };
};
