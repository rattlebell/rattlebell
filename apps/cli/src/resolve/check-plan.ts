import type { BazelCommands, WorkspacePlan } from './workspace-plan.ts';

import { buildBazelCommands, listLibraryCrates } from './workspace-plan.ts';

export type CheckBuildPlan = {
  buildEventsPath: string;
  profilePath: string;
  bazelCommands: BazelCommands;
};

// The build of bell check in the workspace: the own target and the verdict of every crate, with the events that say
// what became of each.
export const planCheckBuild = (workspace: WorkspacePlan): CheckBuildPlan =>
{
  const buildEventsPath = `${workspace.outputFolderPath}/build-events.json`;
  // Bazel compresses the profile when its path ends in .gz.
  const profilePath = `${workspace.outputFolderPath}/bazel-profile.json`;
  const bazelCommands = buildBazelCommands(workspace, {
    verb: 'build',
    flags: ['--keep_going', `--build_event_json_file=${buildEventsPath}`, `--profile=${profilePath}`],
    targetLabels: [
      ...workspace.crates.map((crate) => crate.ownTarget.label),
      ...listLibraryCrates(workspace.crates).map((crate) => crate.verdictTarget.label),
    ],
  });

  return { buildEventsPath: buildEventsPath, profilePath: profilePath, bazelCommands: bazelCommands };
};
