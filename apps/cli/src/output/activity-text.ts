import type { CommandEventActivity } from '../command.ts';

export const formatActivityText = (activity: Pick<CommandEventActivity, 'label' | 'progress'>): string =>
{
  if (activity.progress === null)
  {
    return activity.label;
  }

  return `${activity.label} ${activity.progress.done}/${activity.progress.total}`;
};
