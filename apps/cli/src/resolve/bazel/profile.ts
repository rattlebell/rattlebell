import { z } from 'zod';

import { parseJsonText } from '../json-text.ts';

const bazelProfileSchema = z.object({
  traceEvents: z.array(z.unknown()),
});

// A build action can write the file, so a time past the range of exact numbers reads as no event.
const profileTimeSchema = z.number().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);

// The times are microseconds from the start of the command; the launch of Bazel lies before it.
const completeEventSchema = z.object({
  ph: z.literal('X'),
  cat: z.string().default(''),
  ts: profileTimeSchema,
  dur: profileTimeSchema.nonnegative(),
});

const ACTION_CATEGORY = 'action processing';
const FETCH_CATEGORIES = ['Fetching repository', 'bazel module processing'];

type ProfileInterval = {
  category: string;
  startUs: number;
  endUs: number;
};

// Disjoint parts that add up to the whole run.
type BazelPhaseTimes = {
  launchMs: number;
  fetchMs: number;
  // What is neither of the others, for the most part the analysis.
  analysisMs: number;
  actionMs: number;
};

const parseCompleteEvents = (text: string): ProfileInterval[] =>
{
  const json = parseJsonText(text);

  if (json.kind === 'not-json')
  {
    return [];
  }

  const profile = bazelProfileSchema.safeParse(json.value);

  if (!profile.success)
  {
    return [];
  }

  return profile.data.traceEvents.flatMap((traceEvent): ProfileInterval[] =>
  {
    const event = completeEventSchema.safeParse(traceEvent);

    if (!event.success)
    {
      return [];
    }

    return [{ category: event.data.cat, startUs: event.data.ts, endUs: event.data.ts + event.data.dur }];
  });
};

// The time after 0 that at least one of the intervals covers; what lies before 0 belongs to the start of Bazel.
const measureCoveredUs = (intervals: ProfileInterval[]): number =>
{
  let coveredUs = 0;
  let coveredUntilUs = 0;

  for (const interval of intervals.toSorted((left, right) => left.startUs - right.startUs))
  {
    if (interval.endUs > coveredUntilUs)
    {
      coveredUs += interval.endUs - Math.max(interval.startUs, coveredUntilUs);
      coveredUntilUs = interval.endUs;
    }
  }

  return coveredUs;
};

// Reads the text of the file Bazel wrote by --profile; null for a text that is no profile or holds no complete event.
export const parseBazelProfile = (text: string): BazelPhaseTimes | null =>
{
  const intervals = parseCompleteEvents(text);

  if (intervals.length === 0)
  {
    return null;
  }

  const runStartUs = intervals.reduce((earliestUs, interval) => Math.min(earliestUs, interval.startUs), Infinity);
  const runEndUs = intervals.reduce((latestUs, interval) => Math.max(latestUs, interval.endUs), -Infinity);

  const actions = intervals.filter((interval) => interval.category === ACTION_CATEGORY);
  const fetches = intervals.filter((interval) => FETCH_CATEGORIES.includes(interval.category));

  const launchUs = Math.max(0, Math.min(0, runEndUs) - runStartUs);
  const actionUs = measureCoveredUs(actions);
  const fetchUs = measureCoveredUs([...actions, ...fetches]) - actionUs;
  // A fraction in the times can leave a rest just below 0.
  const analysisUs = Math.max(0, runEndUs - runStartUs - launchUs - fetchUs - actionUs);

  return {
    launchMs: launchUs / 1000,
    fetchMs: fetchUs / 1000,
    analysisMs: analysisUs / 1000,
    actionMs: actionUs / 1000,
  };
};

const formatSeconds = (durationMs: number): string =>
{
  return `${(durationMs / 1000).toFixed(1)} s`;
};

export const formatBazelPhaseTimes = (times: BazelPhaseTimes): string =>
{
  const runMs = times.launchMs + times.fetchMs + times.analysisMs + times.actionMs;

  return `Bazel took ${formatSeconds(runMs)}: ${formatSeconds(times.launchMs)} to start, ${
    formatSeconds(times.fetchMs)
  } for fetches, ${formatSeconds(times.analysisMs)} for the analysis, ${
    formatSeconds(times.actionMs)
  } for the actions.`;
};
