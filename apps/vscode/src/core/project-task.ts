import { holdsTaskVariable } from './bell-start.ts';

export const projectTaskActions = ['build', 'test', 'check', 'prove', 'lint', 'fmt --check'] as const;

// A task in tasks.json names one action. Its text never becomes a command line.
export const buildProjectTaskArguments = (params: {
  action: unknown;
  folderPath: string;
  bellPath: string;
  registryOrigin: string | null;
}): string[] | null =>
{
  const action = projectTaskActions.find((candidate) => candidate === params.action);

  if (
    action === undefined || params.bellPath === '' || params.registryOrigin === null
    || holdsTaskVariable([params.folderPath, params.bellPath, params.registryOrigin])
  )
  {
    return null;
  }

  const command = action === 'fmt --check' ? ['fmt', '--check'] : [action];

  return [...command, '--registry', params.registryOrigin];
};
