type BellCommandInstall = {
  kind: 'install';
};

type BellCommandAdd = {
  kind: 'add';
  // As the user typed it, such as @acme/http or acme__http@^1.0.0.
  packageText: string;
};

type BellCommandOutdated = {
  kind: 'outdated';
};

export type BellCommand = BellCommandInstall | BellCommandAdd | BellCommandOutdated;

// The arguments of one start of bell, each passed as it is and never through a shell.
export const buildBellArguments = (command: BellCommand, registryOrigin: string): string[] =>
{
  throw new Error(`Not built yet: ${command.kind} ${registryOrigin}`);
};
