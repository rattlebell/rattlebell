import type { BellCommand } from './bell-command.ts';

// The arguments of one start of bell, each passed as it is and never through a shell.
export const buildBellArguments = (command: BellCommand, registryOrigin: string): string[] =>
{
  // Always named, since bell asks the registry of RATTLEBELL_REGISTRY where no option names one.
  const registryArguments = ['--registry', registryOrigin];

  switch (command.kind)
  {
    case 'install':
    case 'outdated':
      return [command.kind, ...registryArguments];
    case 'add':
      // bell reads no option behind the separator, so a typed hyphen starts none.
      return [command.kind, ...registryArguments, '--', command.packageText];
    case 'tree':
      return [command.kind, ...registryArguments, '--offline'];
    case 'dependents':
      return ['tree', '--invert', ...registryArguments, '--offline', '--', command.packageText];
    case 'why':
      return [command.kind, ...registryArguments, '--offline', '--', command.packageText];
  }
};
