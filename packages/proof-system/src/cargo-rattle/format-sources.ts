import type { BellResult } from '@rattlebell/contract/errors';

import type { FormatAnswer, FormatRun } from '../proof-system.ts';
import type { ToolHost } from './tool-run.ts';

export const formatSources = (host: ToolHost, run: FormatRun): Promise<BellResult<FormatAnswer[]>> =>
{
  return Promise.reject(
    new Error(`cargo-rattle formats none of the ${run.sources.length} sources yet, on ${JSON.stringify(host)}.`),
  );
};
