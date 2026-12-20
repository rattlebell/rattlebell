import type { ReportCommandEvent } from '../command.ts';

// Reports an activity that counts up to its total: once at zero, unless there is nothing to count, and once more on
// each call of the function it answers, which counts one more as done.
export const startCountedActivity = (params: {
  report: ReportCommandEvent;
  label: string;
  total: number;
}): () => void =>
{
  let done = 0;

  const reportCount = (): void =>
  {
    params.report({ kind: 'activity', label: params.label, progress: { done: done, total: params.total } });
  };

  if (params.total > 0)
  {
    reportCount();
  }

  return () =>
  {
    done += 1;
    reportCount();
  };
};
