import type { JudgedEntry } from '../core/entry-judgment.ts';
import type { MarkedEntry } from '../core/standing-marks.ts';

import { findStandingMarks } from '../core/standing-marks.ts';
import { FAILURE_AGE_MS } from '../registry/package-lookup.ts';

export const DRAW_DELAY_MS = 500;

export type MarkSchedule = {
  // Once the text rests for DRAW_DELAY_MS, in place of any draw that is due or runs.
  scheduleDraw: () => void;
  dispose: () => void;
};

// The draws of one document over time. It knows nothing of VS Code, so a spec runs it.
export const createMarkSchedule = (params: {
  // null once the draw is canceled.
  judge: (isCanceled: () => boolean) => Promise<JudgedEntry[] | null>;
  draw: (entries: MarkedEntry[]) => void;
}): MarkSchedule =>
{
  let lastEntries: MarkedEntry[] = [];
  let lastRun: AbortController | null = null;

  const drawMarks = async (signal: AbortSignal): Promise<void> =>
  {
    const judged = await params.judge(() => signal.aborted);

    if (judged === null || signal.aborted)
    {
      return;
    }

    const standing = findStandingMarks({ judged: judged, lastEntries: lastEntries });

    lastEntries = standing.entries;
    params.draw(standing.entries);

    if (standing.isRedrawDue)
    {
      // Counted from the last answer of the draw, so none of its failures stands any longer.
      startRun(FAILURE_AGE_MS);
    }
  };

  const startRun = (delayMs: number): void =>
  {
    const run = new AbortController();
    const timer = setTimeout(() =>
    {
      void drawMarks(run.signal);
    }, delayMs);

    run.signal.addEventListener('abort', () =>
    {
      clearTimeout(timer);
    });
    lastRun?.abort();
    lastRun = run;
  };

  return {
    scheduleDraw: () =>
    {
      startRun(DRAW_DELAY_MS);
    },
    dispose: () =>
    {
      lastRun?.abort();
    },
  };
};
