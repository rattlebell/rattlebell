import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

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
  const registryArguments = registryOrigin === DEFAULT_REGISTRY_URL ? [] : ['--registry', registryOrigin];

  switch (command.kind)
  {
    case 'install':
    case 'outdated':
      return [command.kind, ...registryArguments];
    case 'add':
      // bell reads no option behind the separator, so a typed hyphen starts none.
      return [command.kind, ...registryArguments, '--', command.packageText];
  }
};
