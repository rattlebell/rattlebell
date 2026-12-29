import type { CommandEventActivity } from '../command.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';

export const formatActivityText = (activity: Pick<CommandEventActivity, 'label' | 'progress'>): string =>
{
  if (activity.progress === null)
  {
    return activity.label;
  }

  if (activity.progress.unit === 'bytes')
  {
    // Keep the changing figures at the start, even on a line too short for the compiler name.
    const { done, total } = activity.progress;
    const percent = Math.floor(done * 100 / total);

    return `${percent}%  ${formatByteSize(done)} of ${formatByteSize(total)}  ${activity.label}`;
  }

  return `${activity.label} ${activity.progress.done}/${activity.progress.total}`;
};
