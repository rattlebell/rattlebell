import type { VerifiedBuildCommandText } from '../host.ts';

// For a trial script that did not start, on this machine or in a container that mounts the project.
export const buildTrialScriptFix = (commandText: VerifiedBuildCommandText): string =>
{
  return `The script lies in the folder of the project, and a file system mounted noexec starts no program. If that is the cause, mount it without noexec or move the project to another file system, then run \`${commandText}\` again.`;
};
