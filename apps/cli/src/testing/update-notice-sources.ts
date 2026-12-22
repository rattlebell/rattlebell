import type { Version } from '@rattlebell/contract/versions';

import type { UpdateNoticeSources } from '../update-notice/notice.ts';
import type { UpdateCheck } from '../update-notice/rules.ts';

export const SPEC_UPDATE_COMMAND = 'brew upgrade rattlebell';

export type FakeUpdateNoticeSources = {
  sources: UpdateNoticeSources;
  // Each check saved, in order.
  saved: UpdateCheck[];
  // The signal of each request, in order.
  requests: AbortSignal[];
};

// Sources at one moment that never reach npm: a request settles with the answer given, or with null once its signal
// aborts, as the real one does.
export const buildFakeUpdateNoticeSources = (params: {
  kept: UpdateCheck | null;
  answer: Promise<Version | null>;
  now: Date;
}): FakeUpdateNoticeSources =>
{
  const saved: UpdateCheck[] = [];
  const requests: AbortSignal[] = [];

  const sources: UpdateNoticeSources = {
    loadCheck: () => Promise.resolve(params.kept),
    saveCheck: (check) =>
    {
      saved.push(check);

      return Promise.resolve();
    },
    fetchLatestVersion: (signal) =>
    {
      const aborted = new Promise<null>((resolve) =>
      {
        signal.addEventListener('abort', () =>
        {
          resolve(null);
        });
      });

      requests.push(signal);

      return Promise.race([params.answer, aborted]);
    },
    now: () => params.now,
    updateCommand: SPEC_UPDATE_COMMAND,
  };

  return { sources: sources, saved: saved, requests: requests };
};
