import { describe, expect, it } from 'vitest';

import type { CommandEvent } from '../command.ts';

import { startCountedActivity } from './counted-activity.ts';

const startSpecActivity = (total: number): { events: CommandEvent[]; countOneDone: () => void; } =>
{
  const events: CommandEvent[] = [];
  const countOneDone = startCountedActivity({
    report: (event) =>
    {
      events.push(event);
    },
    label: 'Downloading',
    total: total,
  });

  return { events: events, countOneDone: countOneDone };
};

describe('startCountedActivity', () =>
{
  it('reports the count at zero, and one more with each call, up to the total', () =>
  {
    const activity = startSpecActivity(2);

    expect(activity.events).toEqual([
      { kind: 'activity', label: 'Downloading', progress: { done: 0, total: 2 } },
    ]);

    activity.countOneDone();
    activity.countOneDone();

    expect(activity.events).toEqual([
      { kind: 'activity', label: 'Downloading', progress: { done: 0, total: 2 } },
      { kind: 'activity', label: 'Downloading', progress: { done: 1, total: 2 } },
      { kind: 'activity', label: 'Downloading', progress: { done: 2, total: 2 } },
    ]);
  });

  it('reports nothing for a total of zero', () =>
  {
    const activity = startSpecActivity(0);

    expect(activity.events).toEqual([]);
  });
});
